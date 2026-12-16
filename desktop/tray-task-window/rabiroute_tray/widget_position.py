"""Nine-point desktop placement in Qt logical pixels, relative to each work area."""
from __future__ import annotations

import json
import logging
from weakref import ref
from dataclasses import dataclass

from PySide6.QtCore import QObject, Signal, QRectF, QPoint, QPointF, QRect, QSize, Qt, QSaveFile, QIODevice, QTimer, QVariantAnimation, QEasingCurve
from PySide6.QtGui import QColor, QPainter, QPen, QRegion
from PySide6.QtWidgets import QApplication, QWidget


def _origin(size, area, anchor):
    return area.topLeft() + QPoint((area.width() - size.width()) * (anchor % 3) // 2,
                                   (area.height() - size.height()) * (anchor // 3) // 2)


@dataclass(frozen=True)
class AnchorMotion:
    """Direction toward the anchor. A zero component grows symmetrically."""
    x: int
    y: int

    def frame(self, bounds, width, height, progress):
        dx = (bounds.width() - width) * (1 - progress)
        dy = (bounds.height() - height) * (1 - progress)
        return QRectF(bounds.x() + dx * (1 + self.x) / 2,
                      bounds.y() + dy * (1 + self.y) / 2,
                      bounds.width() - dx, bounds.height() - dy)

    def offset(self, distance):
        return QPoint(round(self.x * distance), round(self.y * distance))

    def row_distance(self, slot, count):
        return abs(slot - (count - 1) * (1 + self.y) / 2)


MOTIONS = tuple(AnchorMotion(i % 3 - 1, i // 3 - 1) for i in range(9))


def offset_for(rect, area, anchor):
    return rect.topLeft() - _origin(rect.size(), area, anchor)


def nearest_anchor(rect, area, previous=None):
    # Squared distance separates into two axes. Keeping an axis stable near
    # its boundary must not prevent the other one from switching.
    def axis(position, travel, old):
        offsets = (0, travel // 2, travel)
        distances = tuple(abs(position - offset) for offset in offsets)
        closest = distances.index(min(distances))
        # Up to four logical pixels of hysteresis on either side of a seam.
        if old is not None and distances[old] - distances[closest] <= min(8, travel // 4):
            return old
        return closest

    row, col = divmod(previous, 3) if previous is not None else (None, None)
    return (3 * axis(rect.y() - area.y(), area.height() - rect.height(), row)
            + axis(rect.x() - area.x(), area.width() - rect.width(), col))


def anchored_rect(size, area, anchor, offset):
    point = _origin(size, area, anchor) + offset
    return QRect(max(area.x(), min(point.x(), area.right() + 1 - size.width())),
                 max(area.y(), min(point.y(), area.bottom() + 1 - size.height())),
                 size.width(), size.height())


def identity(screen):
    # Do not persist hardware serial numbers in plain text.
    import hashlib
    serial = screen.serialNumber()
    return hashlib.sha256(serial.encode()).hexdigest() if serial else ""


@dataclass(frozen=True)
class Placement:
    name: str
    serial: str
    anchor: int
    dx: int
    dy: int
    generation: int = 0

    @classmethod
    def read(cls, path):
        try:
            value = cls(**json.loads(path.read_text(encoding="utf-8")))
            if (isinstance(value.name, str) and isinstance(value.serial, str)
                    and all(type(i) is int and abs(i) < 1000000 for i in (value.anchor, value.dx, value.dy))
                    and type(value.generation) is int and value.anchor in range(9)):
                return value
        except (OSError, ValueError, TypeError):
            pass
        return None

    def save(self, path):
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            target = QSaveFile(str(path))
            data = json.dumps(vars(self)).encode()
            if (not target.open(QIODevice.WriteOnly) or target.write(data) != len(data)
                    or not target.commit()):
                raise OSError(target.errorString())
        except OSError:
            logging.exception("Could not persist desktop position for %s", path.name)

    def screen(self):
        screens = QApplication.screens()
        matches = [s for s in screens if identity(s) == self.serial] if self.serial else screens
        return next((s for s in matches if s.name() == self.name),
                    matches[0] if self.serial and len(matches) == 1 else QApplication.primaryScreen())

    def geometry(self, size):
        return anchored_rect(size, self.screen().availableGeometry(), self.anchor, QPoint(self.dx, self.dy))


class AnchorGuide(QWidget):
    """A click-through overlay with a small map of the selected anchor beside the widget."""
    def __init__(self, parent):
        super().__init__(parent, Qt.Tool | Qt.FramelessWindowHint | Qt.WindowStaysOnTopHint |
                         Qt.WindowDoesNotAcceptFocus | Qt.WindowTransparentForInput | Qt.NoDropShadowWindowHint)
        self.setAttribute(Qt.WA_TranslucentBackground)
        self.setAttribute(Qt.WA_TransparentForMouseEvents)
        self.setAttribute(Qt.WA_ShowWithoutActivating)
        self.anchor = None
        self.phase = 0.
        self.pulse = QVariantAnimation(self)
        self.pulse.setDuration(210)
        self.pulse.setStartValue(0.)
        self.pulse.setEndValue(1.)
        self.pulse.setEasingCurve(QEasingCurve.OutCubic)
        self.pulse.valueChanged.connect(self.advance)
        self.frame = QTimer(self)
        self.frame.setTimerType(Qt.PreciseTimer)
        self.frame.setSingleShot(True)
        self.frame.timeout.connect(self.flush)
        self.pending = None

    def advance(self, value):
        self.phase = value
        self.update(self.marker)
        self.update(self.map_rect)

    def display(self, screen, rect, anchor):
        area = screen.availableGeometry()
        target = rect.translated(-area.topLeft())
        # Move the widget immediately. Only the last guide position of each
        # display frame needs to reach the compositor.
        self.pending = (area, target, anchor)
        if self.anchor != anchor or not self.isVisible() or self.geometry() != area:
            self.frame.stop()
            self.flush()
        elif not self.frame.isActive():
            self.frame.start(max(6, round(1000 / (screen.refreshRate() or 60))))

    def flush(self):
        area, target, anchor = self.pending
        reset = not self.isVisible() or self.geometry() != area
        if not reset and self.anchor == anchor and self.target == target:
            return
        if reset:
            self.setGeometry(area)
            bounds = self.rect().adjusted(24, 24, -24, -24)
            self.points = [QPointF(x, y) for y in (bounds.top(), bounds.center().y(), bounds.bottom())
                           for x in (bounds.left(), bounds.center().x(), bounds.right())]
        self.target = target
        self.origin = self.points[anchor]
        self.end = QPointF(_origin(QSize(0, 0), target.adjusted(8, 8, -8, -8), anchor))
        self.marker = QRect(self.origin.toPoint(), QSize(1, 1)).adjusted(-17, -17, 17, 17)
        x = min(max(8, target.center().x() - 25), self.width() - 58)
        y = target.top() - 58 if target.top() >= 66 else target.bottom() + 9
        self.map_rect = QRect(x, y, 50, 50).adjusted(-2, -2, 2, 2)
        # Invalidate both ends of the motion so the old tether is erased. Leave
        # all other screen pixels alone, even on high-DPI displays.
        line = QRect(self.origin.toPoint(), self.end.toPoint()).normalized().adjusted(-7, -7, 7, 7)
        dirty = QRegion(line) | self.marker | self.map_rect
        if reset:
            # Moving to an equally sized monitor may not trigger a resize.
            self.update()
        else:
            self.update(self.previous | dirty)
        self.previous = dirty
        if self.anchor != anchor or reset:
            self.anchor = anchor
            self.pulse.stop()
            self.pulse.start()
        if not self.isVisible():
            self.show()

    def paintEvent(self, event):
        if self.anchor is None:
            return
        colors = self.parentWidget().colors
        accent = colors.accent
        with QPainter(self) as p:
            p.setRenderHint(QPainter.Antialiasing)
            origin, end = self.origin, self.end
            pen = QPen(accent, 1.5, Qt.DashLine, Qt.RoundCap)
            p.setOpacity(.28)
            p.setPen(pen)
            p.drawLine(origin, end)
            p.setBrush(accent)
            p.setPen(QPen(colors.shadow, 1.))
            p.drawEllipse(end, 4., 4.)
            for i, point in enumerate(self.points):
                active = i == self.anchor
                p.setOpacity(.49 if active else .21)
                p.setBrush(colors.surface)
                p.setPen(QPen(accent if active else colors.secondary, 1.4))
                radius = 11 + 3 * self.phase if active else 7
                p.drawEllipse(point, radius, radius)
                p.setBrush(accent if active else colors.text)
                p.setPen(Qt.NoPen)
                dot = 5 if active else 2
                p.drawEllipse(point, dot, dot)
            # Show the selected corner next to the hand even on a large monitor.
            x, y = self.map_rect.x() + 2, self.map_rect.y() + 2
            if y + 50 > self.height():
                return
            p.setOpacity(.94)
            p.setBrush(colors.surface)
            p.setPen(QPen(colors.secondary, 1.))
            p.drawRoundedRect(QRectF(x, y, 50, 50), 15, 15)
            p.setPen(Qt.NoPen)
            for i in range(9):
                point = QPointF(x + 13 + 12 * (i % 3), y + 13 + 12 * (i // 3))
                active = i == self.anchor
                p.setOpacity(.60 if active else .46)
                p.setBrush(accent if active else colors.secondary)
                r = 3.5 + self.phase if active else 1.8
                p.drawEllipse(point, r, r)


class _ScreenEvents(QObject):
    """Watch each native display once, even with many independent widget instances."""
    changed = Signal()

    def __init__(self, app):
        super().__init__(app)
        self.screens = set()
        app.screenAdded.connect(self.attach)
        app.screenRemoved.connect(self.detach)
        for screen in app.screens():
            self.attach(screen)

    def attach(self, screen):
        if screen in self.screens:
            return
        self.screens.add(screen)
        screen.availableGeometryChanged.connect(self.notify)
        screen.geometryChanged.connect(self.notify)
        screen.logicalDotsPerInchChanged.connect(self.notify)
        self.changed.emit()

    def detach(self, screen):
        self.screens.discard(screen)
        self.changed.emit()

    def notify(self, *_):
        self.changed.emit()

    @classmethod
    def subscribe(cls, view):
        app = QApplication.instance()
        if not hasattr(app, "_rabi_widget_screens"):
            app._rabi_widget_screens = cls(app)
        app._rabi_widget_screens.changed.connect(view.screen_changed)


class PositionController:
    def __init__(self, view, directory, key):
        self._view = ref(view)
        self.path = directory / (key + "-position.json")
        self.action_path = directory / (key + "-action")
        self.saved = Placement.read(self.path)
        self.generation = self.saved.generation if self.saved else 0
        self.preview = None
        self.preview_area = None
        self.guide = None
        self.press = None
        self.moving = False
        self.refresh = QTimer(view)
        self.refresh.setSingleShot(True)
        self.refresh.timeout.connect(view.reposition)
        _ScreenEvents.subscribe(view)

    @property
    def view(self):
        return self._view()

    def preset(self, index, generation):
        if self.generation == generation or index not in range(9):
            return
        screen = self.saved.screen() if self.saved else QApplication.primaryScreen()
        if not screen:
            return
        self.generation = generation
        margin = MOTIONS[index].offset(-16)
        self.saved = Placement(screen.name(), identity(screen), index, margin.x(), margin.y(), generation)
        self.saved.save(self.path)

    @property
    def anchor(self):
        if self.preview is not None:
            return self.preview
        return self.saved.anchor if self.saved else None

    def motion(self, default_anchor):
        index = self.anchor
        return MOTIONS[index if index is not None else default_anchor]

    def drag(self, top_left, cursor):
        screen = QApplication.screenAt(cursor) or self.view.screen()
        area = screen.availableGeometry()
        rect = anchored_rect(self.view.size(), area, 0, top_left - area.topLeft())
        self.moving = True
        previous = self.anchor
        same_area = (self.preview_area == area if self.preview is not None
                     else self.saved is not None and self.saved.name == screen.name())
        self.preview = nearest_anchor(rect, area, previous if same_area else None)
        self.preview_area = area
        self.view.move(rect.topLeft())
        if previous != self.preview:
            self.view.anchor_changed()
        if not self.guide:
            self.guide = AnchorGuide(self.view)
        self.guide.display(screen, rect, self.preview)

    def save(self, cursor, *, keep_anchor=False):
        screen = QApplication.screenAt(cursor) or self.view.screen()
        area = screen.availableGeometry()
        rect = anchored_rect(self.view.size(), area, 0, self.view.pos() - area.topLeft())
        if keep_anchor and self.saved:
            index = self.saved.anchor
        elif self.preview is not None and self.preview_area == area:
            index = self.preview
        else:
            index = nearest_anchor(rect, area)
        offset = offset_for(rect, area, index)
        self.saved = Placement(screen.name(), identity(screen), index, offset.x(), offset.y(), self.generation)
        self.view.move(rect.topLeft())
        self.cancel()
        self.saved.save(self.path)

    def cancel(self):
        preview = self.preview
        self.preview = self.preview_area = None
        self.press = None
        self.moving = False
        if preview is not None and preview != self.anchor:
            self.view.anchor_changed()
        if self.guide:
            self.guide.frame.stop()
            self.guide.pulse.stop()
            self.guide.close()
            self.guide.deleteLater()
            self.guide = None
