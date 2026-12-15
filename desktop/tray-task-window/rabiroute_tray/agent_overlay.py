"""Non-activating desktop activity strip, painted in logical screen pixels."""
from __future__ import annotations

import math
from html import escape
import time

from PySide6.QtCore import QPoint, QRect, QRectF, QSize, Qt, QTimer, QVariantAnimation
from PySide6.QtGui import QColor, QFont, QLinearGradient, QPainter, QPainterPath, QPen, QPixmap
from PySide6.QtWidgets import QApplication, QToolTip, QWidget

from .agent_activity import Activity
from .agent_icon import agent_icon
from .qt_async import start_qt_task


def tint(color, opacity):
    result = QColor(color)
    result.setAlphaF(max(0., min(1., opacity)))
    return result


def stroke(color, width=1.6):
    return QPen(color, width, Qt.SolidLine, Qt.RoundCap, Qt.RoundJoin)


def text(p, rect, value, color, size=13, bold=False, center=False):
    font = QFont("Microsoft YaHei UI")
    font.setPixelSize(size)
    font.setWeight(QFont.DemiBold if bold else QFont.Normal)
    p.setFont(font)
    p.setPen(color)
    p.drawText(rect, Qt.AlignCenter if center else Qt.AlignVCenter | Qt.AlignLeft,
               p.fontMetrics().elidedText(value, Qt.ElideRight, rect.width()))


def overlay_mark(provider, foreground, scale):
    # Some bundled application icons include their own white tile. Extract
    # the ink once per palette and DPI, without changing the shared artwork.
    side = {"codex": 26, "dsh": 30, "antigravity": 32}.get(provider, 24)
    mark = agent_icon(provider).pixmap(QSize(side, side), scale)
    if mark.isNull() or provider not in ("codex", "dsh", "antigravity"):
        return mark
    image = mark.toImage()
    for y in range(image.height()):
        for x in range(image.width()):
            pixel = image.pixelColor(x, y)
            if provider == "antigravity":
                coverage = min(1., pixel.saturationF() * 2.2)
                pixel.setAlphaF(pixel.alphaF() * coverage)
            else:
                coverage = max(0., min(1., (242 - pixel.lightness()) / 180))
                pixel = tint(foreground, pixel.alphaF() * coverage)
            image.setPixelColor(x, y, pixel)
    return QPixmap.fromImage(image)


def check(p, x, y, color, phase=1.):
    p.save()
    p.translate(x, y)
    p.setPen(stroke(color, 2.1))
    path = QPainterPath()
    path.moveTo(-5, 0)
    first = min(1., phase * 3)
    path.lineTo(-5 + 3.5 * first, 3.5 * first)
    if phase > 1 / 3:
        t = (phase * 3 - 1) / 2
        path.lineTo(-1.5 + 7 * t, 3.5 - 7.5 * t)
    p.drawPath(path)
    p.restore()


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
    "waiting": ("等待输入", "需要你回复或确认，任务尚未结束"),
    "done": ("已完成", "本轮已结束，可用橡皮擦清除显示记录"),
}


def status_tip(row, activity):
    label, detail = STATUS[row.state]
    if row.reason:
        detail = row.reason + "，显示上次状态"
    if activity.error and row.state != "done":
        detail = "目录同步中，显示上次状态"
    if activity.last_read and row.state != "done":
        detail += time.strftime(" · %H:%M:%S 读取", time.localtime(activity.last_read))
    return label + "\n" + detail


class AgentOverlay(QWidget):
    def __init__(self, directory, manager):
        super().__init__(None, Qt.Tool | Qt.FramelessWindowHint | Qt.WindowStaysOnTopHint | Qt.WindowDoesNotAcceptFocus)
        self.setAttribute(Qt.WA_TranslucentBackground)
        self.setAttribute(Qt.WA_ShowWithoutActivating)
        self.setWindowTitle("Rabi · Agent 动态")
        self.setMouseTracking(True)
        self.manager = manager
        self.disabled_path = directory / "agent-overlay.disabled"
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
        self.flight = None
        self.drag = None
        self.dragged = False
        self.resize_origin = None
        self.hover = QPoint(-1, -1)
        self.scroll = 0
        self.flash = set()
        self.started = 0.
        self.opened = self.closing = self.focus_time = 0.
        self.focus = None
        self.dirty = True
        self.connected = False
        self.wake = QTimer(self)
        self.wake.setSingleShot(True)
        self.wake.timeout.connect(self.tick)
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
        self.tick()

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

    def invalidate(self):
        self.dirty = True
        if not self.stopped and not self.wake.isActive():
            self.wake.start(50)

    def connection_changed(self, connected):
        self.connected = connected
        self.invalidate()

    def tick(self):
        if self.stopped:
            return
        if self.disabled_path.exists():
            self.drag = self.resize_origin = None
            self.hide()
            self.clock.stop()
            self.expanded = False
            self.dirty = True
            return
        if not self.isVisible():
            self.arrange()
            self.show()
        if self.flight is None and self.dirty:
            self.dirty = False
            watched = self.activity.pending()
            self.flight = start_qt_task(lambda: self.manager.running_sessions(watched), self.received)

    def received(self, task, result):
        self.flight = None
        if self.stopped or not self.isVisible():
            return
        if self.dirty:
            self.invalidate()
        elif not self.connected or isinstance(result, Exception):
            self.dirty = True
        finished = self.activity.apply(result)
        if finished:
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
        self.wake.stop()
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
        self.running = sum(r.state == "running" for r in rows)
        self.done = sum(r.state == "done" for r in rows)
        if self.expanded and self.isVisible() and not self.grip.isEmpty() and not self.closing and not self.drag:
            self.transition_to(rows)
        self.layout_rows = rows
        self.note = ("记录未保存" if self.activity.save_error else "同步中 · 上次记录" if self.activity.error
                     else f"{self.activity.coverage.affected} 项沿用上次状态"
                     if self.activity.coverage and self.activity.coverage.affected
                     else "设备目录同步中" if self.activity.partial else "当前列表已同步")
        self.setAccessibleName(f"Agent 动态，{self.running} 运行中，{self.done} 已完成，{self.note}")
        if self.resize_origin is None:
            self.layout_window()
        else:
            self.scroll = min(self.scroll, max(0, len(rows) - self.visible_rows))
        self.update_clock()
        self.update()

    def layout_window(self):
        pos = self.activity.position
        screen = (QApplication.screenAt(QPoint(*pos)) if pos else None) or QApplication.primaryScreen()
        area = screen.availableGeometry()
        width = min(area.width(), max(300, self.activity.width)) if self.expanded else 142
        self.visible_rows = min(self.activity.row_limit, max(1, (area.height() - 90) // 54))
        height = 90 + 54 * max(1, min(len(self.layout_rows), self.visible_rows)) if self.expanded else 50
        if self.row_origins:
            height = round(self.start_height + (height - self.start_height) * self.shift)
        self.scroll = min(self.scroll, max(0, len(self.layout_rows) - self.visible_rows))
        if not pos:
            pos = [area.right() - 22, area.top() + 72]
        if not self.drag:
            self.setGeometry(max(area.left(), min(area.right() - width + 1, pos[0] - width + 1)),
                             max(area.top(), min(area.bottom() - height + 1, pos[1])), width, height)
        self.layout_controls()

    def layout_controls(self):
        width = self.width()
        self.grip = QRect(width - 32, self.height() - 34, 32, 34) if self.expanded else QRect()
        self.erase = QRect(width - 84, 10, 34, 34)
        self.toggle = QRect(width - 48, 10, 36, 34)

    def update_clock(self):
        now = time.monotonic()
        if self.flash or self.closing or now-self.opened < .5 or now-self.focus_time < .18:
            interval = 16
        elif self.running and not self.activity.error:
            interval = 48
        elif self.expanded and self.done and self.retention:
            # Sample the line twice per pixel, within the normal repaint budget.
            interval = min(1000, max(48, round(self.retention * 500 / self.countdown_width())))
        else:
            self.clock.stop()
            return
        if not self.clock.isActive() or self.clock.interval() != interval:
            self.clock.start(interval)

    def motion(self):
        self.clock.start(16)
        self.update()

    def set_hover(self, point):
        self.hover = point
        index = (point.y() - 53) // 54 + self.scroll
        key = (self.layout_rows[index].key if self.expanded and 53 <= point.y() < self.height()-37
               and 0 <= index < len(self.layout_rows) else None)
        if self.focus != key:
            self.focus = key
            self.focus_time = time.monotonic()
            self.motion()

    def finish_collapse(self):
        self.settle_rows()
        self.closing = 0.
        self.expanded = False
        if not self.stopped:
            self.arrange()

    def mousePressEvent(self, event):
        if event.button() == Qt.LeftButton:
            if self.grip.contains(event.position().toPoint()) and not self.closing:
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
        width = min(area.right() - origin.left() + 1, max(300, origin.width() + delta.x()))
        capacity = max(1, (area.bottom() - origin.top() + 1 - 90) // 54)
        rows = min(capacity, max(1, round((origin.height() + delta.y() - 90) / 54)))
        self.visible_rows = rows
        self.scroll = min(self.scroll, max(0, len(self.layout_rows) - rows))
        self.resize(width, 90 + rows * 54)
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
                    self.move(self.drag[1] + delta)
            return
        self.hover = event.position().toPoint()
        if self.grip.contains(self.hover):
            self.setCursor(Qt.SizeFDiagCursor)
            QToolTip.hideText()
            self.setToolTip("拖动调整宽度和最多显示的行数")
            self.update()
            return
        if self.row_origins:
            self.unsetCursor()
            return
        self.set_hover(self.hover)
        key = (self.hover.y() - 53) // 54 + self.scroll
        if not self.expanded:
            tip = self.accessibleName() + " · 点击展开，拖动换位置"
        elif self.erase.contains(self.hover):
            tip = "清除所有已完成的显示记录" if self.done else "暂无已完成的会话"
        elif 53 <= self.hover.y() < self.height() - 37 and key < len(self.layout_rows):
            row = self.layout_rows[key]
            tip = status_tip(row, self.activity)
            if self.hover.x() < self.width() - 62:
                tip = f"{row.device} · {row.label}\n{row.title}\n" + tip
        elif self.hover.y() < 53 and self.width()-208 <= self.hover.x() < self.width()-96:
            tip = f"运行中 {self.running} · 已完成 {self.done}"
        else:
            tip = "点击收起，拖动换位置" if self.hover.y() < 53 else self.sync_tip()
        self.setToolTip("<qt>" + escape(tip).replace("\n", "<br>") + "</qt>")
        if self.expanded and (self.hover.y() >= self.height() - 37
                              or self.hover.x() >= self.width() - 62 and self.hover.y() >= 53):
            QToolTip.showText(event.globalPosition().toPoint(), self.toolTip(), self)
        elif self.toolTip() != QToolTip.text():
            QToolTip.hideText()
        self.setCursor(Qt.PointingHandCursor if not self.expanded or self.hover.y() < 53 else Qt.ArrowCursor)
        self.update()

    def leaveEvent(self, event):
        self.set_hover(QPoint(-1, -1))
        QToolTip.hideText()
        self.update()

    def mouseReleaseEvent(self, event):
        if not self.drag or event.button() != Qt.LeftButton:
            return
        point = event.position().toPoint()
        self.drag = None
        if self.resize_origin is not None:
            origin = self.resize_origin
            self.resize_origin = None
            if self.dragged:
                if self.height() != origin.height():
                    self.activity.row_limit = self.visible_rows
                self.activity.width = self.width()
                self.activity.position = [self.geometry().right(), self.y()]
                self.activity.save()
            self.arrange()
            self.set_hover(point)
            if not self.grip.contains(point):
                self.unsetCursor()
            return
        if self.dragged:
            screen = QApplication.screenAt(event.globalPosition().toPoint()) or self.screen()
            area = screen.availableGeometry()
            self.move(max(area.left(), min(self.x(), area.right()-self.width()+1)),
                      max(area.top(), min(self.y(), area.bottom()-self.height()+1)))
            self.activity.position = [self.geometry().right(), self.y()]
            self.activity.save()
        elif self.closing:
            return
        elif self.expanded and self.erase.contains(point):
            if self.done:
                self.remove_done()
                return
        elif not self.expanded or point.y() < 53:
            self.focus = None
            if self.expanded:
                self.closing = time.monotonic()
                self.motion()
                QTimer.singleShot(145, self.finish_collapse)
            else:
                self.expanded = True
                self.opened = time.monotonic()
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

    def pad(self, p, rect, radius=16, focus=0.):
        """Translucent ends, denser behind the text, with a fine lit top edge."""
        pal = self.palette()
        surface, light, accent = pal.button().color(), pal.brightText().color(), pal.highlight().color()
        p.save()
        p.setPen(Qt.NoPen)
        shadow = rect.translated(0, 1)
        for spread in (1, 2):
            p.setBrush(tint(pal.shadow().color(), .055))
            p.drawRoundedRect(shadow.adjusted(-spread, 0, spread, spread), radius, radius)
        fill = QLinearGradient(rect.topLeft(), rect.topRight())
        for stop, alpha in ((0, .69), (.18, .87), (.64, .87), (1, .72)):
            fill.setColorAt(stop, tint(surface, alpha + focus * .08))
        p.setBrush(fill)
        p.drawRoundedRect(rect, radius, radius)
        wash = QLinearGradient(rect.topLeft(), rect.bottomRight())
        wash.setColorAt(0, tint(accent, .14 + .14 * focus))
        wash.setColorAt(.35, tint(accent, .012 + .05 * focus))
        wash.setColorAt(1, tint(accent, .055 + .1 * focus))
        edge = QLinearGradient(rect.topLeft(), rect.bottomLeft())
        edge.setColorAt(0, tint(light, .37))
        edge.setColorAt(.55, tint(accent, .16 + .51 * focus))
        edge.setColorAt(1, tint(pal.text().color(), .12))
        p.setBrush(wash)
        p.setPen(QPen(edge, 1.))
        p.drawRoundedRect(rect, radius, radius)
        p.restore()

    def paint_projection(self, p):
        now = time.monotonic()
        phase = min(1., (now - self.started) / 1.05) if self.flash else 1.
        if phase >= 1 and self.flash:
            self.flash.clear()
        self.update_clock()
        pal = self.palette()
        fg = pal.text().color()
        accent, link = pal.highlight().color(), pal.link().color()
        muted = tint(fg, .88)
        width, height = self.width(), self.height()
        cy = 27 if self.expanded else 25
        # Keep the right anchor fixed as the compact readout unfolds.
        opening = min(1., max(0., (now-self.opened)/.21)) if self.expanded else 1.
        closing = min(1., max(0., (now-self.closing)/.14)) if self.closing else 0.
        slide = (width-142) * max((1-opening)**3, closing**2)
        header = QRectF(6+slide, cy-19, width-12-slide, 38)
        p.save()
        self.pad(p, header, 19, header.contains(self.hover))
        p.setOpacity(min(1., opening * 2) * (1-closing))
        if self.expanded:
            p.setPen(stroke(tint(fg, .18), 1))
            p.drawLine(width-96, cy-7, width-96, cy+7)
        p.save()
        p.translate(slide, 0)
        if phase < 1:
            status(p, 26, cy, "done", link, muted, now, phase)
        else:
            for i in range(5):
                amp = (3 + (2.5 + 3 * math.sin(now * 4 - i * 1.4)) * (1 if i % 2 else .72)
                       if self.running else 2)
                x = 18 + i * 4
                p.setPen(stroke(link if self.running else muted, 2.4))
                p.drawLine(x, cy - round(amp), x, cy + round(amp))
        p.restore()
        x = 40
        if self.expanded:
            p.setOpacity(min(1., max(0., (opening-.35)*2)) * (1-closing))
            title = "Agent 动态" if width >= 334 else "动态"
            text(p, QRect(x+4, 9, width-254, 36), title, fg, 15, True)
            status(p, width-193, cy, "running", accent, muted, now if self.running else 0)
            x = width-180
        text(p, QRect(x, cy - 14, 33, 28), str(self.running), fg, 15, True, True)
        check(p, x+41, cy, link if self.done else muted)
        text(p, QRect(x+47, cy-14, 29, 28), str(self.done), link if self.done else muted, 13, True, True)
        p.setPen(stroke(accent if self.toggle.contains(self.hover) else muted, 2))
        cx = width - 27
        sign = -1 if self.expanded else 1
        p.drawLine(cx-4, cy-2*sign, cx, cy+2*sign)
        p.drawLine(cx, cy+2*sign, cx+4, cy-2*sign)
        if not self.expanded:
            if self.activity.partial or self.activity.save_error:
                # Distinguish a partial count from a confirmed empty directory.
                p.setPen(stroke(muted, 1.5))
                p.drawLine(112, 14, 112, 18)
                p.drawPoint(112, 21)
            p.restore()
            return
        self.paint_eraser(p, fg, accent)
        p.restore()
        p.save()
        p.setClipRect(0, 53, width, height - 90)
        for row, i, opacity in self.row_frames().values():
            enter = max(0., min(1., (now-self.opened-min(i, 8)*.026)/.27))
            reveal = (1 - (1-enter)**3) * (1-closing**2)
            p.save()
            p.setOpacity(reveal * opacity)
            p.translate(18 * (1-opacity) if row.key not in self.activity.rows else 0, -10 * (1-reveal))
            self.paint_row(p, row, 53 + round(i * 54), now, phase, fg, muted, accent, link)
            p.restore()
        p.restore()
        p.setOpacity(min(1., max(0., (now-self.opened-.12)/.23)) * (1-closing))
        if not self.layout_rows:
            p.save()
            if self.row_origins:
                p.setOpacity(p.opacity() * self.shift)
            self.pad(p, QRectF(7, 54, width-14, 48))
            text(p, QRect(12, 53, width-24, 54), "等待会话同步" if self.activity.partial else "暂无已确认运行的会话", muted, 13, False, True)
            p.restore()
        if len(self.layout_rows) > self.visible_rows:
            unit = self.visible_rows * 54 / len(self.layout_rows)
            p.setPen(stroke(tint(accent, .85), 2))
            p.drawLine(width-4, round(53+self.scroll*unit), width-4,
                       round(53+(self.scroll+self.visible_rows)*unit))
        if self.activity.partial or self.activity.save_error:
            self.pad(p, QRectF(7, height-34, min(149, width-163), 26))
            text(p, QRect(10, height-34, min(143, width-169), 26), self.note, muted, 12, False, True)
        count = len({r.device for r in self.layout_rows})
        label = f"{count} 台设备 · {len(self.layout_rows)} 项"
        if self.resize_origin is not None and self.height() != self.resize_origin.height():
            label = f"最多显示 {self.visible_rows} 行"
        active = self.grip.contains(self.hover) or self.resize_origin is not None
        self.pad(p, QRectF(width-150, height-34, 143, 26), 13, active)
        text(p, QRect(width-147, height-34, 115, 26), label, muted, 12, False, True)
        # Windows passes clicks through transparent parts of a layered window.
        p.fillRect(self.grip, tint(fg, 1 / 255))
        p.setPen(stroke(link if active else tint(fg, .55), 1.6))
        for length in (5, 10):
            p.drawLine(width-17-length, height-16, width-17, height-16-length)

    def paint_eraser(self, p, fg, accent):
        p.save()
        p.translate(self.erase.center())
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
        explain = box.contains(self.hover) and self.hover.x() >= self.width()-62
        if explain:
            text(p, QRect(self.width()-111, y+12, 59, 26), STATUS[row.state][0], link, 12, True, True)
        available = self.width() - (179 if explain else 119)
        text(p, QRect(64, y+4, available, 23), row.title, muted if row.state == "done" and not fresh else fg, 14, True)
        p.setBrush(Qt.NoBrush)
        p.setPen(stroke(muted, 1))
        p.drawRoundedRect(QRectF(64, y+31, 11, 7), 1.5, 1.5)
        p.drawLine(67, y+40, 72, y+40)
        text(p, QRect(81, y+26, available-17, 19), f"{row.device}  ·  {row.label}", muted, 12)
        status(p, self.width()-33, y+26, row.state, accent if row.state == "running" else link,
               muted, 0 if self.activity.error else now, phase if fresh else 1.)
