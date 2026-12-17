from __future__ import annotations

import re
from typing import Any

from PySide6.QtGui import QColor, QPalette

from ..theme_colors import mix, on_accent, readable

from .dark.palette import THEME as DARK_THEME
from .light.palette import THEME as LIGHT_THEME

# Reuse the generated WebGUI light-to-dark mapping, including the status inks
# which have no equivalent in QPalette.
_LIGHT_COLORS = {
    "pageCanvas": "#eef6f8", "canvas": "#f6f8fb", "surface": "#ffffff", "subtle": "#f5f8fa",
    "input": "#fbfdff", "border": "#dbe5ea", "borderStrong": "#cad8e0", "text": "#112033",
    "heading": "#0c2a4a", "muted": "#52677a", "accent": "#19bfc1", "accentStrong": "#0b6f72",
    "success": "#166534", "warning": "#92400e", "error": "#b42318", "info": "#0e7490",
}
THEMES: dict[str, dict[str, Any]] = {
    "light": {**LIGHT_THEME, "colors": _LIGHT_COLORS},
    "dark": {**DARK_THEME, "colors": {
        key: DARK_THEME["color_replacements"][color] for key, color in _LIGHT_COLORS.items()
    }},
}
_CUSTOM_THEME_IDS: set[str] = set()
_HEX_COLOR = re.compile(r"#[0-9a-f]{6}", re.IGNORECASE)
_CUSTOM_THEME_ID = re.compile(r"custom:[a-z0-9][a-z0-9-]{5,63}")


def theme_definition(name: str) -> dict[str, Any]:
    return THEMES.get(name, THEMES["light"])


def has_theme(name: object) -> bool:
    return isinstance(name, str) and name in THEMES


def register_custom_theme(value: object) -> str | None:
    for registered_id in _CUSTOM_THEME_IDS:
        THEMES.pop(registered_id, None)
    _CUSTOM_THEME_IDS.clear()
    if not isinstance(value, dict):
        return None
    theme_id = str(value.get("id") or "")
    colors = value.get("colors")
    styles = value.get("styles")
    if not _CUSTOM_THEME_ID.fullmatch(theme_id) or not isinstance(colors, dict):
        return None
    styles = styles if isinstance(styles, dict) else {}

    def color(name: str, fallback: str) -> str:
        candidate = str(colors.get(name) or "").strip().lower()
        return candidate if _HEX_COLOR.fullmatch(candidate) else fallback

    def size(name: str, low: int, high: int, default: int) -> int:
        try:
            return max(low, min(high, int(styles.get(name, default))))
        except (TypeError, ValueError, OverflowError):
            return default

    radius = size("cornerRadius", 0, 24, 8)
    opacity = size("glassOpacity", 70, 100, 100)
    shadow = styles.get("shadow")
    palette = {key: color(key, default) for key, default in _LIGHT_COLORS.items()}
    # Composite only the panel surface. Native text, controls and windows stay opaque.
    surface = mix(QColor(palette["canvas"]), QColor(palette["surface"]), opacity / 100)

    def tint(key: str, amount: float) -> str:
        return mix(surface, QColor(palette[key]), amount).name()

    def ink(key: str, background: str | None = None) -> str:
        return readable(QColor(palette[key]), QColor(background) if background else surface).name()

    # The stock dark palette classifies historical QSS colors. Derive every shade
    # from the selected theme instead of leaking dark tiles into custom light skins.
    dark_semantics = {
        "#10161d": palette["pageCanvas"], "#121a22": palette["canvas"],
        "#19242e": surface.name(), "#202c37": palette["subtle"], "#1d2934": palette["input"],
        "#31414f": palette["border"], "#526779": palette["borderStrong"],
        "#e9f2f7": ink("text"), "#f0f8fc": ink("heading"),
        "#c4d3dd": ink("muted"), "#b1c3cf": ink("muted"), "#9db1bf": ink("muted"),
        "#708392": tint("text", .55), "#43d4d7": palette["accent"], "#88edef": ink("accentStrong"),
        "#1b3a40": tint("accent", .13), "#3e6c73": tint("accent", .38),
        "#27323c": palette["subtle"], "#405260": palette["borderStrong"], "#2d5f74": ink("heading"),
    }
    for key, text, fill, border in (
        ("success", "#86efac", "#1e3b2a", "#3d7453"), ("warning", "#fbbf24", "#443617", "#80612a"),
        ("error", "#fda4af", "#46292f", "#834451"), ("info", "#7dd3fc", "#1b374b", "#3f7193"),
    ):
        background = tint(key, .13)
        dark_semantics.update({text: ink(key, background), fill: background, border: tint(key, .42)})
    replacements = {light: dark_semantics[dark] for light, dark in DARK_THEME["color_replacements"].items()}
    selection = tint("accent", .17)
    menu_stylesheet = f"""
QMenu {{ background: {surface.name()}; border: 1px solid {palette['border']}; border-radius: {radius}px;
 color: {ink('text')}; font-family: "Segoe UI", "Microsoft YaHei UI", sans-serif; font-size: 13px; padding: 6px; }}
QMenu::item {{ border-radius: {min(14, max(0, radius - 2))}px; padding: 8px 28px 8px 12px; }}
QMenu::item:selected {{ background: {selection}; color: {ink('heading', selection)}; }}
QMenu::item:disabled {{ color: {ink('muted')}; }}
QMenu::separator {{ background: {palette['border']}; height: 1px; margin: 5px 8px; }}
"""
    THEMES[theme_id] = {
        "menu_stylesheet": menu_stylesheet,
        "color_replacements": replacements,
        "radius": radius,
        "glass_opacity": opacity,
        "shadow": shadow if shadow in ("none", "soft", "strong") else "soft",
        "colors": palette,
        "application_palette": {
            QPalette.ColorRole.Window: palette["canvas"], QPalette.ColorRole.WindowText: ink("text", palette["canvas"]),
            QPalette.ColorRole.Base: palette["input"], QPalette.ColorRole.AlternateBase: palette["subtle"],
            QPalette.ColorRole.ToolTipBase: palette["surface"], QPalette.ColorRole.ToolTipText: ink("text", palette["surface"]),
            QPalette.ColorRole.Text: ink("text", palette["input"]), QPalette.ColorRole.Button: palette["surface"],
            QPalette.ColorRole.ButtonText: ink("text", palette["surface"]), QPalette.ColorRole.BrightText: palette["surface"],
            QPalette.ColorRole.Highlight: palette["accent"], QPalette.ColorRole.HighlightedText: on_accent(QColor(palette["accent"])).name(),
            QPalette.ColorRole.Link: ink("accentStrong"),
        },
    }
    _CUSTOM_THEME_IDS.add(theme_id)
    return theme_id
