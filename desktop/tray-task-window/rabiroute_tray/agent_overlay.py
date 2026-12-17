"""Non-activating desktop activity strip, painted in logical screen pixels."""
from __future__ import annotations

import math
from html import escape
import time

from PySide6.QtCore import QPoint, QRect, QRectF, Qt, QTimer, QVariantAnimation
from PySide6.QtGui import QLinearGradient, QPainter, QPainterPath, QPen
from PySide6.QtWidgets import QApplication, QToolTip

from .agent_activity import Activity
from .widget_style import (APPEAR_MS, EXIT_MS, DesktopSurface, agent_mark as overlay_mark,
                           allows_motion, check, stroke, tint, widget_text as text)


def remaining_fraction(row, retention, now):
    if not retention or row.completed_at is None or row.state != "done":
        return None
    return max(0., min(1., 1. - (now - row.completed_at) / retention))


def status(p, x, y, state, accent, muted, now, progress=1.):
    p.save()
    p.translate(x, y)
    p.setBrush(Qt.NoBrush)
    if state == "running":
        p.setPen(stroke(tint(accent, .19), 2))
        p.drawEllipse(QRectF(-8, -8, 16, 16))
        p.setPen(stroke(accent, 2))
        p.drawArc(QRectF(-8, -8, 16, 16), -int((now * 210 % 360) * 16), 165 * 16)
    elif state == "history":
        p.setPen(stroke(muted, 1.6))
        p.drawEllipse(QRectF(-8, -8, 16, 16))
        p.drawLine(0, -4, 0, 0)
        p.drawLine(0, 0, 3, 2)
    elif state == "done":
        if progress < 1:
            radius = 9 + 10 * (1 - (1 - progress) ** 3)
            p.setPen(stroke(tint(accent, .6 * (1 - progress) ** 2)))
            p.drawEllipse(QRectF(-radius, -radius, radius * 2, radius * 2))
        p.scale(1 + .13 * math.sin(math.pi * min(1., progress * 1.7)), 1)
        p.setBrush(tint(accent, .14))
        p.setPen(stroke(tint(accent, .55)))
        p.drawArc(QRectF(-9, -9, 18, 18), 90 * 16, -int((.45 + .55 * min(1., progress * 4)) * 5760))
        p.setPen(Qt.NoPen)
        p.drawEllipse(QRectF(-9, -9, 18, 18))
        check(p, 0, 0, accent, min(1., max(0., (progress - .12) * 2.5)))
    else:
        p.setPen(stroke(muted))
        p.drawEllipse(QRectF(-8, -8, 16, 16))
        p.drawLine(-2, -3, -2, 3)
        p.drawLine(2, -3, 2, 3)
    p.restore()


STATUS = {
    "running": ("运行中", "Agent 正在处理这轮任务"),
    "history": ("上次记录", "目录同步中"),
    "waiting": ("等待输入", "需要你回复或确认，任务尚未结束"),
    "done": ("已完成", "本轮已结束，可用橡皮擦清除显示记录"),
}


def status_tip(row, activity):
    state = activity.display_state(row)
    label, detail = STATUS[state]
    if state == "history":
        return f"{label} · {STATUS[row.state][0]}\n{row.reason or detail}"
    if activity.last_read and state != "done":
        detail += time.strftime(" · %H:%M:%S 读取", time.localtime(activity.last_read))
    return label + "\n" + detail


class AgentOverlay(DesktopSurface):
    def __init__(self, directory, activate=None):
        super().__init__()
        self.configure_position(directory, "agent-overlay")
        self.activate = activate
        self.pressed_row = None
        self.setWindowTitle("Rabi · Agent 动态")
        self.setMouseTracking(True)
        self.activity = Activity(directory / "agent-overlay.json")
        self.retention_path = directory / "agent-overlay-retention-seconds"
        self.retention_stamp = None
        self.retention = 180
        self.row_motion = QVariantAnimation(self)
        self.row_motion.setDuration(260)
        self.row_motion.setStartValue(0.)
        self.row_motion.setEndValue(1.)
        self.row_motion.valueChanged.connect(self.animate_rows)
        self.row_origins = {}
        self.offscreen_slots = {}
        self.expiry = QTimer(self)
        self.expiry.setSingleShot(True)
        self.expiry.setTimerType(Qt.PreciseTimer)
        self.expiry.timeout.connect(self.expire_done)
        self.icons = {}
        self.expanded = False
        self.stopped = False
        self.drag = None
        self.dragged = False
        self.resize_origin = None
        self.hover = QPoint(-1, -1)
        self.scroll = 0
        self.flash = set()
        self.started = 0.
        self.opened = self.closing = self.focus_time = 0.
        self.anchor_time = 0.
        self.focus = None
        self.layout_rows = []
        self.clock = QTimer(self)
        self.clock.timeout.connect(self.update)
        self.poll = QTimer(self)
        self.poll.timeout.connect(self.read_preferences)
        self.poll.start(1000)
        self.read_preferences()

    def read_preferences(self):
        if self.stopped:
            return
        try:
            stamp = self.retention_path.stat().st_mtime_ns if self.retention_path.exists() else 0
            if self.retention_stamp != stamp:
                value = int(self.retention_path.read_text(encoding="utf-8")) if stamp else 180
                if 0 <= value <= 2**53 - 1:
                    self.retention_stamp = stamp
                    self.retention = value
                    self.expire_done()
                    self.update()
        except (OSError, ValueError):
            pass  # Keep the current preference while a replacement is in progress.
        if not self.isVisible():
            self.arrange()
            self.show()

    def schedule_expiry(self):
        self.expiry.stop()
        if self.retention:
            first = min((r.completed_at for r in self.activity.rows.values()
                         if r.state == "done" and r.completed_at is not None), default=None)
            if first is not None:
                delay = first + self.retention - time.time()
                self.expiry.start(max(1, min(86_400_000, math.ceil(delay * 1000))))

    def expire_done(self):
        if not self.stopped:
            self.remove_done(self.retention)

    def remove_done(self, seconds=None):
        removed = self.activity.clear_done(seconds)
        self.schedule_expiry()
        if not removed:
            return
        self.flash.difference_update(removed)
        self.arrange()

    def received(self, result):
        if self.stopped:
            return
        finished = self.activity.apply(result)
        if finished and allows_motion():
            self.flash.update(finished)
            self.started = time.monotonic()
        self.schedule_expiry()
        self.arrange()

    def stop(self):
        self.stopped = True
        self.row_motion.stop()
        self.clock.stop()
        self.poll.stop()
        self.expiry.stop()
        self.close()

    def visible_slice(self):
        return self.layout_rows[self.scroll:self.scroll + self.visible_rows]

    def row_frames(self):
        """Visible rows in fractional slots, including any still fading out."""
        visible = self.visible_slice()
        if not self.row_origins:
            return {row.key: (row, i, 1.) for i, row in enumerate(visible)}
        frames = {}
        fade = max(0., 1 - self.row_motion.currentValue() * 2.5)
        for key, (row, slot, opacity) in self.row_origins.items():
            if key in self.offscreen_slots:
                frames[key] = row, slot + (self.offscreen_slots[key] - slot) * self.shift, opacity
            elif fade and key not in self.activity.rows:
                frames[key] = row, slot, opacity * fade
        for i, row in enumerate(visible):
            _, slot, opacity = self.row_origins.get(row.key, (row, i, 0.))
            frames[row.key] = (row, slot + (i - slot) * self.shift,
                               opacity + (1 - opacity) * self.shift)
        return frames

    def animate_rows(self, progress):
        if not self.row_origins:
            return
        # Let retired cards fade before the next row crosses their text.
        t = max(0., (progress - self.delay) / (1 - self.delay))
        self.shift = t * t * (3 - 2 * t)
        if progress >= 1:
            self.row_origins.clear()
            self.offscreen_slots.clear()
            self.set_hover(self.hover)
        self.layout_window()
        self.update()

    def settle_rows(self):
        if self.row_origins:
            self.row_motion.setCurrentTime(self.row_motion.duration())

    def transition_to(self, rows):
        old = self.visible_slice()
        offset = self.scroll
        positions = {row.key: i for i, row in enumerate(rows)}
        if offset:
            offset = next((positions[r.key] for r in old if r.key in positions), offset)
        offset = min(offset, max(0, len(rows) - self.visible_rows))
        new = rows[offset:offset + self.visible_rows]
        if not allows_motion():
            self.settle_rows()
            self.scroll = offset
            return
        if [r.key for r in old] == [r.key for r in new]:
            self.scroll = offset
            return

        # Resume at the painted positions when another update interrupts us.
        origins = self.row_frames()
        self.row_motion.stop()
        self.row_origins = origins
        self.start_height = self.height()
        self.delay = .32 if any(k not in positions for k in origins) else 0.
        self.shift = 0.
        self.offscreen_slots = {k: positions[k] - offset for k in origins if k in positions
                                and not 0 <= positions[k] - offset < self.visible_rows}
        previous = {r.key: i - self.scroll for i, r in enumerate(self.layout_rows)}
        added = sum(r.key not in previous for r in new)
        for i, row in enumerate(new):
            origins.setdefault(row.key, (row, previous.get(row.key, i - added), 0.))
        self.focus = None
        QToolTip.hideText()
        self.setToolTip("")
        self.scroll = offset
        self.row_motion.start()

    def arrange(self):
        rows = list(self.activity.rows.values())
        self.running = sum(self.activity.display_state(r) == "running" for r in rows)
        self.done = sum(r.state == "done" for r in rows)
        if self.expanded and self.isVisible() and not self.grip.isEmpty() and not self.closing and not self.drag:
            self.transition_to(rows)
        self.layout_rows = rows
        self.note = ("记录未保存" if self.activity.save_error else "同步中 · 上次记录" if self.activity.error
                     else f"{self.activity.coverage.affected} 项待同步"
                     if self.activity.coverage and self.activity.coverage.affected
                     else "设备目录同步中" if self.activity.partial else "当前列表已同步")
        self.setAccessibleName(f"Agent 动态，{self.running} 运行中，{self.done} 已完成，{self.note}")
        if self.resize_origin is None:
            self.layout_window()
        else:
            self.scroll = min(self.scroll, max(0, len(rows) - self.visible_rows))
        # A source can expire or recover while the pointer stays on its status.
        if self.toolTip() and self.rect().contains(self.hover) and not self.grip.contains(self.hover):
            tip = self.hover_tip(self.row_at(self.hover))
            if tip != self.toolTip() and QToolTip.text() == self.toolTip():
                QToolTip.hideText()
            self.setToolTip(tip)
        self.update_clock()
        self.update()

    def reposition(self):
        self.layout_window()

    def layout_window(self):
        pos = self.activity.position
        default = (QApplication.screenAt(QPoint(*pos)) if pos else None) or QApplication.primaryScreen()
        screen = self.placement_screen(default)
        area = screen.availableGeometry()
        width = min(area.width(), max(300, self.activity.width)) if self.expanded else 142
        # A long list scrolls before it can push the anchored strip away.
        room = area.height()
        saved = self.placement.saved
        if saved:
            vertical = saved.anchor // 3 - 1
            margin = -vertical * saved.dy if vertical else 2 * abs(saved.dy)
            if room - margin >= 144:
                room -= max(0, margin)
        self.visible_rows = min(self.activity.row_limit, max(1, (room - 90) // 54))
        height = 90 + 54 * max(1, min(len(self.layout_rows), self.visible_rows)) if self.expanded else 50
        if self.row_origins:
            height = round(self.start_height + (height - self.start_height) * self.shift)
        self.scroll = min(self.scroll, max(0, len(self.layout_rows) - self.visible_rows))
        if not pos:
            pos = [area.right() - 22, area.top() + 72]
        if not self.drag:
            x = max(area.left(), min(area.right() + 1, pos[0] + 1) - width)
            y = max(area.top(), min(area.bottom() - height + 1, pos[1]))
            self.set_placed_geometry(QRect(x, y, width, height))
        self.layout_controls()

    def anchor_changed(self):
        # Reflow inside the existing window. Moving or resizing the window here
        # would change the very geometry used to select the drag anchor.
        self.hover = QPoint(-1, -1)
        self.focus = None
        if self.placement.moving:
            self.anchor_time = time.monotonic() if allows_motion() else 0.
        self.layout_controls()
        self.update()

    def layout_controls(self):
        width, height = self.width(), self.height()
        direction = self.placement.motion(2)
        self.opens_up = self.expanded and direction.y > 0
        self.grip_left = self.placement.anchor is not None and direction.x > 0
        # One coordinate system for drawing, pointer hits and resize handles.
        self.strip = QRect(0, height - 53 if self.opens_up else 0, width, 53)
        self.list_rect = QRect(0, 37 if self.opens_up else 53, width, max(0, height - 90))
        self.summary = QRect(0, 0 if self.opens_up else height - 37, width, 37)
        self.grip = QRect(0 if self.grip_left else width - 32,
                          0 if self.opens_up else height - 34, 32, 34) if self.expanded else QRect()
        control_y = self.strip.y() + (11 if self.opens_up else 10)
        self.erase = QRect(width - 84, control_y, 34, 34)
        self.toggle = QRect(width - 48, control_y, 36, 34)

    def update_clock(self):
        now = time.monotonic()
        moving = allows_motion()
        if moving and (self.flash or self.closing or now-self.opened < .5 or now-max(self.focus_time, self.anchor_time) < .18):
            interval = 16
        elif moving and self.running:
            interval = 48
        elif self.expanded and self.done and self.retention:
            # Sample the line twice per pixel, within the normal repaint budget.
            interval = min(1000, max(48, round(self.retention * 500 / self.countdown_width()))) if moving else 1000
        else:
            self.clock.stop()
            return
        if not self.clock.isActive() or self.clock.interval() != interval:
            self.clock.start(interval)

    def motion(self):
        if allows_motion():
            self.clock.start(16)
        self.update()

    def fold_progress(self, now):
        if not self.expanded:
            return 0.
        elapsed = (self.closing or now) - self.opened
        opened = 1 - (1 - min(1., max(0., elapsed * 1000 / APPEAR_MS))) ** 3
        if self.closing:
            return opened * (1 - min(1., (now - self.closing) * 1000 / EXIT_MS) ** 2)
        return opened

    def fold_frame(self, progress):
        return self.placement.motion(2).frame(self.rect(), 142, 50, progress)

    def row_at(self, point):
        if not self.expanded or self.closing or self.row_origins or not self.list_rect.contains(point):
            return None
        slot = (point.y() - self.list_rect.top()) // 54
        y = self.list_rect.top() + slot * 54
        progress = self.fold_progress(time.monotonic())
        if progress < 1 and self.card_reveal(self.fold_frame(progress), y, progress) <= 0:
            return None
        index = self.scroll + slot
        if index >= len(self.layout_rows) or slot >= self.visible_rows:
            return None
        box = QRect(7, y + 1, self.width()-14, 48)
        return self.layout_rows[index] if box.contains(point) else None

    def card_reveal(self, frame, y, progress):
        top = frame.top() + (0 if self.opens_up else 53)
        bottom = frame.bottom() - (53 if self.opens_up else 0)
        clearance = min(y - top, bottom - y - 50)
        return max(0., min(1., (clearance + 5) / 5, (progress - .45) * 2))

    def set_hover(self, point):
        self.hover = point
        row = self.row_at(point)
        key = row.key if row else None
        if self.focus != key:
            self.focus = key
            self.focus_time = time.monotonic() if allows_motion() else 0.
            self.motion()
        return row

    def row_action(self, row):
        # Legacy records know the directory key but not the delivery binding.
        return self.click_action() if row.owner and row.agent_id else "open"

    def finish_collapse(self):
        self.settle_rows()
        self.closing = 0.
        self.expanded = False
        if not self.stopped:
            self.arrange()

    def mousePressEvent(self, event):
        if event.button() == Qt.LeftButton:
            point = event.position().toPoint()
            # Keep the pressed session, not its slot. Never target a moving card.
            self.pressed_row = self.row_at(point)
            if self.grip.contains(point) and not self.closing:
                self.resize_origin = self.geometry()
                QToolTip.hideText()
            self.drag = (event.globalPosition().toPoint(), self.pos())
            self.settle_rows()
            self.dragged = False
            self.update()

    def sync_tip(self):
        coverage = self.activity.coverage
        if self.activity.error or coverage is None:
            return self.note
        info = [self.note]
        if coverage.affected:
            info.extend(dict.fromkeys(f"{r.device} · {r.label} · {r.reason}" for r in self.layout_rows if r.reason))
        if coverage.loading and coverage.affected:
            info.append("设备目录同步中")
        gaps = [f"{n} 个{label}" for n, label in ((coverage.offline, "离线"),
                                                (coverage.unavailable, "暂不可用"),
                                                (coverage.incomplete, "运行状态不完整")) if n]
        if gaps:
            info.append("全部来源中，" + "，".join(gaps))
        return "\n".join(info)

    def resize_from_corner(self, delta):
        origin = self.resize_origin
        area = self.screen().availableGeometry()
        room_x = origin.right() - area.left() if self.grip_left else area.right() - origin.left()
        room_y = origin.bottom() - area.top() if self.opens_up else area.bottom() - origin.top()
        dx = -delta.x() if self.grip_left else delta.x()
        dy = -delta.y() if self.opens_up else delta.y()
        width = min(room_x + 1, max(300, origin.width() + dx))
        capacity = max(1, (room_y + 1 - 90) // 54)
        rows = min(capacity, max(1, round((origin.height() + dy - 90) / 54)))
        self.visible_rows = rows
        self.scroll = min(self.scroll, max(0, len(self.layout_rows) - rows))
        height = 90 + rows * 54
        self.setGeometry(origin.right() + 1 - width if self.grip_left else origin.left(),
                         origin.bottom() + 1 - height if self.opens_up else origin.top(), width, height)
        self.layout_controls()
        self.update()

    def mouseMoveEvent(self, event):
        if self.drag:
            delta = event.globalPosition().toPoint() - self.drag[0]
            if self.dragged or delta.manhattanLength() >= QApplication.startDragDistance():
                self.dragged = True
                if self.resize_origin is not None:
                    self.resize_from_corner(delta)
                else:
                    self.drag_to(self.drag[1] + delta, event.globalPosition().toPoint())
            return
        self.hover = event.position().toPoint()
        if self.grip.contains(self.hover):
            self.setCursor(Qt.SizeBDiagCursor if self.opens_up != self.grip_left else Qt.SizeFDiagCursor)
            QToolTip.hideText()
            self.setToolTip("拖动调整宽度和最多显示的行数")
            self.update()
            return
        if self.row_origins:
            self.unsetCursor()
            return
        row = self.set_hover(self.hover)
        self.setToolTip(self.hover_tip(row))
        if self.expanded and (self.summary.contains(self.hover)
                              or self.hover.x() >= self.width() - 62 and self.list_rect.contains(self.hover)):
            QToolTip.showText(event.globalPosition().toPoint(), self.toolTip(), self)
        elif self.toolTip() != QToolTip.text():
            QToolTip.hideText()
        clickable = not self.expanded or self.strip.contains(self.hover) or (row is not None and self.activate is not None)
        self.setCursor(Qt.PointingHandCursor if clickable else Qt.ArrowCursor)
        self.update()

    def hover_tip(self, row):
        if not self.expanded:
            tip = self.accessibleName() + " · 点击展开，拖动换位置"
        elif self.erase.contains(self.hover):
            tip = "清除所有已完成的显示记录" if self.done else "暂无已完成的会话"
        elif row:
            tip = status_tip(row, self.activity)
            if self.hover.x() < self.width() - 62 and not self.content.get("private"):
                tip = f"{row.device} · {row.label}\n{row.title}\n" + tip
        elif self.strip.contains(self.hover) and self.width()-208 <= self.hover.x() < self.width()-96:
            tip = f"运行中 {self.running} · 已完成 {self.done}"
        else:
            tip = "点击收起，拖动换位置" if self.strip.contains(self.hover) else self.sync_tip()
        return "<qt>" + escape(tip).replace("\n", "<br>") + "</qt>"

    def leaveEvent(self, event):
        self.set_hover(QPoint(-1, -1))
        QToolTip.hideText()
        self.update()

    def mouseReleaseEvent(self, event):
        if not self.drag or event.button() != Qt.LeftButton:
            return
        point = event.position().toPoint()
        pressed, self.pressed_row = self.pressed_row, None
        moved = (event.globalPosition().toPoint() - self.drag[0]).manhattanLength()
        self.drag = None
        if self.resize_origin is not None:
            origin = self.resize_origin
            self.resize_origin = None
            if self.dragged:
                if self.height() != origin.height():
                    self.activity.row_limit = self.visible_rows
                self.activity.width = self.width()
                self.placement.save(self.geometry().center(), keep_anchor=True)
                self.activity.position = [self.geometry().right(), self.y()]
                self.activity.save()
            self.arrange()
            self.set_hover(point)
            if not self.grip.contains(point):
                self.unsetCursor()
            return
        if self.dragged:
            self.save_position(event.globalPosition().toPoint())
            self.activity.position = [self.geometry().right(), self.y()]
            self.activity.save()
        elif self.closing or moved >= QApplication.startDragDistance():
            self.arrange()
            return
        elif pressed:
            released = self.row_at(point)
            if released and released.key == pressed.key and self.activate:
                self.activate(pressed, self.row_action(pressed))
        elif self.expanded and self.erase.contains(point):
            if self.done:
                self.remove_done()
                return
        elif not self.expanded or self.strip.contains(point):
            self.focus = None
            if self.expanded and not allows_motion():
                self.expanded = False
            elif self.expanded:
                self.closing = time.monotonic()
                self.motion()
                QTimer.singleShot(EXIT_MS + 5, self.finish_collapse)
            else:
                self.expanded = True
                self.opened = time.monotonic() if allows_motion() else 0.
        QToolTip.hideText()
        self.arrange()

    def wheelEvent(self, event):
        if self.expanded:
            self.settle_rows()
            self.scroll = max(0, min(len(self.layout_rows) - self.visible_rows,
                                     self.scroll + (-1 if event.angleDelta().y() > 0 else 1)))
            self.update()

    def paintEvent(self, event):
        with QPainter(self) as p:
            p.setRenderHint(QPainter.Antialiasing)
            self.paint_projection(p)

    def paint_projection(self, p):
        now = time.monotonic()
        motion_time = now if allows_motion() else 0.
        phase = min(1., (now - self.started) / 1.05) if self.flash and motion_time else 1.
        if phase >= 1 and self.flash:
            self.flash.clear()
        self.update_clock()
        # The card can have its own material, independent of the tray's palette.
        fg, muted = self.colors.text, self.colors.secondary
        accent, link = self.colors.accent, self.colors.link
        width, height = self.width(), self.height()
        direction = self.placement.motion(2)
        progress = self.fold_progress(now)
        frame = self.fold_frame(progress)
        cy = 25 + round(2 * progress)
        closing = min(1., max(0., (now-self.closing)*1000/EXIT_MS)) if self.closing else 0.
        header = QRectF(frame.left()+6, cy-19, frame.width()-12, 38)
        # Match the collapsed strip's center 25 px from the bottom throughout
        # expansion. Only the list and its far edge travel up the screen.
        header_y = frame.bottom() - 25 - cy if self.opens_up else frame.top()
        p.save()
        p.translate(0., header_y)
        highlight = max(0., 1 - (now - self.anchor_time) / .18) ** 2
        self.pad(p, header, 19, max(highlight, header.translated(0., header_y).contains(self.hover)))
        p.setClipRect(header)
        p.save()
        p.translate(frame.left(), 0.)
        if phase < 1:
            status(p, 26, cy, "done", link, muted, now, phase)
        else:
            for i in range(5):
                amp = (3 + (2.5 + 3 * math.sin(motion_time * 4 - i * 1.4)) * (1 if i % 2 else .72)
                       if self.running else 2)
                x = 18 + i * 4
                p.setPen(stroke(link if self.running else muted, 2.4))
                p.drawLine(x, cy - round(amp), x, cy + round(amp))
        p.restore()
        # Keep the compact counters visible until the title has room.
        detailed = progress > .68
        p.setOpacity(min(1., abs(progress - .68) * 4))
        if detailed:
            p.translate(frame.right() - width, 0.)
            p.setPen(stroke(tint(fg, .18), 1))
            p.drawLine(width-96, cy-7, width-96, cy+7)
            title = self.pack.get("name", "Agent 动态") if width >= 334 else "动态"
            room = round(frame.width()) - 254
            if room >= (78 if width >= 334 else 36):
                text(p, QRect(width - room - 210, 9, room, 36), title, fg, 15, True)
            status(p, width-193, cy, "running", accent if self.running else muted, muted, motion_time if self.running else 0)
            x = width-180
        else:
            p.translate(frame.right() - 142, 0.)
            x = 40
        text(p, QRect(x, cy - 14, 33, 28), str(self.running), fg, 15, True, True)
        check(p, x+41, cy, link if self.done else muted)
        text(p, QRect(x+47, cy-14, 29, 28), str(self.done), link if self.done else muted, 13, True, True)
        p.setPen(stroke(accent if self.toggle.contains(self.hover) else muted, 2))
        cx = (width if detailed else 142) - 27
        sign = (-1 if detailed else 1) * (-1 if direction.y > 0 else 1)
        p.drawLine(cx-4, cy-2*sign, cx, cy+2*sign)
        p.drawLine(cx, cy+2*sign, cx+4, cy-2*sign)
        if not detailed:
            if self.activity.partial or self.activity.save_error:
                # Distinguish a partial count from a confirmed empty directory.
                p.setPen(stroke(muted, 1.5))
                p.drawLine(112, 14, 112, 18)
                p.drawPoint(112, 21)
        else:
            self.paint_eraser(p, fg, accent)
        p.restore()
        if not self.expanded or frame.height() <= 53:
            return
        # Reveal whole cards from the anchored edge without reversing text order.
        p.save()
        p.setClipRect(self.list_rect)
        count = min(len(self.layout_rows), self.visible_rows)
        for row, i, opacity in self.row_frames().values():
            delay = min(direction.row_distance(i, count), 8) * .022
            enter = max(0., min(1., (now-self.opened-delay)/.25))
            reveal = (1 - (1-enter)**3) * (1-closing**2)
            y = self.list_rect.top() + round(i * 54)
            if progress < 1:
                reveal *= self.card_reveal(frame, y, progress)
            if reveal <= 0:
                continue
            p.save()
            p.setOpacity(reveal * opacity)
            retired = row.key not in self.activity.rows
            if retired:
                p.translate(direction.offset(18 * (1-opacity)))
            elif reveal < 1:
                p.translate(direction.offset(6 * (1-reveal)))
            self.paint_row(p, row, y, now, phase, fg, muted, accent, link)
            p.restore()
        p.restore()
        p.setOpacity(min(1., max(0., (now-self.opened-.12)/.23)) * (1-closing) * progress)
        if not self.layout_rows:
            p.save()
            if self.row_origins:
                p.setOpacity(p.opacity() * self.shift)
            self.pad(p, QRectF(7, self.list_rect.top()+1, width-14, 48))
            text(p, QRect(12, self.list_rect.top(), width-24, 54), "等待会话同步" if self.activity.partial else "暂无已确认运行的会话", muted, 13, False, True)
            p.restore()
        if len(self.layout_rows) > self.visible_rows:
            unit = self.visible_rows * 54 / len(self.layout_rows)
            p.setPen(stroke(tint(accent, .85), 2))
            p.drawLine(width-4, round(self.list_rect.top()+self.scroll*unit), width-4,
                       round(self.list_rect.top()+(self.scroll+self.visible_rows)*unit))
        sy = self.summary.y() + (8 if self.opens_up else 3)
        sx = 7 if self.grip_left else width-150
        if self.activity.partial or self.activity.save_error:
            note_width = min(149, width-163)
            note_x = width-7-note_width if self.grip_left else 7
            self.pad(p, QRectF(note_x, sy, note_width, 26))
            text(p, QRect(note_x+3, sy, note_width-6, 26), self.note, muted, 12, False, True)
        count = len({r.device for r in self.layout_rows})
        label = f"{count} 台设备 · {len(self.layout_rows)} 项"
        if self.resize_origin is not None and self.height() != self.resize_origin.height():
            label = f"最多显示 {self.visible_rows} 行"
        active = self.grip.contains(self.hover) or self.resize_origin is not None
        self.pad(p, QRectF(sx, sy, 143, 26), 13, active)
        text(p, QRect(sx+(25 if self.grip_left else 3), sy, 115, 26), label, muted, 12, False, True)
        # Windows passes clicks through transparent parts of a layered window.
        p.fillRect(self.grip, tint(fg, 1 / 255))
        p.setPen(stroke(link if active else tint(fg, .55), 1.6))
        p.translate(17 if self.grip_left else width-17, sy+(8 if self.opens_up else 18))
        p.scale(-1 if self.grip_left else 1, -1 if self.opens_up else 1)
        for length in (5, 10):
            p.drawLine(-length, 0, 0, -length)

    def paint_eraser(self, p, fg, accent):
        p.save()
        p.translate(self.erase.center().x(), 26)
        if self.done and self.erase.contains(self.hover):
            size = .92 if self.drag else 1.15
            p.scale(size, size)
            fg = accent
        p.setBrush(Qt.NoBrush)
        p.setPen(stroke(tint(fg, .8 if self.done else .25)))
        p.drawLine(-3, 7, 9, 7)
        p.rotate(-45)
        p.drawRoundedRect(QRectF(-8, -5, 16, 10), 2, 2)
        p.drawLine(-2, -5, -2, 5)
        p.restore()

    def countdown_width(self):
        return self.width() - 48

    def paint_row(self, p, row, y, now, phase, fg, muted, accent, link):
        box = QRect(7, y+1, self.width()-14, 48)
        focus = (1 - (1 - min(1., max(0., (now-self.focus_time)/.17)))**3) if self.focus == row.key else 0.
        if self.pressed_row and self.pressed_row.key == row.key and not self.dragged:
            box.adjust(3, 1, -3, -1)
            focus = 1.
        self.pad(p, QRectF(box).adjusted(-3*focus, 0, 3*focus, 0), focus=focus)
        remaining = remaining_fraction(row, self.retention, time.time())
        if remaining:
            p.fillRect(QRectF(24, y+47, self.countdown_width() * remaining, 2), link)
        fresh = row.key in self.flash and row.state == "done"
        if fresh:
            x = 30 + (self.width()-10) * (1 - (1-phase)**2)
            glow = QLinearGradient(x-90, 0, x+20, 0)
            for stop, alpha in [(0, 0), (.78, .95), (1, 0)]:
                glow.setColorAt(stop, tint(accent, alpha * (1-phase**3)))
            p.setPen(QPen(glow, 2))
            p.drawLine(24, y+48, self.width()-24, y+48)
        if focus:
            p.setPen(stroke(tint(accent, focus), 2.5))
            p.drawLine(11, y+25-int(8*focus), 11, y+25+int(8*focus))
        # Draw the mark directly on the row. Cache the themed monochrome glyph
        # at screen resolution, leaving full-colour provider artwork intact.
        key = (row.provider, fg.rgba(), self.devicePixelRatioF())
        if key not in self.icons:
            self.icons[key] = overlay_mark(row.provider, fg, self.devicePixelRatioF())
        mark = self.icons[key]
        if mark.isNull():
            text(p, QRect(21, y+11, 28, 28), row.label[:1], link, 15, True, True)
        else:
            size = mark.deviceIndependentSize()
            p.drawPixmap(round(35 - size.width()/2), round(y+25 - size.height()/2), mark)
        state = self.activity.display_state(row)
        explain = box.contains(self.hover) and self.hover.x() >= self.width()-62
        if explain:
            text(p, QRect(self.width()-111, y+12, 59, 26), STATUS[state][0], muted if state == "history" else link, 12, True, True)
        available = self.width() - (179 if explain else 119)
        title = "Agent 会话" if self.content.get("private") else row.title
        text(p, QRect(64, y+4, available, 23), title, muted if state in ("history", "done") and not fresh else fg, 14, True)
        p.setBrush(Qt.NoBrush)
        p.setPen(stroke(muted, 1))
        p.drawRoundedRect(QRectF(64, y+31, 11, 7), 1.5, 1.5)
        p.drawLine(67, y+40, 72, y+40)
        text(p, QRect(81, y+26, available-17, 19), f"{row.device}  ·  {row.label}", muted, 12)
        status(p, self.width()-33, y+26, state, accent if state == "running" else link,
               muted, now if allows_motion() else 0., phase if fresh else 1.)
