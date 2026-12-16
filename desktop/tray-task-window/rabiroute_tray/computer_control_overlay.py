"""Qt presentation for the original ComputerService; it never injects input or owns tasks."""
from __future__ import annotations

import base64
import binascii
import ctypes
import json
import math
import os
import sys
import threading
import time
from pathlib import Path
from typing import Any

from PySide6.QtCore import QByteArray, QPoint, QPointF, QRect, QRectF, Qt, QObject, Signal, QTimer
from PySide6.QtGui import QColor, QFont, QPainter, QPainterPath, QPalette, QPen, QPixmap
from PySide6.QtSvg import QSvgRenderer
from PySide6.QtWidgets import QApplication, QWidget, QHBoxLayout, QVBoxLayout, QLabel, QPushButton, QSizePolicy

# The installed standalone entry uses its own packaged parent, never the caller's cwd.
if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from rabiroute_tray.theme import apply_rabi_application_theme
from rabiroute_tray.themes import register_custom_theme


def physical_bounds(screen) -> tuple[int, int, int, int]:
    """Read native monitor pixels so mixed-DPI Qt screens don't reinterpret source coordinates."""
    if os.name == "nt":
        from ctypes import wintypes

        class MonitorInfo(ctypes.Structure):
            _fields_ = [("size", wintypes.DWORD), ("monitor", wintypes.RECT),
                        ("work", wintypes.RECT), ("flags", wintypes.DWORD),
                        ("device", wintypes.WCHAR * 32)]

        result = []
        callback_type = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HMONITOR,
                                           wintypes.HDC, ctypes.POINTER(wintypes.RECT), wintypes.LPARAM)

        def visit(monitor, _dc, _rect, _data):
            info = MonitorInfo()
            info.size = ctypes.sizeof(info)
            if ctypes.windll.user32.GetMonitorInfoW(monitor, ctypes.byref(info)) and info.device == screen.name():
                r = info.monitor
                result.append((r.left, r.top, r.right - r.left, r.bottom - r.top))
            return True

        callback = callback_type(visit)
        ctypes.windll.user32.EnumDisplayMonitors(None, None, callback, 0)
        if result:
            return result[0]
    geometry = screen.geometry()
    ratio = screen.devicePixelRatio()
    return geometry.x(), geometry.y(), round(geometry.width() * ratio), round(geometry.height() * ratio)


def map_source_point(source: dict, x: float, y: float) -> tuple[float, float]:
    if source.get("coordinateSpace") == "capture":
        bounds = source.get("bounds", {})
        dimensions = source.get("imageView") or source
        width, height = dimensions.get("width", 0), dimensions.get("height", 0)
        if width <= 0 or height <= 0:
            raise ValueError("Capture coordinates require the original source dimensions")
        return bounds.get("x", 0) + x * bounds["width"] / width, bounds.get("y", 0) + y * bounds["height"] / height
    return x, y


def stroke_prefix(points, progress):
    if progress >= 1:
        path = QPainterPath(points[0])
        for point in points[1:]:
            path.lineTo(point)
        return path
    segments = [(a, b, math.hypot(b.x() - a.x(), b.y() - a.y())) for a, b in zip(points, points[1:])]
    remaining = progress * sum(length for _, _, length in segments)
    path = QPainterPath(points[0])
    for a, b, length in segments:
        if length > remaining:
            path.lineTo(a + (b - a) * (remaining / length))
            break
        path.lineTo(b)
        remaining -= length
    return path


def effect_pen(pen, width, color):
    result = QPen(pen)
    result.setWidthF(width)
    dash_pattern = pen.dashPattern()
    if dash_pattern:
        result.setDashPattern([length * max(1, pen.widthF()) / width for length in dash_pattern])
    result.setColor(color)
    return result


def soft_stroke(painter, path, pen, color, radius, opacity):
    if radius > 0 and opacity > 0:
        core_width = max(1, pen.widthF())
        for spread, strength in ((1, .07), (.72, .11), (.46, .16), (.23, .24)):
            tint = QColor(color)
            tint.setAlphaF(opacity * strength)
            painter.setPen(effect_pen(pen, core_width + radius * spread * 2, tint))
            painter.drawPath(path)


def paint_outline(painter, path, pen, style):
    core = pen.color()
    core_width = max(1, pen.widthF())
    shadow = style.get("shadow", {})
    shadow_opacity = core.alphaF() * shadow.get("opacity", 0)
    if shadow_opacity > 0:
        shadow_path = path.translated(shadow.get("offsetX", 0), shadow.get("offsetY", 0))
        shadow_color = QColor(shadow.get("color", "#000000"))
        blur = shadow.get("blur", 0)
        soft_stroke(painter, shadow_path, pen, shadow_color, blur, shadow_opacity)
        shadow_color.setAlphaF(shadow_opacity if blur == 0 else shadow_opacity * .5)
        painter.setPen(effect_pen(pen, core_width, shadow_color))
        painter.drawPath(shadow_path)
    glow = style.get("glow", {})
    soft_stroke(painter, path, pen, core, glow.get("radius", 0), core.alphaF() * glow.get("opacity", 0))
    outline = style.get("outline", {})
    outline_width = outline.get("width", 0)
    outline_opacity = core.alphaF() * outline.get("opacity", 0)
    if outline_width > 0 and outline_opacity > 0:
        color = QColor(outline.get("color", "#000000"))
        color.setAlphaF(outline_opacity)
        painter.setPen(effect_pen(pen, core_width + outline_width * 2, color))
        painter.drawPath(path)
    painter.setPen(pen)
    painter.drawPath(path)


def animation_state(animation, started_at, now):
    duration = animation.get("durationMs", 0)
    if started_at is None or duration <= 0:
        return 1, 1, None
    elapsed = now - started_at - animation.get("delayMs", 0)
    if elapsed < 0:
        return 0, 0, -elapsed
    if elapsed < duration:
        return elapsed / duration, 1, 16
    if "holdMs" not in animation and "fadeOutMs" not in animation:
        return 1, 1, None
    remaining = duration + animation.get("holdMs", 0) - elapsed
    if remaining > 0:
        return 1, 1, remaining
    fade = animation.get("fadeOutMs", 0)
    if -remaining < fade:
        return 1, 1 + remaining / fade, 16
    return 1, 0, None


class DrawingSurface(QWidget):
    def __init__(self, screen):
        super().__init__(None, Qt.WindowType.Tool | Qt.WindowType.FramelessWindowHint |
                         Qt.WindowType.WindowStaysOnTopHint | Qt.WindowType.WindowTransparentForInput |
                         Qt.WindowType.WindowDoesNotAcceptFocus)
        self.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground)
        self.setAttribute(Qt.WidgetAttribute.WA_ShowWithoutActivating)
        self.setGeometry(screen.geometry())
        self.screen_name = screen.name()
        self.physical = physical_bounds(screen)
        self.state: dict[str, Any] = {}
        self.canvas_renderers: dict[str, QSvgRenderer] = {}
        self.capture_excluded: bool | None = None
        self.animation_tick = QTimer(self)
        self.animation_tick.setSingleShot(True)
        self.animation_tick.timeout.connect(self.update)

    def ensure_native_visible(self):
        if os.name == "nt" and QApplication.platformName() == "windows":
            user32 = ctypes.windll.user32
            user32.ShowWindow(ctypes.c_void_p(int(self.winId())), 4)
            self.native_visible = bool(user32.IsWindowVisible(ctypes.c_void_p(int(self.winId()))))
            self.capture_excluded = bool(user32.SetWindowDisplayAffinity(ctypes.c_void_p(int(self.winId())), 0x11))
        else:
            self.native_visible = None

    def raise_for_annotation(self):
        if os.name == "nt" and QApplication.platformName() == "windows":
            hwnd = ctypes.c_void_p(int(self.winId()))
            ctypes.windll.user32.SetWindowPos(hwnd, ctypes.c_void_p(-1), 0, 0, 0, 0, 0x13)
            self.native_visible = bool(ctypes.windll.user32.IsWindowVisible(hwnd))

    def showEvent(self, event):
        super().showEvent(event)
        QTimer.singleShot(0, self.ensure_native_visible)

    def point(self, source, x, y):
        px, py = map_source_point(source, x, y)
        left, top, width, height = self.physical
        return QPointF((px - left) * self.width() / width, (py - top) * self.height() / height)

    def paintEvent(self, _event):
        painter = QPainter(self)
        painter.setRenderHint(QPainter.RenderHint.Antialiasing)
        now = time.time() * 1000
        next_frame = None
        for layer in self.state.get("layers", []):
            source = layer.get("source", {})
            renderer = self.canvas_renderers.get(layer.get("layerId"))
            if renderer:
                bounds = layer["canvas"]["bounds"]
                x, y, width, height = (bounds[key] for key in ("x", "y", "width", "height"))
                area = QRectF(self.point(source, x, y), self.point(source, x + width, y + height))
                renderer.render(painter, area)
            for shape in layer.get("objects", []):
                start = layer.get("animationStarts", {}).get(shape.get("id"))
                progress, opacity, frame = animation_state(shape.get("animation", {}), start, now)
                if frame is not None and (next_frame is None or frame < next_frame):
                    next_frame = frame
                if opacity <= 0:
                    continue
                style = shape.get("style", {})
                color = QColor(style.get("color", "#3de0cf"))
                color.setAlphaF(max(0, min(1, style.get("opacity", 1))) * opacity)
                pen = QPen(color, style.get("lineWidth", 2))
                if style.get("dashed"):
                    pen.setStyle(Qt.PenStyle.DashLine)
                painter.setBrush(Qt.BrushStyle.NoBrush)
                bounds = shape.get("bounds", {})
                x, y, width, height = (bounds.get(k, 0) for k in ("x", "y", "width", "height"))
                a, b = self.point(source, x, y), self.point(source, x + width, y + height)
                rect = QRectF(a, b)
                kind = shape.get("type")
                if progress == 0:
                    continue
                path = QPainterPath()
                if kind == "rect":
                    if progress == 1:
                        path.addRect(rect)
                    else:
                        path = stroke_prefix([a, rect.topRight(), b, rect.bottomLeft(), a], progress)
                elif kind == "ellipse":
                    if progress == 1:
                        path.addEllipse(rect)
                    else:
                        path.arcMoveTo(rect, 90)
                        path.arcTo(rect, 90, -360 * progress)
                elif kind == "highlight":
                    color.setAlphaF(min(color.alphaF(), 0.35))
                    painter.fillRect(rect, color)
                elif kind == "text":
                    painter.setPen(pen)
                    font = QFont()
                    font.setPointSizeF(style.get("fontSize", 14))
                    painter.setFont(font)
                    painter.drawText(a, str(shape.get("text", "")))
                elif kind in ("arrow", "path"):
                    points = [self.point(source, p["x"], p["y"]) for p in shape.get("points", [])]
                    if len(points) < 2:
                        continue
                    path = stroke_prefix(points, progress)
                    if kind == "arrow" and progress == 1:
                        angle = math.atan2(points[-1].y() - points[-2].y(), points[-1].x() - points[-2].x())
                        for offset in (-0.5, 0.5):
                            end = points[-1] - QPointF(12 * math.cos(angle + offset), 12 * math.sin(angle + offset))
                            path.moveTo(points[-1])
                            path.lineTo(end)
                if not path.isEmpty():
                    paint_outline(painter, path, pen, style)
        if next_frame is None:
            self.animation_tick.stop()
        else:
            interval = min(2_147_483_647, max(1, math.ceil(next_frame)))
            if not self.animation_tick.isActive() or self.animation_tick.remainingTime() > interval:
                self.animation_tick.start(interval)
        pointers = self.state.get("pointers")
        if pointers is None:
            pointer = self.state.get("pointer")
            source = self.state.get("source") or {}
            pointers = ([{**pointer, "space": "desktop", "label": source.get("label")}]
                        if pointer and self.state.get("controlSessionId") else [])
        labels = []
        for pointer in pointers:
            if pointer.get("space") != "desktop":
                continue
            point = self.point({"coordinateSpace": "desktop"}, pointer["x"], pointer["y"])
            if not 0 <= point.x() < self.width() or not 0 <= point.y() < self.height():
                continue
            label = str(pointer.get("label") or "").strip() or "Rabi"
            painter.setPen(QPen(QColor(pointer.get("color") or "#3de0cf"), 3))
            painter.drawEllipse(point, 7, 7)
            width = self.fontMetrics().horizontalAdvance(label) + 8
            height = self.fontMetrics().height() + 4
            x = min(max(0, point.x() + 12), max(0, self.width() - width))
            y = min(max(0, point.y() - height / 2), max(0, self.height() - height))
            rect = QRectF(x, y, width, height)
            # Move only the label. A shared landing point retains its exact coordinates.
            while any(rect.intersects(other) for other in labels):
                rect.translate(0, -height if y > self.height() / 2 else height)
            labels.append(rect)
            background = self.palette().toolTipBase().color()
            background.setAlpha(238)
            painter.fillRect(rect, background)
            painter.setPen(self.palette().toolTipText().color())
            painter.drawText(rect.topLeft() + QPointF(4, 2 + self.fontMetrics().ascent()), label)


def centered_bar_position(work_area: QRect, width: int, height: int, placement: str) -> QPoint:
    """Place in the active display's work area, including negative screen origins."""
    margin = min(16, max(0, min(work_area.width(), work_area.height()) // 8))
    x = work_area.left() + max(0, (work_area.width() - width) // 2)
    top = work_area.top() + margin
    bottom = work_area.top() + work_area.height() - height - margin
    y = bottom if placement == "bottom-center" else top
    return QPoint(x, max(work_area.top(), y))


class ElidedLabel(QLabel):
    def paintEvent(self, _event):
        painter = QPainter(self)
        painter.setPen(self.palette().color(self.foregroundRole()))
        text = self.fontMetrics().elidedText(self.text(), Qt.TextElideMode.ElideRight, self.width())
        painter.drawText(self.rect(), Qt.AlignmentFlag.AlignLeft | Qt.AlignmentFlag.AlignVCenter, text)


class AgentIcon(QLabel):
    def __init__(self):
        super().__init__()
        self.setObjectName("controlAvatar")
        self.setAlignment(Qt.AlignmentFlag.AlignCenter)
        self._appearance = None

    def set_icon(self, data, size, colors):
        key = (data, size, colors)
        if self._appearance == key:
            return
        self._appearance = key
        self.setFixedSize(size, size)
        self.setPixmap(QPixmap())
        self.setText("")
        self.setStyleSheet("")
        pixmap = QPixmap()
        if isinstance(data, str) and data.startswith("data:image/") and len(data) <= 700_000:
            try:
                pixmap.loadFromData(base64.b64decode(data.split(",", 1)[1], validate=True))
            except (IndexError, binascii.Error, ValueError):
                pass
        if not pixmap.isNull():
            scale = self.devicePixelRatioF()
            pixels = round(size * scale)
            pixmap = pixmap.scaled(pixels, pixels, Qt.AspectRatioMode.KeepAspectRatio, Qt.TransformationMode.SmoothTransformation)
            pixmap.setDevicePixelRatio(scale)
            self.setPixmap(pixmap)
        else:
            color, background = colors
            self.setText("?")
            self.setStyleSheet(f"color: {color}; background: {background}; border-radius: {size // 2}px;"
                               f"font-size: {size // 2 + 2}px; font-weight: 600;")


class ControlBar(QWidget):
    def __init__(self, stop):
        super().__init__(None, Qt.WindowType.Tool | Qt.WindowType.FramelessWindowHint |
                         Qt.WindowType.WindowStaysOnTopHint | Qt.WindowType.WindowDoesNotAcceptFocus)
        self.setAttribute(Qt.WidgetAttribute.WA_ShowWithoutActivating)
        self.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground)
        self.setObjectName("computerControlBar")
        self.avatar = AgentIcon()
        self._icon_data = None
        self.title_label = ElidedLabel()
        self.title_label.setObjectName("controlTitle")
        self.subtitle_label = ElidedLabel()
        self.subtitle_label.setObjectName("controlSubtitle")
        for label in (self.title_label, self.subtitle_label):
            label.setTextFormat(Qt.TextFormat.PlainText)
            label.setMinimumWidth(0)
            label.setSizePolicy(QSizePolicy.Policy.Ignored, QSizePolicy.Policy.Preferred)
        self.button = QPushButton("停止")
        self.button.setObjectName("controlStop")
        self.button.setFocusPolicy(Qt.FocusPolicy.NoFocus)
        self.button.clicked.connect(stop)
        text = QVBoxLayout()
        text.setSpacing(0)
        text.addWidget(self.title_label)
        text.addWidget(self.subtitle_label)
        primary = QHBoxLayout()
        primary.setSpacing(9)
        primary.addWidget(self.avatar)
        primary.addLayout(text, 1)
        primary.addWidget(self.button)
        layout = QVBoxLayout(self)
        layout.setContentsMargins(14, 6, 9, 6)
        layout.setSpacing(2)
        layout.addLayout(primary)
        self.secondary = QVBoxLayout()
        self.secondary.setSpacing(2)
        layout.addLayout(self.secondary)
        self.secondary_content = []
        self.secondary_controls = []
        self.apply_appearance(False)

    def apply_appearance(self, large: bool) -> None:
        palette = QApplication.palette()
        self.background_color = palette.color(QPalette.ColorRole.Window)
        self.large_text = large
        self.icon_size = 32 if large else 26
        foreground = palette.color(QPalette.ColorRole.WindowText)
        tint = lambda alpha: f"rgba({foreground.red()}, {foreground.green()}, {foreground.blue()}, {alpha})"
        foreground_name = foreground.name()
        self.icon_colors = (foreground_name, tint(24))
        self.button_style = (
            "QPushButton#controlStop { background: " + tint(20) +
            "; color: " + foreground_name + "; border: none; border-radius: " +
            str(17 if large else 14) + "px; padding: 0; font-size: " + str(13 if large else 11) + "px; }"
            "QPushButton#controlStop:hover { background: " + tint(40) + "; }"
            "QPushButton#controlStop:pressed { background: " + tint(62) + "; }"
        )
        self.button.setStyleSheet(self.button_style)
        subdued = QColor(foreground)
        subdued.setAlpha(186)
        for label, text_color in ((self.title_label, foreground), (self.subtitle_label, subdued)):
            colors = label.palette()
            colors.setColor(label.foregroundRole(), text_color)
            label.setPalette(colors)
        self.avatar.set_icon(self._icon_data, self.icon_size, self.icon_colors)
        title_font = QFont(self.font())
        title_font.setPixelSize(16 if large else 13)
        title_font.setWeight(QFont.Weight.DemiBold)
        self.title_label.setFont(title_font)
        subtitle_font = QFont(self.font())
        subtitle_font.setPixelSize(13 if large else 11)
        self.subtitle_label.setFont(subtitle_font)
        self._resize_button()
        self.resize_secondary()
        self.update_height()
        self.update()

    def _resize_button(self):
        height = 34 if self.large_text else 28
        width = height + 18 if self.button.text() == "停止" else height
        self.button.setFixedSize(width, height)

    def update_height(self):
        primary = not self.title_label.isHidden()
        rows = len(self.secondary_controls)
        row_height = 36 if self.large_text else 28
        self.setFixedHeight((58 if self.large_text else 46) + row_height * max(0, rows - (not primary)))

    def set_secondary_activities(self, rows, stop):
        if self.secondary_content == rows:
            return
        self.secondary_content = rows
        for widget, _, _ in self.secondary_controls:
            self.secondary.removeWidget(widget)
            widget.hide()
            widget.deleteLater()
        self.secondary_controls = []
        for activity in rows:
            widget = QWidget(self)
            layout = QHBoxLayout(widget)
            layout.setContentsMargins(0, 0, 0, 0)
            label = ElidedLabel(widget)
            label.setObjectName("controlTitle")
            label.setTextFormat(Qt.TextFormat.PlainText)
            label.setSizePolicy(QSizePolicy.Policy.Ignored, QSizePolicy.Policy.Preferred)
            mode = activity.get("mode")
            name = activity.get("label") or ("Rabi" if mode == "observation" else "未知 Agent")
            icon = AgentIcon()
            icon.setVisible(mode != "observation")
            layout.addWidget(icon)
            widget.agent_icon = icon
            widget.agent_icon_data = activity.get("agentIcon")
            phase = activity.get("phase")
            if mode == "observation":
                text = f"{name} 截图未完成" if phase == "failed" else f"{name} 正在看你的屏幕"
            elif mode == "agent":
                text = f"{name} 正在操控电脑"
            elif mode == "gamepad":
                text = f"{name} 正在操作手柄"
            else:
                target = activity.get("windowTitle") or "后台窗口"
                text = f"{name} {'已发送输入' if phase == 'completed' else '正在操作'} · {target}"
            label.setText(text)
            label.setToolTip(text)
            button = QPushButton("退出" if mode == "agent" else "停止", widget)
            button.setObjectName("controlStop")
            button.setFocusPolicy(Qt.FocusPolicy.NoFocus)
            button.setAccessibleName(f"停止 {name} 的操作")
            button.setToolTip(button.accessibleName())
            action = activity.get("stopAction")
            button.setVisible(bool(action))
            if action:
                button.clicked.connect(lambda _checked=False, action=action: stop(action))
            layout.addWidget(label, 1)
            layout.addWidget(button)
            self.secondary.addWidget(widget)
            self.secondary_controls.append((widget, label, button))
        self.resize_secondary()
        self.update_height()

    def resize_secondary(self):
        size = 36 if self.large_text else 28
        for widget, label, button in self.secondary_controls:
            label.setFont(self.title_label.font())
            label.setPalette(self.title_label.palette())
            widget.agent_icon.set_icon(widget.agent_icon_data, self.icon_size, self.icon_colors)
            widget.setFixedHeight(size)
            button.setStyleSheet(self.button_style)
            button.setFixedSize(size + 18, size)

    def preferred_width(self) -> int:
        labels = (self.title_label, self.subtitle_label, *(label for _, label, _ in self.secondary_controls))
        text_width = max(label.fontMetrics().horizontalAdvance(label.text()) for label in labels)
        return min(460 if self.large_text else 400, max(320 if self.large_text else 280, text_width + 136))

    def paintEvent(self, _event):
        painter = QPainter(self)
        painter.setRenderHint(QPainter.RenderHint.Antialiasing)
        body = QRectF(self.rect()).adjusted(2, 2, -2, -3)
        radius = min(body.height() / 2, 24)
        painter.setPen(Qt.PenStyle.NoPen)
        painter.setBrush(QColor(0, 0, 0, 24))
        painter.drawRoundedRect(body.translated(0, 2), radius, radius)
        border = QApplication.palette().color(QPalette.ColorRole.WindowText)
        border.setAlpha(24)
        painter.setPen(QPen(border, 1))
        painter.setBrush(self.background_color)
        painter.drawRoundedRect(body, radius, radius)

    def set_content(self, title: str, subtitle: str, action: str, *, agent_icon=None, show_agent=False) -> None:
        if self.title_label.text() != title:
            self.title_label.setText(title)
        if self.subtitle_label.text() != subtitle:
            self.subtitle_label.setText(subtitle)
        self.title_label.setVisible(bool(title))
        self._icon_data = agent_icon
        self.avatar.set_icon(agent_icon, self.icon_size, self.icon_colors)
        self.avatar.setVisible(show_agent and bool(title))
        self.subtitle_label.setVisible(bool(subtitle))
        self.button.setVisible(bool(action))
        self.button.setText("×" if action == "关闭提示" else "停止")
        self._resize_button()
        self.button.setAccessibleName(action)
        self.button.setToolTip(f"{action}\n{title}\n{subtitle}")
        self.setAccessibleName(title)
        self.update_height()

    def nativeEvent(self, event_type, message):
        if os.name == "nt":
            from ctypes import wintypes
            native = wintypes.MSG.from_address(int(message))
            if native.message == 0x84:
                point = wintypes.POINT(ctypes.c_short(native.lParam & 0xffff).value,
                                       ctypes.c_short((native.lParam >> 16) & 0xffff).value)
                client = wintypes.RECT()
                user32 = ctypes.windll.user32
                user32.GetClientRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
                user32.GetClientRect.restype = wintypes.BOOL
                user32.ScreenToClient.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.POINT)]
                user32.ScreenToClient.restype = wintypes.BOOL
                handle = int(self.winId())
                if user32.GetClientRect(handle, ctypes.byref(client)) and user32.ScreenToClient(handle, ctypes.byref(point)):
                    width, height = client.right - client.left, client.bottom - client.top
                    if width > 0 and height > 0:
                        local = QPoint(round(point.x * self.width() / width),
                                       round(point.y * self.height() / height))
                        buttons = (self.button, *(button for _, _, button in self.secondary_controls))
                        if not any(button.isVisible() and QRect(button.mapTo(self, QPoint()), button.size()).contains(local)
                                   for button in buttons):
                            return True, -1
        return super().nativeEvent(event_type, message)

    def ensure_native_visible(self):
        if os.name == "nt" and QApplication.platformName() == "windows":
            user32 = ctypes.windll.user32
            user32.ShowWindow(ctypes.c_void_p(int(self.winId())), 4)
            self.native_visible = bool(user32.IsWindowVisible(ctypes.c_void_p(int(self.winId()))))
            user32.SetWindowDisplayAffinity(ctypes.c_void_p(int(self.winId())), 0x11)
        else:
            self.native_visible = None

    def showEvent(self, event):
        super().showEvent(event)
        QTimer.singleShot(0, self.ensure_native_visible)

class Bridge(QObject):
    incoming = Signal(dict)
    eof = Signal()


class Presentation:
    def __init__(self, app):
        self.app = app
        self.resolved_theme = apply_rabi_application_theme(app, "system")
        self.state = {}
        self.canvas_cache = {}
        self.annotation_versions = set()
        self.surfaces = [DrawingSurface(screen) for screen in app.screens()]
        self.bar = ControlBar(self.stop)
        self.bridge = Bridge()
        self.bridge.incoming.connect(self.update)
        self.bridge.eof.connect(app.quit)
        for surface in self.surfaces:
            surface.show()
            surface.ensure_native_visible()
        self._appearance_key = None
        self._notice_key = None
        self._notice_expired = False
        self._notice_timer = QTimer(self.bar)
        self._notice_timer.setSingleShot(True)
        self._notice_timer.timeout.connect(self.hide_completed_notice)
        self.app.screenAdded.connect(self.sync_screens)
        self.app.screenRemoved.connect(self.sync_screens)
        for screen in self.app.screens():
            screen.availableGeometryChanged.connect(self.reposition)
            screen.geometryChanged.connect(self.sync_screens)

    def sync_screens(self, *_args):
        current = {screen.name(): screen for screen in self.app.screens()}
        existing = {surface.screen_name: surface for surface in self.surfaces}
        for name, surface in existing.items():
            if name not in current:
                surface.close()
        self.surfaces = []
        for name, screen in current.items():
            surface = existing.get(name)
            if surface is None:
                surface = DrawingSurface(screen)
                surface.show()
                surface.ensure_native_visible()
                screen.availableGeometryChanged.connect(self.reposition)
                screen.geometryChanged.connect(self.sync_screens)
            surface.setGeometry(screen.geometry())
            surface.physical = physical_bounds(screen)
            surface.state = self.state
            surface.canvas_renderers = {key: renderer for key, (_, renderer) in self.canvas_cache.items()}
            self.surfaces.append(surface)
        self.reposition()

    def active_screen(self):
        screens = {screen.name(): screen for screen in self.app.screens()}
        source_display = self.state.get("sourceDisplay") or {}
        display_id = source_display.get("displayId") or self.state.get("displayId")
        if display_id in screens:
            return screens[display_id]
        bounds = source_display.get("nativeBounds") or self.state.get("observedRegion") or {}
        point = self.state.get("pointer") or {}
        if bounds.get("width", 0) > 0 and bounds.get("height", 0) > 0:
            point = {"x": bounds.get("x", 0) + bounds["width"] / 2,
                     "y": bounds.get("y", 0) + bounds["height"] / 2}
        if "x" in point and "y" in point:
            for surface in self.surfaces:
                left, top, width, height = surface.physical
                if left <= point["x"] < left + width and top <= point["y"] < top + height:
                    return screens.get(surface.screen_name, self.app.primaryScreen())
        return self.app.primaryScreen()

    def reposition(self, *_args):
        screen = self.active_screen()
        if screen is None:
            return
        area = screen.availableGeometry()
        self.bar.setMaximumWidth(max(1, area.width() - 32))
        preferred_width = min(self.bar.preferred_width(), max(1, area.width() - 32))
        self.bar.resize(preferred_width, self.bar.height())
        placement = (self.state.get("presentationSettings") or {}).get("barPlacement", "top-center")
        self.bar.move(centered_bar_position(area, self.bar.width(), self.bar.height(), placement))

    def stop(self):
        action = self.state.get("stopAction")
        if isinstance(action, dict):
            self.stop_operation(action)
        elif self.state.get("controlSessionId"):
            print(json.dumps({"event": "exit-control", "controlSessionId": self.state["controlSessionId"]}), flush=True)
        else:
            self.bar.hide()

    def stop_operation(self, action):
        if action.get("action") in ("input.cancel", "input.detached.cancel", "control.end", "annotation.track.stop"):
            print(json.dumps({"event": "stop-operation", **action}), flush=True)

    def hide_completed_notice(self):
        if self._notice_key is not None:
            self._notice_expired = True
            if self.bar.secondary_controls:
                self.bar.set_content("", "", "")
                self.reposition()
            else:
                self.bar.hide()

    def update(self, state):
        snapshot = state.get("presentationTheme")
        if snapshot:
            try:
                custom = snapshot.get("customTheme") or next((item for item in snapshot.get("customThemes", []) if item.get("id") == snapshot.get("theme")), None)
                register_custom_theme(custom)
                self.resolved_theme = apply_rabi_application_theme(self.app, snapshot.get("theme", "system"))
            except Exception as error:
                self.resolved_theme = apply_rabi_application_theme(self.app, "system")
                print(json.dumps({"event": "theme-diagnostic", "message": str(error), "resolved": self.resolved_theme}), flush=True)
        self.state = state
        canvas_cache = {}
        annotation_versions = set()
        for layer in state.get("layers", []):
            layer_id = layer.get("layerId")
            annotation_versions.add((layer_id, layer.get("version")))
            canvas = layer.get("canvas")
            if not canvas:
                continue
            image = canvas.get("image", {})
            data = image.get("data")
            if not data or image.get("mimeType") != "image/svg+xml":
                continue
            current = self.canvas_cache.get(layer_id)
            if current and current[0] == data:
                canvas_cache[layer_id] = current
                continue
            try:
                renderer = QSvgRenderer(QByteArray(base64.b64decode(data, validate=True)))
            except (ValueError, binascii.Error):
                continue
            if renderer.isValid():
                renderer.setAspectRatioMode(Qt.AspectRatioMode.KeepAspectRatio)
                canvas_cache[layer_id] = (data, renderer)
        self.canvas_cache = canvas_cache
        new_annotation = bool(annotation_versions - self.annotation_versions)
        self.annotation_versions = annotation_versions
        canvases = {key: renderer for key, (_, renderer) in canvas_cache.items()}
        for surface in self.surfaces:
            surface.state = state
            surface.canvas_renderers = canvases
            if new_annotation:
                surface.raise_for_annotation()
            surface.repaint()
        phase = state.get("phase") or ("ready" if state.get("controlSessionId") else "")
        observing = not state.get("controlSessionId") and (
            phase in ("capturing", "prepared", "provided") or phase == "failed" and state.get("observerLabel")
        )
        timed = phase in ("returned", "stopped") or (observing and phase != "capturing")
        notice_key = (state.get("requestId"), phase) if timed else None
        settings = state.get("presentationSettings") or {}
        appearance_key = (self.resolved_theme, self.app.palette().cacheKey(), settings.get("textSize", "standard"))
        if appearance_key != self._appearance_key:
            self.bar.apply_appearance(settings.get("textSize") == "large")
            self._appearance_key = appearance_key
        self.bar.set_secondary_activities(state.get("activities") or [], self.stop_operation)
        if notice_key != self._notice_key:
            self._notice_timer.stop()
            self._notice_key = notice_key
            self._notice_expired = False
            if timed:
                self._notice_timer.start(round(settings.get("noticeDurationMs", 2500)))
        if state.get("nativeControlBar"):
            self.bar.hide()
        elif phase and not self._notice_expired:
            source = state.get("source", {})
            label = source.get("label") or source.get("id") or "已连接来源"
            remaining = state.get("remainingMs")
            suffix = f" · 剩余 {math.ceil(remaining / 1000)} 秒" if remaining is not None and remaining <= state.get("countdownSeconds", 10) * 1000 else ""
            shortcut = state.get("exitShortcut", "Ctrl+Alt+Esc")
            display_id = (state.get("sourceDisplay") or {}).get("name") or (state.get("sourceDisplay") or {}).get("displayId")
            titles = {
                "capturing": "正在获取清晰画面", "prepared": "画面已准备",
                "provided": "画面已提供给 Agent", "operating": "正在控制鼠标和键盘",
                "returning": "正在归还鼠标和前台", "returned": "已归还你的鼠标和前台",
                "tracking": "正在跟踪目标", "stopped": "本次操作已停止",
                "failed": "本次操作需要处理", "ready": "鼠标和键盘控制已就绪"
            }
            title = titles.get(phase, "电脑操作状态")
            if phase == "returned":
                returned = state.get("returnState") or {}
                cursor = returned.get("cursor")
                foreground = returned.get("foreground")
                if returned.get("state") == "yielded" or "yielded" in (cursor, foreground):
                    title = "已让出操作，保留你当前的位置"
                elif cursor == "restored" and foreground == "restored":
                    title = "已归还你的鼠标和前台"
                elif returned.get("state") in ("partial", "failed", "unavailable"):
                    title = "本批次结束，归还需要检查"
                elif cursor == "disabled" or foreground == "disabled":
                    title = "本批次结束，按设置保留当前位置"
                else:
                    title = "本批次结束，归还状态待确认"

            if display_id:
                title += f" · {display_id}"
            detail = f"{label} · {shortcut} 退出{suffix}"
            if phase == "prepared":
                detail = f"{label} · 可展开查看画面与来源"
            elif phase == "returned":
                detail = f"{label} · 本批次操作结束"
            action_label = "停止本次操作" if state.get("stopAction") else "退出控制" if state.get("controlSessionId") else "关闭提示"
            if observing:
                observer = state.get("observerLabel") or "Rabi"
                title = f"{observer} 截图未完成" if phase == "failed" else f"{observer} 正在看你的屏幕"
                detail = display_id or ""
                action_label = ""
            show_agent = bool(state.get("controlSessionId")) or (
                phase in ("returning", "returned", "stopped") and bool(source.get("label"))
            )
            if show_agent:
                detail = f"{title} · {shortcut}{suffix}" if action_label != "关闭提示" else title
                title = source.get("label") or "未知 Agent"
            self.bar.set_content(title, detail, action_label, agent_icon=source.get("agentIcon"), show_agent=show_agent)
            self.reposition()
            self.bar.show()
            self.bar.ensure_native_visible()
        elif self.bar.secondary_controls:
            self.bar.set_content("", "", "")
            self.reposition()
            self.bar.show()
            self.bar.ensure_native_visible()
        else:
            self.bar.hide()

        print(json.dumps({"event": "shown", "revision": state.get("revision", 0), "theme": self.resolved_theme,
                          "nativeVisible": all(getattr(s, "native_visible", None) is True for s in self.surfaces),
                          "canvasLayerIds": list(canvases),
                          "captureExcluded": all(s.capture_excluded is True for s in self.surfaces)}), flush=True)

    def read(self):
        try:
            for line in sys.stdin.buffer:
                self.bridge.incoming.emit(json.loads(line))
        finally:
            self.bridge.eof.emit()


def main():
    app = QApplication(sys.argv)
    app.setQuitOnLastWindowClosed(False)
    presentation = Presentation(app)
    print(json.dumps({"event": "ready", "annotationAppearanceVersion": 1, "annotationCanvasVersion": 1,
                      "nativeVisible": all(getattr(s, "native_visible", None) is True for s in presentation.surfaces)
                      if QApplication.platformName() == "windows" else None}), flush=True)
    threading.Thread(target=presentation.read, daemon=True).start()
    return app.exec()


if __name__ == "__main__":
    raise SystemExit(main())
