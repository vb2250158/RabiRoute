"""Local, non-interactive companion cards on the standard desktop surface."""
from __future__ import annotations

import base64
from datetime import date, datetime

from PySide6.QtCore import QRect, QRectF, Qt, QTimer, QLocale
from PySide6.QtGui import QFont, QFontMetrics, QPainter, QPainterPath, QPixmap
from PySide6.QtWidgets import QApplication

from .widget_style import DesktopSurface, FONT, mix


class PersonalWidget(DesktopSurface):
    def __init__(self, directory, key):
        super().__init__()
        self.configure_position(directory, key)
        self.timer = QTimer(self)
        self.timer.setSingleShot(True)
        self.timer.timeout.connect(self.tick)
        self.image = None
        self.scroll = 0
        self.setCursor(Qt.OpenHandCursor)

    def stop(self):
        self.timer.stop()
        self.hide()
        self.image = None

    def design_changed(self):
        self.timer.stop()
        self.image = None
        self.scroll = 0
        if self.pack["kind"] == "photo":
            photo = self.content["photo"]
            raw = base64.b64decode(photo.split(",", 1)[1], validate=True)
            if (not photo.startswith("data:image/png;base64,") or raw[:8] != b"\x89PNG\r\n\x1a\n"
                    or raw[12:24] != b"IHDR\0\0\1\0\0\0\1\0" or b"acTL" in raw[:64]):
                raise ValueError("Unexpected photo size")
            self.image = QPixmap()
            if not self.image.loadFromData(raw, "PNG"):
                raise ValueError("Invalid widget photo")
        self.setWindowTitle("Rabi · " + self.pack["name"])
        self.tick()
        self.show()

    def tick(self):
        kind = self.pack["kind"]
        now = datetime.now()
        self.subtitle = ""
        if kind == "clock":
            stamp = "%I:%M" if self.content["clock12"] else "%H:%M"
            if self.content["seconds"]:
                stamp += ":%S"
            if self.content["clock12"]:
                stamp += " %p"
            self.value = now.strftime(stamp)
            self.subtitle = QLocale.system().toString(now.date(), QLocale.LongFormat)
        elif kind == "countdown":
            delta = (date.fromisoformat(self.content["date"]) - now.date()).days
            self.value = ("还有 " + str(delta) + " 天" if delta > 0 else
                          "已过 " + str(-delta) + " 天" if delta < 0 else "就是今天")
            self.subtitle = self.content["date"]
        else:
            self.value = self.content.get("text", "")
        self.setAccessibleName(" ".join((self.pack["name"], self.value, self.subtitle)).strip())
        if kind in ("clock", "countdown"):
            # Align to a boundary after wake or a system clock adjustment.
            delay = 1000 - now.microsecond // 1000
            if not self.content.get("seconds"):
                delay += (59 - now.second) * 1000
            self.timer.start(delay + 8)
        if not self.placement.moving:
            self.reposition()
        self.update()

    def reposition(self):
        if not self.pack:
            return
        screen = self.placement_screen(QApplication.primaryScreen())
        if not screen:
            return
        area = screen.availableGeometry()
        width = min(area.width(), self.content["width"] + 12)
        room = max(1, width - 48)
        self.face = QFont(FONT)
        size = self.content["size"]
        self.face.setPixelSize(size)
        self.face.setWeight(QFont.Medium if self.pack["kind"] == "note" else QFont.DemiBold)
        self.align = {"left": Qt.AlignLeft, "center": Qt.AlignHCenter, "right": Qt.AlignRight}[self.content["align"]]
        self.offset = 26 if self.content["title"] else 0
        if self.image is not None:
            self.body_height = room
        elif self.pack["kind"] == "note":
            self.body_height = QFontMetrics(self.face).boundingRect(
                QRect(0, 0, room, 100000), Qt.TextWrapAnywhere | Qt.TextWordWrap, self.value).height() + 2
        else:
            while size > 10 and QFontMetrics(self.face).horizontalAdvance(self.value) > room:
                size -= 1
                self.face.setPixelSize(size)
            self.body_height = QFontMetrics(self.face).height() + 4
        self.visible_height = min(self.body_height, max(40, min(420, area.height() - 120)))
        self.scroll = max(0, min(self.scroll, self.body_height - self.visible_height))
        height = min(area.height(), 44 + self.offset + self.visible_height + (25 if self.subtitle else 0))
        self.set_placed_geometry(QRect(area.right() - width - 24, area.top() + 24, width, height))

    def wheelEvent(self, event):
        if self.visible_height < self.body_height:
            self.scroll = min(self.body_height - self.visible_height, max(0, self.scroll - event.angleDelta().y() // 3))
            self.update()
            event.accept()
        else:
            super().wheelEvent(event)

    def paintEvent(self, event):
        if not self.pack:
            return
        c = self.colors
        w = self.width() - 48
        with QPainter(self) as p:
            p.setRenderHints(QPainter.Antialiasing | QPainter.SmoothPixmapTransform)
            self.pad(p, QRectF(self.rect()).adjusted(6, 6, -6, -6))
            small = QFont(FONT)
            small.setPixelSize(13)
            p.setFont(small)
            if self.offset:
                p.setPen(mix(c.text, c.accent, .36))
                p.drawText(QRect(24, 20, w, 20), self.align | Qt.AlignVCenter,
                           p.fontMetrics().elidedText(self.pack["name"], Qt.ElideRight, w))
            body = QRect(24, 22 + self.offset, w, self.visible_height)
            p.save()
            p.setClipRect(body)
            if self.image is not None:
                path = QPainterPath()
                radius = max(0, self.pack["style"]["radius"] - 6)
                path.addRoundedRect(QRectF(body), radius, radius)
                p.setClipPath(path, Qt.IntersectClip)
                p.drawPixmap(QRect(body.x(), body.y(), w, w), self.image)
            else:
                p.setFont(self.face)
                p.setPen(c.text)
                p.drawText(QRect(body.x(), body.y()-self.scroll, w, self.body_height),
                           self.align | Qt.AlignVCenter | Qt.TextWordWrap | Qt.TextWrapAnywhere, self.value)
            p.restore()
            if self.subtitle:
                p.setPen(c.secondary)
                p.drawText(QRect(24, self.height()-42, w, 20), self.align | Qt.AlignVCenter,
                           p.fontMetrics().elidedText(self.subtitle, Qt.ElideRight, w))
            elif self.body_height > self.visible_height:
                p.setPen(Qt.NoPen)
                p.setBrush(c.accent)
                p.drawRoundedRect(QRectF(self.width()-15, body.y()+self.scroll*self.visible_height/self.body_height,
                                         3, self.visible_height**2/self.body_height), 1.5, 1.5)
