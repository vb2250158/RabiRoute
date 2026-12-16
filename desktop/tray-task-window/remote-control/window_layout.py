"""Local viewing preferences. A floating preview never overwrites the main window."""
import hashlib
import json
import logging

from PySide6.QtCore import QIODevice, QRect, QSaveFile, QSize, Qt
from PySide6.QtGui import QRegion
from PySide6.QtWidgets import QApplication, QWidget

from rabiroute_tray.widget_position import Placement, identity, nearest_anchor, offset_for


MINIMUM = QSize(400, 240)


class WindowLayout:
    def __init__(self, directory, config, placement):
        device = json.dumps([config.get("ownerDeviceId") or "", config["instanceId"]]).encode()
        self.directory = directory / "remote-control" / hashlib.sha256(device).hexdigest()
        self.path = self.directory / "window.json"
        self.placement = placement
        # Use the former shared anchor as an initial position only.
        self.primary = placement.saved
        self.select("window")
        self.size = QSize()
        self.full = False
        self.applied = QRect()
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
            width, height = data["width"], data["height"]
            if all(type(n) is int and 0 < n < 100000 for n in (width, height)):
                self.size = QSize(width, height)
                self.full = data.get("full") is True
        except (OSError, ValueError, TypeError, KeyError):
            pass

    def select(self, mode):
        position = self.placement
        position.path = self.directory / (mode + "-position.json")
        position.saved = Placement.read(position.path) or self.primary
        if mode == "window":
            self.primary = position.saved

    def remember(self, rect, full):
        # Do not replace an unplugged monitor's anchor or size with its fallback.
        size = self.size
        if rect is not None and rect.isValid() and (self.applied != rect or size.isEmpty()):
            size = rect.size()
            # A system maximize/minimize may have replaced the live rectangle.
            # Build the anchor from Qt's normalGeometry, never the maximized HWND.
            saved = self.placement.saved
            if not saved or saved.geometry(size) != rect:
                screen = QApplication.screenAt(rect.center()) or QApplication.primaryScreen()
                area = screen.availableGeometry()
                anchor = nearest_anchor(rect, area)
                offset = offset_for(rect, area, anchor)
                saved = Placement(screen.name(), identity(screen), anchor, offset.x(), offset.y())
            if saved != self.placement.saved or not self.placement.path.exists():
                saved.save(self.placement.path)
            self.primary = self.placement.saved = saved
            self.applied = QRect(rect)
        if size.isEmpty() or (size == self.size and full == self.full):
            return
        self.size, self.full = size, full
        try:
            self.directory.mkdir(parents=True, exist_ok=True)
            file = QSaveFile(str(self.path))
            data = json.dumps(dict(width=size.width(), height=size.height(), full=full)).encode()
            if not file.open(QIODevice.WriteOnly) or file.write(data) != len(data) or not file.commit():
                raise OSError(file.errorString())
        except OSError:
            logging.exception("Could not save remote window size")


class ResizeFrame(QWidget):
    """A narrow border around the video, never the remote pointer's hit area."""
    def __init__(self, owner):
        super().__init__(owner)
        self.owner = owner
        self.setMouseTracking(True)
        self.drag = None
        self.hide()

    def sync(self):
        view = self.owner
        if (view.mode != "window" or view.exclusive or view.maximized or view.closing
                or view.motion.state() == view.motion.State.Running):
            self.drag = None
            self.hide()
            return
        if self.geometry() != view.rect() or self.isHidden():
            self.setGeometry(view.rect())
            self.setMask(QRegion(self.rect()) - QRegion(self.rect().adjusted(6, 3, -6, -6)))
            self.show()

    def edges(self, point):
        x = -1 if point.x() < 16 else 1 if point.x() >= self.width()-16 else 0
        y = -1 if point.y() < 16 else 1 if point.y() >= self.height()-16 else 0
        return x, y

    def mousePressEvent(self, event):
        if event.button() == Qt.LeftButton:
            self.drag = (event.globalPosition().toPoint(), self.owner.geometry(), *self.edges(event.position()))

    def mouseMoveEvent(self, event):
        if self.drag and event.buttons() & Qt.LeftButton:
            origin, initial, x, y = self.drag
            delta = event.globalPosition().toPoint() - origin
            rect = QRect(initial)
            area = (QApplication.screenAt(initial.center()) or self.owner.screen()).availableGeometry()
            if x < 0:
                rect.setLeft(max(area.left(), min(initial.left()+delta.x(), initial.right()+1-MINIMUM.width())))
            elif x > 0:
                rect.setRight(min(area.right(), max(initial.right()+delta.x(), initial.left()+MINIMUM.width()-1)))
            if y < 0:
                rect.setTop(max(area.top(), min(initial.top()+delta.y(), initial.bottom()+1-MINIMUM.height())))
            elif y > 0:
                rect.setBottom(min(area.bottom(), max(initial.bottom()+delta.y(), initial.top()+MINIMUM.height()-1)))
            self.owner.setGeometry(rect)
            return
        self.owner.hover_at(event.position())
        x, y = self.edges(event.position())
        self.setCursor(Qt.SizeFDiagCursor if x*y > 0 else Qt.SizeBDiagCursor if x*y < 0
                       else Qt.SizeHorCursor if x else Qt.SizeVerCursor)

    def mouseReleaseEvent(self, event):
        if self.drag and event.button() == Qt.LeftButton:
            self.drag = None
            self.owner.remember_window()
