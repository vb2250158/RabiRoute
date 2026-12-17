"""Native desktop widget surfaces. Only individual rounded cards have a material."""
from __future__ import annotations

import ctypes
import sys
from dataclasses import dataclass
from functools import lru_cache
from random import Random

from PySide6.QtCore import QEvent, QSize, Qt, Slot
from PySide6.QtGui import QBrush, QColor, QFont, QImage, QLinearGradient, QPainter, QPainterPath, QPen, QPixmap
from PySide6.QtWidgets import QApplication, QWidget

from .agent_icon import agent_icon
from .theme import application_theme_definition
from .theme_colors import lightness, mix, on_accent, readable

FONT = "Microsoft YaHei UI"
RADIUS = 18
ACTION_SIZE = 30
APPEAR_MS = 220
PRESS_MS = 170
EXIT_MS = 140


@dataclass(frozen=True)
class WidgetColors:
    surface: QColor
    text: QColor
    secondary: QColor
    accent: QColor
    ink: QColor
    shadow: QColor
    translucent: bool
    link: QColor
    radius: int | None
    opacity: int
    shadow_style: str

    @classmethod
    def current(cls, style=None):
        pal = QApplication.palette()
        base = pal.window().color()
        fg = pal.windowText().color()
        accent = pal.highlight().color()
        if style and style["theme"] == "custom":
            base = QColor(style["background"])
            fg = on_accent(base)
        if style and style["theme"] != "follow":
            accent = QColor(style["accent"])
        definition = application_theme_definition()
        style = style or {}
        fg = readable(fg, base)
        muted = readable(mix(base, fg, .75), base)
        link = pal.link().color() if style.get("theme", "follow") == "follow" else accent
        accent = readable(accent, base, 3.0)
        return cls(base, fg, muted, accent, on_accent(accent),
                   pal.shadow().color(), allows_transparency(), readable(link, base),
                   style.get("radius", definition.get("radius")),
                   style.get("opacity", definition.get("glass_opacity", 84)),
                   definition.get("shadow", "none"))

    def corner(self, fallback):
        return self.radius if self.radius is not None else fallback

    def css(self, amount):
        return tint(self.text, amount).name(QColor.HexArgb)


def allows_motion():
    """Read the current preference at the gesture, including changes while the tray was open."""
    if sys.platform == "win32":
        enabled = ctypes.c_int()
        # SPI_GETCLIENTAREAANIMATION follows Windows Settings > Accessibility > Visual effects.
        if ctypes.windll.user32.SystemParametersInfoW(0x1042, 0, ctypes.byref(enabled), 0):
            return bool(enabled.value)
    return QApplication.isEffectEnabled(Qt.UI_General)


@lru_cache(maxsize=1)
def allows_transparency():
    if sys.platform != "win32":
        return True
    import winreg
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER,
                r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize") as key:
            enabled = winreg.QueryValueEx(key, "EnableTransparency")[0]
        # Respect the Windows high-contrast flag, even with transparency enabled.
        class Contrast(ctypes.Structure):
            _fields_ = [("size", ctypes.c_uint), ("flags", ctypes.c_uint), ("scheme", ctypes.c_void_p)]
        info = Contrast()
        info.size = ctypes.sizeof(info)
        ctypes.windll.user32.SystemParametersInfoW(0x42, info.size, ctypes.byref(info), 0)
        return bool(enabled) and not (info.flags & 1)
    except OSError:
        return False


@lru_cache(maxsize=1)
def frost():
    """A static, faint grain. Cache one tile so the texture never flickers on redraw."""
    tile = QImage(64, 64, QImage.Format_ARGB32_Premultiplied)
    noise = Random(24)
    for y in range(tile.height()):
        for x in range(tile.width()):
            value = noise.randrange(-5, 6)
            tone = 255 if value > 0 else 0
            tile.setPixelColor(x, y, QColor(tone, tone, tone, abs(value)))
    return QBrush(tile)


class DesktopSurface(QWidget):
    """Keep the host transparent. Windows accent blur covers even masked gaps."""
    def __init__(self, interactive=False):
        flags = Qt.Tool | Qt.FramelessWindowHint | Qt.WindowStaysOnTopHint
        super().__init__(None, flags if interactive else flags | Qt.WindowDoesNotAcceptFocus)
        self.setAttribute(Qt.WA_TranslucentBackground)
        self.setAttribute(Qt.WA_ShowWithoutActivating)
        self.colors = WidgetColors.current()
        self.placement = None
        self.pack = {}
        self.content = {}
        self.record = None
        # Return to Qt before it submits the window. Wrapping QWidget.event()
        # in Python can stall the remote input thread during a GPU present.
        self.installEventFilter(self)

    def apply_record(self, record):
        if self.record == record or self.placement.moving:
            return
        if record:
            self.placement.preset(record["anchor"], record["placement"])
        self.pack = record["pack"] if record else {}
        self.content = self.pack.get("content", {})
        self.colors = WidgetColors.current(self.pack.get("style"))
        self.theme_changed()
        self.design_changed()
        self.reposition()
        self.update()
        self.record = record

    def design_changed(self):
        """Rebuild only the parts that depend on this widget's content."""

    def configure_position(self, directory, key):
        from .widget_position import PositionController
        self.placement = PositionController(self, directory, key)

    @Slot()
    def screen_changed(self, *_):
        if self.placement and self.isVisible() and not self.placement.moving:
            self.placement.refresh.start(75)

    def placement_screen(self, default_screen):
        saved = self.placement.saved
        return saved.screen() if saved else default_screen

    def set_placed_geometry(self, default):
        if not self.placement.moving:
            saved = self.placement.saved
            self.setGeometry(saved.geometry(default.size()) if saved else default)

    def reposition(self):
        if self.placement.saved:
            self.set_placed_geometry(self.geometry())

    def drag_to(self, top_left, cursor):
        self.placement.drag(top_left, cursor)

    def anchor_changed(self):
        """Refresh anchor-dependent visuals without moving the grabbed window."""
        self.update()

    def save_position(self, cursor):
        self.placement.save(cursor)

    def click_action(self):
        try:
            if self.placement.action_path.read_text(encoding="utf-8").strip() == "compose":
                return "compose"
        except (OSError, UnicodeError):
            pass
        return "open"

    def mousePressEvent(self, event):
        if self.placement and event.button() == Qt.LeftButton:
            self.placement.press = event.globalPosition().toPoint() - self.pos()
            event.accept()
        else:
            super().mousePressEvent(event)

    def mouseMoveEvent(self, event):
        state = self.placement
        if state and state.press is not None and event.buttons() & Qt.LeftButton:
            cursor = event.globalPosition().toPoint()
            target = cursor - state.press
            if state.moving or (target - self.pos()).manhattanLength() >= QApplication.startDragDistance():
                self.drag_to(target, cursor)
            event.accept()
        else:
            super().mouseMoveEvent(event)

    def finish_drag(self, event):
        if self.placement.moving:
            self.save_position(event.globalPosition().toPoint())
            return True
        self.placement.press = None
        return False

    def mouseReleaseEvent(self, event):
        if self.placement and event.button() == Qt.LeftButton:
            self.finish_drag(event)
        else:
            super().mouseReleaseEvent(event)

    def hideEvent(self, event):
        if self.placement:
            self.placement.refresh.stop()
            self.placement.cancel()
        super().hideEvent(event)

    def eventFilter(self, watched, event):
        if watched is self and event.type() in (QEvent.PaletteChange, QEvent.ApplicationPaletteChange):
            allows_transparency.cache_clear()
            colors = WidgetColors.current(self.pack.get("style"))
            if colors != self.colors:
                self.colors = colors
                self.theme_changed()
        return False

    def showEvent(self, event):
        super().showEvent(event)
        if sys.platform != "win32" or QApplication.platformName() != "windows":
            return
        # Windows 11 can outline even a fully transparent tool window. The only
        # contours should be our own cards. Older DWM versions ignore these hints.
        try:
            hwnd = ctypes.c_void_p(int(self.winId()))
            for attribute, value in ((33, 1), (34, 0xFFFFFFFE)):  # DONOTROUND, BORDER_COLOR_NONE
                data = ctypes.c_uint(value)
                ctypes.windll.dwmapi.DwmSetWindowAttribute(
                    hwnd, attribute, ctypes.byref(data), ctypes.sizeof(data))
        except (AttributeError, OSError):
            pass

    def theme_changed(self):
        self.update()

    def pad(self, p, rect, radius=RADIUS, focus=0.):
        colors = self.colors
        p.save()
        p.setPen(Qt.NoPen)
        accent, surface = colors.accent, colors.surface
        radius = min(colors.corner(radius), rect.width()/2, rect.height()/2)
        if colors.translucent:
            # Remain inside the existing margin and hit area, even on the bottom row.
            if colors.shadow_style != "none":
                strength = .10 if colors.shadow_style == "strong" else .045
                for dy in (3., 2., 1.):
                    p.setBrush(tint(colors.shadow, strength))
                    p.drawRoundedRect(rect.translated(0., dy), radius, radius)
            opacity = colors.opacity / 100
            fill = QLinearGradient(rect.topLeft(), rect.bottomRight())
            fill.setColorAt(0, tint(mix(surface, accent, .11 + .08*focus), opacity))
            fill.setColorAt(.45, tint(surface, opacity + .05))
            fill.setColorAt(1, tint(mix(surface, accent, .045), opacity))
            p.setBrush(fill)
            p.drawRoundedRect(rect, radius, radius)
            p.setBrush(frost())
        else:
            p.setBrush(surface)
        edge = QLinearGradient(rect.topLeft(), rect.bottomLeft())
        edge.setColorAt(0, tint(mix(colors.text, accent, .65), .32 + .35*focus))
        edge.setColorAt(1, tint(colors.text, .16))
        p.setPen(QPen(edge, 1.))
        p.drawRoundedRect(rect, radius, radius)
        p.restore()


def tint(color, opacity):
    result = QColor(color)
    result.setAlphaF(max(0., min(1., opacity)))
    return result


def stroke(color, width=1.6):
    return QPen(color, width, Qt.SolidLine, Qt.RoundCap, Qt.RoundJoin)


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


def widget_text(p, rect, value, color, size=13, bold=False, center=False):
    font = QFont(FONT)
    font.setPixelSize(size)
    font.setWeight(QFont.DemiBold if bold else QFont.Normal)
    p.setFont(font)
    p.setPen(color)
    p.drawText(rect, Qt.AlignCenter if center else Qt.AlignVCenter | Qt.AlignLeft,
               p.fontMetrics().elidedText(value, Qt.ElideRight, rect.width()))


def agent_mark(provider, foreground, scale):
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
