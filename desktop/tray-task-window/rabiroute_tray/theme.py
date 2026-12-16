from __future__ import annotations

import re

from PySide6.QtCore import Qt
from PySide6.QtGui import QColor, QPalette
from PySide6.QtWidgets import QApplication, QMenu

from .theme_colors import mix, readable
from .themes import has_theme, theme_definition


_THEME_OPTIONS = {"system", "light", "dark"}
_APPLICATION_THEME_PROPERTY = "rabiApplicationTheme"


def normalize_theme(value: object) -> str:
    return value if isinstance(value, str) and (value in _THEME_OPTIONS or has_theme(value)) else "system"


def system_theme_is_dark(app: QApplication) -> bool:
    try:
        import winreg

        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize") as key:
            return int(winreg.QueryValueEx(key, "AppsUseLightTheme")[0]) == 0
    except (OSError, ImportError, ValueError, TypeError):
        try:
            return app.styleHints().colorScheme() == Qt.ColorScheme.Dark
        except (AttributeError, TypeError):
            return app.palette().color(QPalette.ColorRole.Window).lightness() < 128


def resolve_theme(theme: object, app: QApplication) -> str:
    normalized = normalize_theme(theme)
    if normalized != "system":
        return normalized
    return "dark" if system_theme_is_dark(app) else "light"


def theme_stylesheet(stylesheet: str, theme: object) -> str:
    definition = theme_definition(normalize_theme(theme))
    colors = definition.get("color_replacements", {})
    # Apply once: a custom color may itself be a key in the source palette.
    result = re.sub(r"#[0-9a-fA-F]{6}\b", lambda m: colors.get(m[0].lower(), m[0]), stylesheet)
    radius = definition.get("radius")
    if radius is not None:
        result = re.sub(r"border-radius: (6|8|10|12|14|16)px;", lambda m:
                        f"border-radius: {min(radius, int(m[1]) + 4)}px;", result)
    return result


def rabi_menu_stylesheet(theme: object = "light") -> str:
    return str(theme_definition(normalize_theme(theme))["menu_stylesheet"])


RABI_MENU_STYLESHEET = rabi_menu_stylesheet()


def apply_rabi_menu_theme(*menus: QMenu, theme: object = "light") -> None:
    stylesheet = rabi_menu_stylesheet(theme)
    for menu in menus:
        if menu.styleSheet() != stylesheet:
            menu.setStyleSheet(stylesheet)


def resolved_application_theme(app: QApplication) -> str:
    """The theme currently applied to the whole application, even before settings load."""
    stored = app.property(_APPLICATION_THEME_PROPERTY)
    return stored if isinstance(stored, str) and stored else "light"


def remember_application_theme(app: QApplication, theme: object) -> str:
    """Record a theme a plugin applied itself, so owned menus follow it too."""
    resolved = resolve_theme(theme, app)
    if app.property(_APPLICATION_THEME_PROPERTY) != resolved:
        app.setProperty(_APPLICATION_THEME_PROPERTY, resolved)
    return resolved


def apply_menu_theme_for_application(*menus: QMenu, app: QApplication | None = None) -> str:
    """Style owned menus from the application theme so a native menu never
    mixes the system color scheme with an already-themed application palette."""
    application = app or QApplication.instance()
    theme = resolved_application_theme(application) if application is not None else "light"
    apply_rabi_menu_theme(*menus, theme=theme)
    return theme


def rabi_scrollbar_stylesheet(theme: object = "light", *, foreground: str | None = None) -> str:
    """One native scrollbar style; a custom surface may retain its own text color."""
    color = QColor(foreground or theme_definition(normalize_theme(theme))["application_palette"][QPalette.ColorRole.Text])
    thumb = f"rgba({color.red()}, {color.green()}, {color.blue()}, 122)"
    hover = f"rgba({color.red()}, {color.green()}, {color.blue()}, 163)"
    return f"""
QScrollBar:vertical {{ background: transparent; border: none; width: 6px; margin: 0; }}
QScrollBar:horizontal {{ background: transparent; border: none; height: 6px; margin: 0; }}
QScrollBar::handle:vertical {{ background: {thumb}; border: none; min-height: 28px; border-radius: 3px; }}
QScrollBar::handle:horizontal {{ background: {thumb}; border: none; min-width: 28px; border-radius: 3px; }}
QScrollBar::handle:vertical:hover, QScrollBar::handle:horizontal:hover {{ background: {hover}; }}
QScrollBar::add-line:vertical, QScrollBar::sub-line:vertical,
QScrollBar::add-line:horizontal, QScrollBar::sub-line:horizontal {{ background: transparent; border: none; width: 0; height: 0; }}
QScrollBar::add-page:vertical, QScrollBar::sub-page:vertical,
QScrollBar::add-page:horizontal, QScrollBar::sub-page:horizontal {{ background: transparent; border: none; }}
"""


def apply_rabi_application_theme(app: QApplication, theme: object) -> str:
    resolved = resolve_theme(theme, app)
    palette = QPalette(app.palette())
    for role, color in theme_definition(resolved)["application_palette"].items():
        palette.setColor(role, QColor(color))
    role = QPalette.ColorRole
    surface, text = palette.button().color(), palette.text().color()
    muted = readable(mix(surface, text, .68), surface)
    palette.setColor(role.PlaceholderText, muted)
    palette.setColor(role.Mid, muted)
    palette.setColor(role.LinkVisited, palette.link().color())
    palette.setColor(role.Light, mix(surface, text, .07))
    palette.setColor(role.Midlight, mix(surface, text, .14))
    palette.setColor(role.Dark, mix(surface, text, .28))
    for name in (role.ButtonText, role.Text, role.WindowText):
        palette.setColor(QPalette.ColorGroup.Disabled, name, muted)
    palette.setColor(role.HighlightedText, readable(palette.highlightedText().color(), palette.highlight().color()))
    if app.palette() != palette:
        app.setPalette(palette)
    stylesheet = rabi_scrollbar_stylesheet(resolved)
    if app.styleSheet() != stylesheet:
        app.setStyleSheet(stylesheet)
    if app.property(_APPLICATION_THEME_PROPERTY) != resolved:
        app.setProperty(_APPLICATION_THEME_PROPERTY, resolved)
    return resolved
