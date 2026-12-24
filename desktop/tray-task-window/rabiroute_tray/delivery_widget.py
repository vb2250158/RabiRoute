"""Transient, already-received inter-agent deliveries. This view never sends a message."""
from __future__ import annotations

from collections import deque
import unicodedata

from PySide6.QtCore import QElapsedTimer, QRect, Qt, QTimer, Signal
from PySide6.QtGui import QCursor, QFont, QFontMetrics, QPainter
from PySide6.QtWidgets import QApplication

from .delivery_paint import DeliveryFrame, Timeline
from .widget_style import DesktopSurface, FONT, allows_motion


def plain(value):
    # Ignore control and direction overrides in an untrusted, single-line preview.
    return " ".join("".join(ch for ch in value[:512]
                            if ch.isspace() or ch == "\u200d" or not unicodedata.category(ch).startswith("C")).split())


def preview_lines(text):
    text = plain(text) or "已投递消息"
    font = QFont(FONT)
    font.setPixelSize(15)
    font.setWeight(QFont.DemiBold)
    metrics = QFontMetrics(font)
    cut = 0
    for i, char in enumerate(text):
        if metrics.horizontalAdvance(text[:i+1]) > 236:
            break
        cut = i + 1
        if char in "。！？!?":
            break
    font.setPixelSize(14)
    font.setWeight(QFont.Normal)
    return text[:cut], QFontMetrics(font).elidedText(text[cut:].strip(), Qt.ElideRight, 236)


class DeliveryWidget(DesktopSurface):
    busy_changed = Signal(bool)

    def __init__(self, directory, activate):
        super().__init__()
        self.setWindowTitle("Rabi · Agent 间投递")
        self.configure_position(directory, "agent-delivery")
        self.activate = activate
        self.queue = deque(maxlen=32)
        self.current = None
        self.jump_target = None
        self.pressed = None
        self.elapsed_ms = 0
        self.timer = QTimer(self)
        self.timer.setSingleShot(True)
        self.timer.setTimerType(Qt.PreciseTimer)
        self.timer.timeout.connect(self.advance)
        self.clock = QElapsedTimer()
        self.icons = {}
        self.regions = []
        self.labels = self.lines = ()
        self.stopped = False
        self._paused = False

    @property
    def busy(self):
        return self.current is not None or bool(self.queue)

    @property
    def paused(self):
        return self._paused

    @paused.setter
    def paused(self, value):
        self._paused = value
        if not value and self.current is None and self.queue:
            self.present()

    def enqueue(self, item):
        if self.stopped or self.current and item.key == self.current.key:
            return
        if any(row.key == item.key for row in self.queue):
            return
        # Backpressure only affects the desktop preview. Never interrupt the
        # current card, particularly one held under the pointer.
        was_busy = self.busy
        self.queue.append(item)
        if not was_busy:
            self.busy_changed.emit(True)
        if self.current is None and not self.paused and self.queue:
            self.present()

    def present(self):
        self.current = self.queue.popleft()
        target = self.current.target
        # An archived title can outlive the directory mapping. Never guess a
        # device with the same name when the original owner is unavailable.
        self.jump_target = target if self.activate and target.source and target.thread else None
        self.setCursor(Qt.PointingHandCursor if self.jump_target else Qt.OpenHandCursor)
        self.design_changed()
        self.reposition()
        self.animated = allows_motion()
        self.timeline = Timeline(self.content.get("hold", 3) * 1000)
        self.elapsed_ms = 0
        self.show()
        self.schedule()

    def design_changed(self):
        if not self.current:
            return
        if self.content.get("private"):
            self.labels = (("", "发送方", "Agent 会话"), ("", "接收方", "Agent 会话"))
            self.lines = ("已隐藏投递内容", "")
        else:
            self.labels = tuple((row.provider, plain(row.device) or "未知设备",
                                 plain(row.title) or plain(row.label) or "Agent 会话")
                                for row in (self.current.source, self.current.target))
            self.lines = preview_lines(self.current.text)
        source, target = (" · ".join(label[1:]) for label in self.labels)
        self.setAccessibleName(f"{source} 投递至 {target}，{''.join(self.lines)}")

    def reposition(self):
        if not self.current or self.placement.moving:
            return
        screen = self.placement_screen(QApplication.screenAt(QCursor.pos()) or QApplication.primaryScreen())
        if not screen:
            return
        area = screen.availableGeometry()
        width, height = min(636, area.width()), min(190, area.height())
        self.set_placed_geometry(QRect(area.x() + (area.width() - width) // 2,
                                       area.y() + min(12, area.height()-height), width, height))

    def schedule(self):
        self.clock.start()
        self.timer.start(self.timeline.delay(self.elapsed_ms) if self.animated else self.timeline.hold)

    def advance(self):
        if self.current is None or self.pressed:
            return
        self.elapsed_ms += self.clock.elapsed()
        if not self.animated or self.elapsed_ms >= self.timeline.end:
            self.finish()
        else:
            self.update()
            self.schedule()

    def finish(self):
        was_busy = self.busy
        self.timer.stop()
        self.hide()
        self.current = self.pressed = self.jump_target = None
        self.labels = self.lines = ()
        self.regions.clear()
        self.icons.clear()
        self.setAccessibleName("")
        if self.queue and not self.paused:
            self.present()
        elif was_busy and not self.queue:
            self.busy_changed.emit(False)

    def stop(self):
        self.stopped = True
        pending_only = self.current is None and self.busy
        self.queue.clear()
        self.finish()
        if pending_only:
            self.busy_changed.emit(False)

    def hit(self, event):
        return any(rect.contains(event.position()) for rect in self.regions)

    def mousePressEvent(self, event):
        if event.button() == Qt.LeftButton and self.current and self.hit(event):
            self.timer.stop()
            self.pressed = self.current
            super().mousePressEvent(event)
        else:
            event.ignore()

    def mouseReleaseEvent(self, event):
        if event.button() != Qt.LeftButton or not self.pressed:
            return
        row, self.pressed = self.pressed, None
        if self.finish_drag(event):
            self.reposition()
        elif self.current is row and self.hit(event) and self.jump_target:
            target = self.jump_target
            self.finish()
            self.activate(target, "open")
            return
        if self.current:
            self.schedule()

    def paintEvent(self, event):
        if not self.current:
            return
        with QPainter(self) as painter:
            painter.setRenderHint(QPainter.Antialiasing)
            self.regions = DeliveryFrame(self, painter).paint()
