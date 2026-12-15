"""Nine-point desktop placement in Qt logical pixels, relative to each work area."""
from __future__ import annotations

import json
import logging
from dataclasses import dataclass

from PySide6.QtCore import QRectF, QPoint, QPointF, QRect, QSize, Qt, QSaveFile, QIODevice, QTimer, QVariantAnimation, QEasingCurve
from PySide6.QtGui import QColor, QPainter, QPen
from PySide6.QtWidgets import QApplication, QWidget


def _origin(size, area, anchor):
    return area.topLeft() + QPoint((area.width() - size.width()) * (anchor % 3) // 2,
                                   (area.height() - size.height()) * (anchor // 3) // 2)


def offset_for(rect, area, anchor):
    return rect.topLeft() - _origin(rect.size(), area, anchor)


def nearest_anchor(rect, area):
    def distance(index):
        delta = offset_for(rect, area, index)
        return QPoint.dotProduct(delta, delta)
    return min(range(9), key=distance)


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

    @classmethod
    def read(cls, path):
        try:
            value = cls(**json.loads(path.read_text(encoding="utf-8")))
            if (isinstance(value.name, str) and isinstance(value.serial, str)
                    and all(type(i) is int and abs(i) < 1000000 for i in (value.anchor, value.dx, value.dy))
                    and value.anchor in range(9)):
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

    def advance(self, value):
        self.phase = value
        self.update()

    def display(self, screen, rect, anchor):
        area = screen.availableGeometry()
        if self.geometry() != area:
            self.setGeometry(area)
        self.target = rect.translated(-area.topLeft())
        if self.anchor != anchor or not self.isVisible():
            self.anchor = anchor
            self.pulse.stop()
            self.pulse.start()
        if not self.isVisible():
            self.show()
        self.update()

    def paintEvent(self, event):
        if self.anchor is None:
            return
        accent = self.parentWidget().colors.accent
        with QPainter(self) as p:
            p.setRenderHint(QPainter.Antialiasing)
            bounds = self.rect().adjusted(24, 24, -24, -24)
            points = [QPointF(x, y) for y in (bounds.top(), bounds.center().y(), bounds.bottom())
                      for x in (bounds.left(), bounds.center().x(), bounds.right())]
            origin = points[self.anchor]
            end = QPointF(_origin(QSize(0, 0), self.target.adjusted(8, 8, -8, -8), self.anchor))
            pen = QPen(accent, 1.5, Qt.DashLine, Qt.RoundCap)
            p.setOpacity(.78)
            p.setPen(pen)
            p.drawLine(origin, end)
            p.setBrush(accent)
            p.setPen(QPen(QColor(0, 0, 0, 140), 1.))
            p.drawEllipse(end, 4., 4.)
            for i, point in enumerate(points):
                active = i == self.anchor
                p.setOpacity(.94 if active else .54)
                p.setBrush(QColor(18, 25, 32, 202))
                p.setPen(QPen(accent if active else QColor(245, 250, 255, 186), 1.4))
                radius = 11 + 3 * self.phase if active else 7
                p.drawEllipse(point, radius, radius)
                p.setBrush(accent if active else Qt.white)
                p.setPen(Qt.NoPen)
                dot = 5 if active else 2
                p.drawEllipse(point, dot, dot)
            # Show the selected corner next to the hand even on a large monitor.
            x = min(max(8, self.target.center().x() - 25), self.width() - 58)
            y = self.target.top() - 58 if self.target.top() >= 66 else self.target.bottom() + 9
            if y + 50 > self.height():
                return
            p.setOpacity(.94)
            p.setBrush(QColor(18, 25, 32, 220))
            p.setPen(QPen(QColor(245, 250, 255, 72), 1.))
            p.drawRoundedRect(QRectF(x, y, 50, 50), 15, 15)
            p.setPen(Qt.NoPen)
            for i in range(9):
                point = QPointF(x + 13 + 12 * (i % 3), y + 13 + 12 * (i // 3))
                active = i == self.anchor
                p.setBrush(accent if active else QColor(245, 250, 255, 170))
                r = 3.5 + self.phase if active else 1.8
                p.drawEllipse(point, r, r)


class PositionController:
    def __init__(self, view, directory, key):
        self.view = view
        self.path = directory / (key + "-position.json")
        self.action_path = directory / (key + "-action")
        self.saved = Placement.read(self.path)
        self.guide = None
        self.press = None
        self.moving = False
        self.refresh = QTimer(view)
        self.refresh.setSingleShot(True)
        self.refresh.timeout.connect(view.reposition)
        app = QApplication.instance()
        app.screenAdded.connect(view.watch_screen)
        app.screenRemoved.connect(view.screen_changed)
        for screen in app.screens():
            view.watch_screen(screen)

    def drag(self, top_left, cursor):
        screen = QApplication.screenAt(cursor) or self.view.screen()
        area = screen.availableGeometry()
        rect = anchored_rect(self.view.size(), area, 0, top_left - area.topLeft())
        self.moving = True
        self.view.move(rect.topLeft())
        if not self.guide:
            self.guide = AnchorGuide(self.view)
        self.guide.display(screen, rect, nearest_anchor(rect, area))

    def save(self, cursor):
        screen = QApplication.screenAt(cursor) or self.view.screen()
        area = screen.availableGeometry()
        rect = anchored_rect(self.view.size(), area, 0, self.view.pos() - area.topLeft())
        index = nearest_anchor(rect, area)
        offset = offset_for(rect, area, index)
        self.saved = Placement(screen.name(), identity(screen), index, offset.x(), offset.y())
        self.view.move(rect.topLeft())
        self.cancel()
        self.saved.save(self.path)

    def cancel(self):
        self.press = None
        self.moving = False
        if self.guide:
            self.guide.pulse.stop()
            self.guide.close()
            self.guide.deleteLater()
            self.guide = None
