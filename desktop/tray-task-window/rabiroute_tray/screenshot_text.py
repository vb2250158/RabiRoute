"""Shared text layout for the screenshot editor, history and exported bitmap."""
from __future__ import annotations

from dataclasses import dataclass
import math
import re

from PySide6.QtCore import QPoint, QRect, Qt
from PySide6.QtGui import (
    QAbstractTextDocumentLayout, QColor, QFont, QPainter, QPen,
    QTextCursor, QTextDocument, QTextOption,
)
from PySide6.QtWidgets import QFrame, QTextEdit


@dataclass(frozen=True)
class TextEffects:
    bold: bool = True
    outline: bool = True
    shadow: bool = False

    @classmethod
    def read(cls, raw):
        if not isinstance(raw, dict):
            return cls()
        return cls(raw.get("bold") is not False, raw.get("outline") is not False, raw.get("shadow") is True)


@dataclass(frozen=True)
class TextDefaults:
    size: int = 20
    color: str = "#D92035"
    effects: TextEffects = TextEffects()

    @classmethod
    def read(cls, raw):
        if not isinstance(raw, dict):
            return cls()
        size, color = raw.get("fontSize"), raw.get("color")
        return cls(
            max(14, min(28, size)) if type(size) is int else cls.size,
            color.upper() if isinstance(color, str) and re.fullmatch("#[0-9a-fA-F]{6}", color) else cls.color,
            TextEffects.read(raw),
        )


def annotation_font(size, effects):
    font = QFont("Microsoft YaHei UI")
    font.setPixelSize(max(1, size))
    font.setBold(effects.bold)
    return font


def prepare_document(doc, font):
    doc.setDocumentMargin(0)
    doc.setDefaultFont(font)
    option = doc.defaultTextOption()
    option.setWrapMode(QTextOption.WrapMode.WrapAtWordBoundaryOrAnywhere)
    doc.setDefaultTextOption(option)


def ink_color(color):
    def linear(c):
        return c / 12.92 if c <= .04045 else ((c + .055) / 1.055) ** 2.4
    r, g, b, _ = color.getRgbF()
    luminance = .2126 * linear(r) + .7152 * linear(g) + .0722 * linear(b)
    return QColor("#000000" if (luminance + .05) ** 2 >= .0525 else "#ffffff")


def paint_effects(painter, doc, color, effects):
    if not (effects.shadow or effects.outline):
        return
    layout = doc.documentLayout()
    context = QAbstractTextDocumentLayout.PaintContext()
    selection = QAbstractTextDocumentLayout.Selection()
    selection.cursor = QTextCursor(doc)
    selection.cursor.select(QTextCursor.SelectionType.Document)
    if effects.shadow:
        painter.save()
        painter.translate(0, 1.5)
        selection.format.setForeground(QColor(8, 20, 28, 155))
        context.selections = [selection]
        layout.draw(painter, context)
        painter.restore()
    if effects.outline:
        edge = ink_color(color)
        pen = QPen(edge, min(4., max(2., doc.defaultFont().pixelSize() * .15)))
        pen.setJoinStyle(Qt.PenJoinStyle.RoundJoin)
        selection.format.setTextOutline(pen)
        selection.format.setForeground(edge)
        context.selections = [selection]
        layout.draw(painter, context)


def text_document(text, size, width, effects):
    doc = QTextDocument()
    prepare_document(doc, annotation_font(size, effects))
    doc.setPlainText(text)
    doc.setTextWidth(max(1, width))
    return doc


def draw_text(painter, bounds, text, size, color, effects):
    doc = text_document(text, size, bounds.width(), effects)
    painter.save()
    painter.translate(bounds.topLeft())
    # Keep the outline outside glyphs. The caller clips to the actual crop.
    paint_effects(painter, doc, color, effects)
    context = QAbstractTextDocumentLayout.PaintContext()
    context.palette.setColor(context.palette.ColorRole.Text, color)
    doc.documentLayout().draw(painter, context)
    painter.restore()


class AnnotationEditor(QTextEdit):
    """Leave room for IME preedit without moving the beginning of the line."""

    def __init__(self, parent):
        super().__init__(parent)
        self.setAcceptRichText(False)
        self.setFrameStyle(QFrame.Shape.NoFrame)
        self.setVerticalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        self.setHorizontalScrollBarPolicy(Qt.ScrollBarPolicy.ScrollBarAlwaysOff)
        self.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground, True)
        self.setLineWrapMode(QTextEdit.LineWrapMode.WidgetWidth)
        self.composing = False
        self.effects = TextEffects()
        self.ink = QColor(TextDefaults.color)
        self.fixed_width = False

    def apply_style(self, size, color, effects):
        self.effects = effects
        self.ink = QColor(color)
        self.setStyleSheet(
            f"background: transparent; color: {self.ink.name()}; border: none; padding: 0; "
            "selection-background-color: rgba(20, 184, 166, 0.28);"
        )
        font = annotation_font(size, effects)
        self.setFont(font)
        prepare_document(self.document(), font)
        self.viewport().update()

    def inputMethodEvent(self, event):
        self.composing = bool(event.preeditString())
        super().inputMethodEvent(event)
        self.parentWidget()._resize_text_editor_to_content()

    def paintEvent(self, event):
        painter = QPainter(self.viewport())
        try:
            painter.setRenderHint(QPainter.RenderHint.Antialiasing)
            painter.translate(-self.horizontalScrollBar().value(), -self.verticalScrollBar().value())
            paint_effects(painter, self.document(), self.ink, self.effects)
        finally:
            painter.end()
        super().paintEvent(event)

    def content_bounds(self):
        doc = self.document()
        width = self.width() if self.fixed_width else min(self.width(), max(8, math.ceil(doc.idealWidth()) + 3))
        height = max(1, math.ceil(doc.size().height()))
        return QRect(self.pos(), self.size()).adjusted(0, 0, width - self.width(), height - self.height())
