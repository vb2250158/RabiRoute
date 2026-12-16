"""Contrast and color mixing shared by Qt windows, action bars and widgets."""
from __future__ import annotations

from PySide6.QtCore import Qt
from PySide6.QtGui import QColor


def mix(base, color, amount):
    return QColor.fromRgbF(*(a + (b-a)*amount for a, b in zip(base.getRgbF()[:3], color.getRgbF()[:3])))


def lightness(color):
    def linear(c):
        return c / 12.92 if c <= .04045 else ((c + .055) / 1.055) ** 2.4
    return sum(linear(c)*w for c,w in zip(color.getRgbF(), (.2126,.7152,.0722)))


def on_accent(accent):
    return QColor(Qt.black if lightness(accent) > .179 else Qt.white)


def contrast(a: QColor, b: QColor) -> float:
    high, low = sorted((lightness(a), lightness(b)), reverse=True)
    return (high + .05) / (low + .05)


def readable(ink: QColor, surface: QColor, ratio: float = 4.5) -> QColor:
    """Keep the selected hue, pulling just enough toward black or white to read it."""
    if contrast(ink, surface) >= ratio:
        return ink
    target = on_accent(surface)
    for step in range(1, 20):
        trial = mix(ink, target, step / 20)
        if contrast(trial, surface) >= ratio:
            return trial
    return target
