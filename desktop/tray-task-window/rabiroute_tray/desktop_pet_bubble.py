from __future__ import annotations

import math
from functools import lru_cache
from pathlib import Path

from PySide6.QtCore import QEasingCurve, QEvent, QPoint, QPropertyAnimation, QRect, QRectF, QSize, Qt, Signal
from PySide6.QtGui import QColor, QFont, QImage, QPainter, QPainterPath, QPen, QPixmap, QTextOption
from PySide6.QtWidgets import QFrame, QLabel, QSizePolicy, QTextEdit, QVBoxLayout, QWidget


from .theme import rabi_scrollbar_stylesheet
from .theme_colors import mix, readable
from .widget_style import WidgetColors, allows_motion


DEFAULT_BUBBLE_STYLE = dict(skin="cat-paw", fontFamily="", fontSize=14, textColor="#504650",
                           backgroundColor="#fffaf3", borderColor="#a58b98", maxWidth=320,
                           opacity=1.0, displaySeconds=12, maxVisible=3)


def normalize_bubble_style(value: object) -> dict:
    row = value if isinstance(value, dict) else {}
    result = dict(DEFAULT_BUBBLE_STYLE)
    result["skin"] = "plain" if row.get("skin") == "plain" else "cat-paw"
    result["fontFamily"] = "".join(c for c in str(row.get("fontFamily") or "") if ord(c) >= 32 and ord(c) != 127)[:80]
    for key in ("textColor", "backgroundColor", "borderColor"):
        color = str(row.get(key) or "")
        if len(color) == 7 and color.startswith("#") and all(c in "0123456789abcdefABCDEF" for c in color[1:]):
            result[key] = color.lower()
    for key, low, high in (("fontSize", 12, 24), ("maxWidth", 220, 480), ("opacity", .5, 1), ("displaySeconds", 2, 30), ("maxVisible", 1, 6)):
        try:
            number = float(row.get(key, result[key]))
            if math.isfinite(number):
                result[key] = max(low, min(high, number))
        except (TypeError, ValueError):
            pass
    result["maxVisible"] = int(result["maxVisible"])
    return result


# Compact frame geometry: the plate hugs its text, and the cat-paw corner is
# scaled down to a corner decal instead of a reserved band under the copy.
TAIL_HEIGHT = 10
TEXT_SIDE_PADDING = 12
TEXT_TOP_PADDING = 8
TEXT_BOTTOM_PADDING = 8
PAW_BOTTOM_PADDING = 24
PAW_MIN_WIDTH = 88
PLAIN_MIN_WIDTH = 60
PLAIN_CORNER_RADIUS = 12
# Source-pixel insets of the nine-slice body and how many source pixels one
# logical pixel covers. Ten-to-one keeps the whole paw inside the corner tile
# while the plate stays compact at the default 14 px type size. Every inset is
# a multiple of that ratio so the corner tiles keep the texture's aspect ratio.
SOURCE_SLICE_INSETS = (140, 150, 350, 230)
SOURCE_PIXELS_PER_DIP = 10


def place_dialogue_bubble(anchor: QRect, size: QSize, area: QRect):
    """Center on visible artwork, clamp the frame, then aim its independent tip."""
    x = max(area.left(), min(anchor.center().x() - size.width() // 2, area.right() - size.width() + 1))
    y = anchor.top() - size.height() - 8
    above = y >= area.top()
    if not above:
        y = anchor.bottom() + 9
    y = max(area.top(), min(y, area.bottom() - size.height() + 1))
    return QPoint(x, y), anchor.center().x() - x, not above


def place_transcript_bubble(anchor: QRect, size: QSize, area: QRect, occupied: list[QRect]) -> QPoint | None:
    """Fit a separate input window beside the pet and the animated reply stack."""
    if size.width() > area.width() or size.height() > area.height():
        return None
    obstacles = [rect.adjusted(-8, -8, 8, 8) for rect in (anchor, *occupied)]
    columns = [anchor.right() + 9, anchor.left() - size.width() - 8, anchor.center().x() - size.width() // 2]
    rows = [anchor.top()]
    for rect in obstacles:
        columns.extend((rect.right() + 1, rect.left() - size.width()))
        rows.extend((rect.bottom() + 1, rect.top() - size.height()))
    rows.sort(key=lambda y: abs(y - anchor.top()))
    for x in columns:
        x = max(area.left(), min(x, area.right() - size.width() + 1))
        for y in rows:
            y = max(area.top(), min(y, area.bottom() - size.height() + 1))
            box = QRect(QPoint(x, y), size)
            if not any(box.intersects(rect) for rect in obstacles):
                return box.topLeft()
    return None


class DesktopPetTranscriptBubble(QWidget):
    """A local read-only microphone preview, outside the dialogue queue."""

    def __init__(self, flags: Qt.WindowType) -> None:
        super().__init__(None, flags | Qt.WindowType.WindowTransparentForInput)
        self.setAttribute(Qt.WidgetAttribute.WA_ShowWithoutActivating, True)
        self.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground, True)
        self.setWindowTitle("语音转写")
        self.setFixedWidth(248)
        frame = QFrame(self)
        frame.setObjectName("petTranscript")
        self._frame = frame
        self._refresh_colors()
        self.status = QLabel()
        self.status.setObjectName("petTranscriptStatus")
        self.text = QLabel()
        self.text.setTextFormat(Qt.TextFormat.PlainText)
        self.text.setWordWrap(True)
        self.text.setSizePolicy(QSizePolicy.Policy.Ignored, QSizePolicy.Policy.Preferred)
        inside = QVBoxLayout(frame)
        inside.setContentsMargins(12, 8, 12, 8)
        inside.setSpacing(3)
        inside.addWidget(self.status)
        inside.addWidget(self.text)
        layout = QVBoxLayout(self)
        layout.setContentsMargins(0, 0, 0, 0)
        layout.addWidget(frame)

    def _refresh_colors(self) -> None:
        colors = WidgetColors.current()
        self._frame.setStyleSheet(
            f"QFrame#petTranscript {{ background: {colors.surface.name()}; border: 1px solid {colors.accent.name()}; "
            f"border-radius: {min(18, colors.corner(12))}px; }}"
            f"QLabel {{ color: {colors.text.name()}; font-size: 14px; background: transparent; }}"
            f"QLabel#petTranscriptStatus {{ color: {colors.link.name()}; font-size: 12px; font-weight: 600; }}"
        )

    def event(self, event) -> bool:
        handled = super().event(event)
        if event.type() == QEvent.Type.ApplicationPaletteChange and hasattr(self, "_frame"):
            self._refresh_colors()
        return handled

    def set_preview(self, preview: tuple[str, bool] | None) -> None:
        if preview is None:
            self.hide()
            self.text.clear()
            self.status.clear()
            return
        text, final = preview
        text = " ".join(text.split())
        self.status.setText("你 · 转写完成" if final else "你 · 正在转写")
        self.text.setText("…" + text[-150:] if len(text) > 150 else text)
        self.text.setVisible(bool(text))
        self.adjustSize()


def nine_slice_rects(source_width: int, source_height: int, width: int, height: int):
    """Scale the corners uniformly and stretch the straight edges and center."""
    # These cuts land on straight edges and keep both paw prints in one tile.
    left_src, top_src, right_src, bottom_src = SOURCE_SLICE_INSETS
    left, right = (round(value / SOURCE_PIXELS_PER_DIP) for value in (left_src, right_src))
    top, bottom = (round(value / SOURCE_PIXELS_PER_DIP) for value in (top_src, bottom_src))
    sx = (0, left_src, source_width - right_src, source_width)
    sy = (0, top_src, source_height - bottom_src, source_height)
    dx = (0, left, width - right, width)
    dy = (0, top, height - bottom, height)
    for y in range(3):
        for x in range(3):
            yield (QRectF(dx[x], dy[y], dx[x + 1] - dx[x], dy[y + 1] - dy[y]),
                   QRectF(sx[x], sy[y], sx[x + 1] - sx[x], sy[y + 1] - sy[y]))


@lru_cache(maxsize=3)
def _paw_image(fill: str, border: str) -> QImage:
    """Reuse the nine-slice silhouette, shading and paw detail across all active bubbles."""
    source = QImage(str(Path(__file__).parent / "assets" / "bubble-cat-paw-body-v2.png"))
    if source.isNull():
        return source
    # Recolour the opaque body and its details separately; retain antialiased alpha.
    ramp = source.convertToFormat(QImage.Format_Grayscale8)
    ramp.reinterpretAsFormat(QImage.Format_Indexed8)
    base, line = QColor(fill), QColor(border)
    ramp.setColorTable([mix(base, line, min(1., max(0., (248 - tone) / 102))).rgb() for tone in range(256)])
    result = ramp.convertToFormat(QImage.Format_ARGB32_Premultiplied)
    result.setAlphaChannel(source.convertToFormat(QImage.Format_Alpha8))
    return result


class DesktopPetBubble(QWidget):
    """Plain dialogue text over a nine-slice skin; speech remains owned by its FIFO."""

    def __init__(self, flags: Qt.WindowType) -> None:
        super().__init__(None, flags)
        self.setAttribute(Qt.WidgetAttribute.WA_ShowWithoutActivating, True)
        self.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground, True)
        self.setWindowTitle("桌宠气泡")
        self._skin = QPixmap(str(Path(__file__).parent / "assets" / "bubble-cat-paw-body-v2.png"))
        self._skin_rect = QRectF(self._skin.rect())
        self._tail_x = 160
        self._tail_up = False
        self._attached = True
        if not self._skin.isNull():
            image = self._skin.toImage()
            # Read the continuous opaque body around its center. Transparent
            # padding belongs to the source texture, not the frame's geometry.
            cx, cy = image.width() // 2, image.height() // 2
            left = right = cx
            top = bottom = cy
            while left > 0 and image.pixelColor(left - 1, cy).alpha() >= 128: left -= 1
            while right < image.width() - 1 and image.pixelColor(right + 1, cy).alpha() >= 128: right += 1
            while top > 0 and image.pixelColor(cx, top - 1).alpha() >= 128: top -= 1
            while bottom < image.height() - 1 and image.pixelColor(cx, bottom + 1).alpha() >= 128: bottom += 1
            self._skin_rect = QRectF(max(0, left - 2), max(0, top - 2), right - left + 5, bottom - top + 5)
        self._style = {}
        self._motion = QPropertyAnimation(self, b"pos", self)
        self._motion.setDuration(260)
        self._motion.setEasingCurve(QEasingCurve.Type.OutCubic)
        self._motion_target = None
        self._fade = QPropertyAnimation(self, b"windowOpacity", self)
        self._fade.setDuration(180)
        self._fade.setEasingCurve(QEasingCurve.Type.OutCubic)
        self._fade.finished.connect(self._finish_exit)
        self._exiting = False
        self._delete_after_exit = False
        self._content_text = None
        self._text = QTextEdit()
        self._text.setReadOnly(True)
        self._text.setTextInteractionFlags(Qt.TextInteractionFlag.NoTextInteraction)
        self._text.setFocusPolicy(Qt.FocusPolicy.NoFocus)
        self._text.setFrameShape(QFrame.Shape.NoFrame)
        self._text.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        self._text.setWordWrapMode(QTextOption.WrapMode.WrapAtWordBoundaryOrAnywhere)
        self._text.document().setDocumentMargin(0)
        self._layout = QVBoxLayout(self)
        self._layout.addWidget(self._text)
        self.apply_style({})

    @property
    def display_ms(self) -> int:
        return int(self._style["displaySeconds"] * 1000)

    def apply_style(self, value: object) -> None:
        style = normalize_bubble_style(value)
        if style == self._style:
            return
        self._style = style
        font = QFont(self._style["fontFamily"]) if self._style["fontFamily"] else QFont()
        font.setPixelSize(int(self._style["fontSize"]))
        self._text.setFont(font)
        self._refresh_colors()
        self._fit_content()
        self.update()

    def event(self, event) -> bool:
        handled = super().event(event)
        if event.type() == QEvent.Type.ApplicationPaletteChange and getattr(self, "_style", None):
            self._refresh_colors()
            self.update()
        return handled

    def _refresh_colors(self) -> None:
        style = self._style
        colors = WidgetColors.current()
        if style["skin"] == "cat-paw":
            fill = mix(colors.surface, colors.accent, .055)
            if style["textColor"] == DEFAULT_BUBBLE_STYLE["textColor"]:
                text = readable(colors.text, fill)
            else:
                # Preserve explicitly picked ink, including a light ink on a light theme.
                text = QColor(style["textColor"])
                fill = readable(fill, text)
            self._skin_fill = fill
            self._skin_border = mix(fill, readable(colors.accent, fill), .82)
            self._skin = QPixmap.fromImage(_paw_image(fill.name(), self._skin_border.name()))
            self._radius = min(18, colors.corner(PLAIN_CORNER_RADIUS))
            opacity = min(float(style["opacity"]), colors.opacity / 100) if colors.radius is not None else float(style["opacity"])
        else:
            text = readable(QColor(style["textColor"]), QColor(style["backgroundColor"]))
            self._radius = PLAIN_CORNER_RADIUS
            opacity = float(style["opacity"])
        bar = self._text.verticalScrollBar()
        position = bar.value()
        self._text.setStyleSheet(
            f"QTextEdit {{background: transparent; color: {text.name()};}}"
            + rabi_scrollbar_stylesheet(foreground=text.name())
        )
        self._text.viewport().setAutoFillBackground(False)
        bar.setValue(position)
        self._opacity = opacity
        if not self._exiting:
            if self._fade.state() == QPropertyAnimation.Running:
                self._fade.setEndValue(opacity)
            else:
                self.setWindowOpacity(opacity)

    def placement_bounds(self) -> QRect:
        bounds = self.frameGeometry()
        if self._motion_target is not None:
            bounds = bounds.united(QRect(self._motion_target, self.size()))
        return bounds

    def transition_to(self, position: QPoint, *, animate_reflow: bool) -> None:
        animate = allows_motion()
        animate_reflow = animate and animate_reflow
        entering = not self.isVisible() or self._exiting
        if entering:
            self._exiting = False
            self._fade.stop()
            self.setWindowOpacity(0 if animate else self._opacity)
        if entering or not animate_reflow:
            self._motion.stop()
            self._motion_target = QPoint(position)
            if self.pos() != position:
                self.move(position)
        if entering:
            self.show()
            if animate:
                self._fade.setStartValue(0.0)
                self._fade.setEndValue(self._opacity)
                self._fade.start()
        if position == self._motion_target:
            return
        self._motion_target = QPoint(position)
        self._motion.stop()
        self._motion.setStartValue(self.pos())
        self._motion.setEndValue(position)
        self._motion.start()

    def dismiss(self, *, delete: bool = False) -> None:
        if self._exiting:
            return
        self._exiting, self._delete_after_exit = True, delete
        self._fade.stop()
        if not allows_motion():
            self._motion.stop()
            self._finish_exit()
            return
        self._fade.setStartValue(self.windowOpacity())
        self._fade.setEndValue(0.0)
        self._fade.start()

    def _finish_exit(self) -> None:
        if self._exiting:
            self.hide()
            if self._delete_after_exit:
                self.deleteLater()

    def set_attachment(self, attached: bool, *, upward: bool = False) -> None:
        upward = attached and upward
        if (attached, upward) != (self._attached, self._tail_up):
            self._attached = attached
            self._tail_up = upward
            self._update_margins()
            self.update()

    def set_tail_anchor(self, x: float) -> None:
        x = max(2, min(self.width() - 2, x))
        if x != self._tail_x:
            self._tail_x = x
            self.update()

    def _bottom_padding(self, attached: bool) -> int:
        return PAW_BOTTOM_PADDING if attached and self._style["skin"] == "cat-paw" else TEXT_BOTTOM_PADDING

    def height_with_attachment(self, attached: bool) -> int:
        return (self._text.height() + TEXT_TOP_PADDING + self._bottom_padding(attached)
                + (TAIL_HEIGHT if attached else 0))

    def _update_margins(self) -> None:
        tail = TAIL_HEIGHT if self._attached else 0
        above = tail if self._tail_up else 0
        self._layout.setContentsMargins(TEXT_SIDE_PADDING, TEXT_TOP_PADDING + above,
                                       TEXT_SIDE_PADDING, self._bottom_padding(self._attached) + tail - above)
        self.setFixedHeight(self.height_with_attachment(self._attached))

    def set_content(self, text: str) -> None:
        value = str(text or "")[:4000]
        if value == self._content_text:
            return
        self._content_text = value
        self._text.setPlainText(value)
        self._fit_content()
        self._text.verticalScrollBar().setValue(0)

    def _fit_content(self) -> None:
        # Use the same document for measurement and painting, including font fallback.
        document = self._text.document()
        document.setTextWidth(-1)
        minimum = PAW_MIN_WIDTH if self._style["skin"] == "cat-paw" else PLAIN_MIN_WIDTH
        natural = math.ceil(document.idealWidth())
        width = max(minimum, min(int(self._style["maxWidth"]), natural + 2 * TEXT_SIDE_PADDING + 2))
        self.setFixedWidth(width)
        text_width = width - 2 * TEXT_SIDE_PADDING
        document.setTextWidth(text_width)
        height = math.ceil(document.size().height()) + 2
        # Avoid letting a scrollbar from the previous message force an extra wrap.
        scroll = height > 180
        self._text.setVerticalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOn if scroll
                                               else Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        self._text.setFixedHeight(max(18, min(180, height)))
        self._update_margins()
        if scroll:
            document.setTextWidth(text_width - self._text.verticalScrollBar().sizeHint().width())

    def paintEvent(self, event) -> None:
        painter = QPainter(self)
        painter.setRenderHint(QPainter.RenderHint.Antialiasing)
        body_y = TAIL_HEIGHT if self._tail_up else 0
        body_height = self.height() - (TAIL_HEIGHT if self._attached else 0)
        base_x = max(30, min(self.width() - 30, self._tail_x))
        base_y = body_y + 2 if self._tail_up else body_y + body_height - 2
        tip_y = 1 if self._tail_up else self.height() - 1
        tail = QPainterPath()
        tail.moveTo(base_x - 10, base_y)
        tail.lineTo(self._tail_x, tip_y)
        tail.lineTo(base_x + 10, base_y)
        cat_paw = self._style["skin"] == "cat-paw"
        if self._attached and cat_paw and not self._skin.isNull():
            # At fractional display scales, antialiasing each tile's edges
            # separately leaves translucent seams. The texture has its own
            # smooth outline, so only the separately drawn pointer needs AA.
            painter.setRenderHint(QPainter.RenderHint.Antialiasing, False)
            painter.setRenderHint(QPainter.RenderHint.SmoothPixmapTransform)
            for destination, source in nine_slice_rects(round(self._skin_rect.width()), round(self._skin_rect.height()), self.width(), body_height):
                destination.translate(0, body_y)
                source.translate(self._skin_rect.topLeft())
                painter.drawPixmap(destination, self._skin, source)
            painter.setRenderHint(QPainter.RenderHint.Antialiasing)
            painter.fillPath(tail, self._skin_fill)
            painter.setPen(QPen(self._skin_border, 1.2))
            painter.drawPath(tail)
            return
        path = QPainterPath()
        path.addRoundedRect(QRectF(1, body_y + 1, self.width() - 2, body_height - 2),
                            self._radius, self._radius)
        if self._attached:
            tail.closeSubpath()
            path = path.united(tail)
        border = self._skin_border if cat_paw else QColor(self._style["borderColor"])
        fill = self._skin_fill if cat_paw else QColor(self._style["backgroundColor"])
        painter.setPen(QPen(border, 1.2))
        painter.setBrush(fill)
        painter.drawPath(path)


class DesktopPetWorkBubble(DesktopPetBubble):
    open_requested = Signal(str)

    def __init__(self, flags: Qt.WindowType) -> None:
        super().__init__(flags)
        self.open_key = ""
        self._pressed_key = ""

    def set_open_key(self, key: str, *, tooltip: str = "点击打开原会话") -> None:
        if key == self.open_key:
            return
        self.open_key = key
        self._pressed_key = ""
        self._text.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents, bool(key))
        self.setCursor(Qt.CursorShape.PointingHandCursor if key else Qt.CursorShape.ArrowCursor)
        self.setToolTip(tooltip if key else "")

    def mousePressEvent(self, event) -> None:
        if self.open_key and event.button() == Qt.MouseButton.LeftButton:
            self._pressed_key = self.open_key
            event.accept()
        else:
            super().mousePressEvent(event)

    def mouseReleaseEvent(self, event) -> None:
        key, self._pressed_key = self._pressed_key, ""
        if (key and key == self.open_key and event.button() == Qt.MouseButton.LeftButton
                and self.rect().contains(event.position().toPoint())):
            self.open_requested.emit(key)
        else:
            super().mouseReleaseEvent(event)
