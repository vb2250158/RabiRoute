"""A click targets the exact session displayed on press, never the next completion."""
from __future__ import annotations

from collections import deque
from math import sin, pi
from urllib.parse import quote, urlencode

from PySide6.QtCore import QEasingCurve, QPointF, QRect, QRectF, Qt, QTimer, QVariantAnimation, Signal
from PySide6.QtGui import QCursor, QFont, QFontMetrics, QPainter, QPainterPath, QRadialGradient
from PySide6.QtWidgets import QApplication

from .widget_style import (APPEAR_MS, EXIT_MS, FONT, PRESS_MS, DesktopSurface, agent_mark,
                           allows_motion, check, stroke, tint, widget_text)

HOLD_MS = 3000


def session_url(row, manager_url, role_id):
    if (row.provider == "codex" and row.owner == "host" and not row.device_id
            and row.agent_id == "local:codex" and row.thread not in ("", ".", "..")):
        return "codex://threads/" + quote(row.thread, safe="")
    query = urlencode({"sessionSource": row.source, "thread": row.thread})
    # The generic roles route redirects to the current role and loses query parameters.
    return manager_url.rstrip("/") + "/#/roles/" + quote(role_id, safe="") + "/agent-sessions?" + query


class CompletionWidget(DesktopSurface):
    busy_changed = Signal(bool)

    def __init__(self, directory, activate):
        super().__init__()
        self.setWindowTitle("Rabi · 任务完成通知")
        self.setCursor(Qt.PointingHandCursor)
        self.configure_position(directory, "agent-completion")
        self.action_path = self.placement.action_path
        self.activate = activate
        self.action = "open"
        self.active = {}
        self.queue = deque()
        self.current = None
        self._paused = False
        self._reported_busy = False
        self.pressed = None
        self.hover = False
        self.phase = self.shine = self.focus_level = 0.
        self.hold = QTimer(self)
        self.hold.setSingleShot(True)
        self.hold.setTimerType(Qt.PreciseTimer)
        self.hold.timeout.connect(self.dismiss)
        self.motion = self.animation("phase")
        self.motion.finished.connect(self.settled)
        self.glint = self.animation("shine")
        self.feedback = self.animation("focus_level")

    def animation(self, field):
        def advance(value):
            setattr(self, field, value)
            self.update()
        anim = QVariantAnimation(self)
        anim.valueChanged.connect(advance)
        return anim

    @staticmethod
    def animate(anim, start, target, duration, curve=QEasingCurve.OutCubic):
        anim.stop()
        anim.setDuration(duration if allows_motion() else 0)
        anim.setEasingCurve(curve)
        anim.setStartValue(start)
        anim.setEndValue(target)
        anim.start()

    def pending(self):
        return self.active.values()

    @property
    def busy(self):
        return self.current is not None or bool(self.queue)

    def _report_busy(self):
        if self.busy != self._reported_busy:
            self._reported_busy = self.busy
            self.busy_changed.emit(self._reported_busy)

    @property
    def paused(self):
        return self._paused

    @paused.setter
    def paused(self, value):
        # Let a visible notification finish, including any click or drag in progress.
        self._paused = value
        if not value:
            self.present()

    def received(self, result):
        if isinstance(result, Exception):
            return
        # A cached history row or an unavailable owner cannot start a live turn.
        for key, row in result[0].items():
            if row is None:
                self.active.pop(key, None)
            elif row.state == "running" and not row.reason:
                self.active[key] = row
            elif row.state == "done" and not row.reason and self.active.pop(key, None):
                self.queue.append(row)
        self.present()

    def present(self):
        self._report_busy()
        if self.paused or self.current is not None or not self.queue:
            return
        screen = QApplication.screenAt(QCursor.pos()) or QApplication.primaryScreen()
        if not screen:
            self.queue.clear()
            self._report_busy()
            return
        self.current = self.queue.popleft()
        self.design_changed()
        self.reposition()
        self.phase = self.shine = self.focus_level = 0.
        self.hover = False
        self.show()
        self.animate(self.motion, 0., 1., APPEAR_MS + 100)
        self.animate(self.glint, 0., 1., 760, QEasingCurve.InOutSine)

    def design_changed(self):
        row = self.current
        if row:
            if self.content.get("private"):
                self.title, self.device_name = "任务已完成", ""
                self.setAccessibleName(self.title)
            else:
                self.title = " ".join(row.title.split()) or row.label
                self.device_name = " ".join(row.device.split()) or "未知设备"
                self.setAccessibleName(f"任务完成 · {self.device_name} · {self.title}")

    def reposition(self):
        if not self.current:
            return
        screen = self.placement_screen(QApplication.screenAt(QCursor.pos()) or QApplication.primaryScreen())
        area = screen.availableGeometry()
        font = QFont(FONT)
        font.setPixelSize(14)
        font.setWeight(QFont.DemiBold)
        text_width = QFontMetrics(font).horizontalAdvance(self.title)
        if self.device_name:
            font.setPixelSize(12)
            font.setWeight(QFont.Normal)
            text_width = max(text_width, QFontMetrics(font).horizontalAdvance(self.device_name))
        width = min(max(198, text_width + 108), 404, max(1, area.width() - 24))
        self.set_placed_geometry(QRect(area.x() + (area.width() - width) // 2, area.y() + 12, width, 58))

    def settled(self):
        if self.phase == 1.:
            self.hold.start(self.content.get('hold', HOLD_MS // 1000) * 1000)
        else:
            self.hide()
            self.current = self.pressed = None
            self.feedback.stop()
            self.present()

    def dismiss(self):
        if self.current and not self.pressed:
            self.glint.stop()
            self.animate(self.motion, self.phase, 0., EXIT_MS, QEasingCurve.InCubic)

    def enterEvent(self, event):
        self.action = self.click_action()
        self.hover = True
        self.animate(self.feedback, self.focus_level, 1., PRESS_MS)

    def leaveEvent(self, event):
        self.hover = False
        self.animate(self.feedback, self.focus_level, 0., PRESS_MS)

    def mousePressEvent(self, event):
        if (event.button() == Qt.LeftButton and self.current and self.phase > .65
                and self.motion.endValue() == 1.):
            self.action = self.click_action()
            super().mousePressEvent(event)
            self.pressed = self.current
            self.update()

    def drag_to(self, top_left, cursor):
        self.hold.stop()
        super().drag_to(top_left, cursor)

    def mouseReleaseEvent(self, event):
        if event.button() != Qt.LeftButton or not self.pressed:
            return
        row, self.pressed = self.pressed, None
        if self.finish_drag(event):
            self.hold.start(self.content.get('hold', HOLD_MS // 1000) * 1000)
            self.reposition()
            self.update()
            return
        self.update()
        if self.rect().contains(event.position().toPoint()) and self.current is row:
            self.hold.stop()
            self.dismiss()
            self.activate(row, "compose" if self.action == "compose" else "open")
        elif not self.hold.isActive() and self.phase == 1.:
            self.dismiss()

    def stop(self):
        self.motion.stop()
        self.glint.stop()
        self.feedback.stop()
        self.hold.stop()
        self.active.clear()
        self.queue.clear()
        self.current = self.pressed = None
        self.close()
        self._report_busy()

    def paintEvent(self, event):
        k = self.phase
        if k <= 0. or not self.current:
            return
        c = self.colors
        with QPainter(self) as p:
            p.setRenderHint(QPainter.Antialiasing)
            p.setOpacity(min(1., k * 2.5))
            focus = self.focus_level
            direction = self.placement.motion(1)
            rect = direction.frame(QRectF(self.rect()).adjusted(6, 6, -6, -6), 48, 24, k)
            dx = 3 * focus - (5 if self.pressed else 0)
            dy = 1.5 * focus - (2 if self.pressed else 0)
            rect.adjust(-dx, -dy, dx, dy)
            center = rect.center().y()
            self.pad(p, rect, rect.height() / 2, focus)
            path = QPainterPath()
            path.addRoundedRect(rect, rect.height() / 2, rect.height() / 2)
            p.setClipPath(path)
            if 0. < self.shine < 1.:
                sweep = 1 - self.shine if direction.x > 0 else self.shine
                edge = rect.bottom() if direction.y > 0 else rect.top()
                glow = QRadialGradient(QPointF(rect.left() + rect.width() * sweep, edge), 80)
                glow.setColorAt(0, tint(c.accent, .32 * sin(pi * self.shine)))
                glow.setColorAt(1, tint(c.accent, 0))
                p.fillPath(path, glow)
            reveal = max(0., min(1., (k - .71) / .29))
            if not reveal:
                return
            p.setOpacity(reveal)
            p.setPen(Qt.NoPen)
            p.setBrush(c.accent)
            # Keep the check in its own trailing slot throughout the reveal.
            x = rect.right() - 27 - dx
            point = QPointF(x, center)
            p.drawEllipse(point, 11, 11)
            if self.hover:
                p.setPen(stroke(c.ink, 1.8))
                p.translate(point)
                if self.action == "compose":
                    p.drawRoundedRect(QRectF(-5.5, -4.5, 11, 8), 2, 2)
                    p.drawLine(QPointF(-1, 3.5), QPointF(-4, 6))
                else:
                    p.drawLine(-4, 4, 4, -4)
                    p.drawLine(4, -4, -3, -4)
                    p.drawLine(4, -4, 4, 3)
                p.translate(-point)
            else:
                check(p, x, center, c.ink, reveal)
            if 0. < self.shine < 1.:
                ring = min(1., self.shine * 1.7)
                p.setBrush(Qt.NoBrush)
                p.setPen(stroke(tint(c.accent, .65 * (1 - ring)), 1.6))
                p.drawEllipse(point, 10 + 10 * ring, 10 + 10 * ring)
            p.setOpacity(reveal * reveal * max(0., 1 - (1 - k) * (self.width() - 60) / 28))
            p.translate(rect.center().x() - self.width() / 2, center - self.height() / 2)
            icon = agent_mark(self.current.provider, c.text, self.devicePixelRatioF())
            if not icon.isNull():
                p.drawPixmap(QRect(21, 18, 22, 22), icon)
            width = self.width() - 108
            if self.device_name:
                widget_text(p, QRect(54, 10, width, 17), self.device_name, c.secondary, 12)
                widget_text(p, QRect(54, 27, width, 20), self.title, c.text, 14, True)
            else:
                widget_text(p, QRect(54, 6, width, 46), self.title, c.text, 14, True, True)
