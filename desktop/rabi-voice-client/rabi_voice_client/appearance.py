"""Apply the desktop palette without connecting to the host or starting the tray."""
from __future__ import annotations

import os
import sys
from pathlib import Path

from PySide6.QtCore import QFileSystemWatcher, QObject, QTimer
from PySide6.QtWidgets import QApplication

if not getattr(sys, "frozen", False):
    sys.path.append(str(Path(__file__).resolve().parents[2] / "tray-task-window"))

from desktop_theme_file import read_desktop_theme
from rabiroute_tray.theme import apply_rabi_application_theme, rabi_menu_stylesheet, theme_stylesheet
from rabiroute_tray.theme_colors import lightness, mix, on_accent, readable
from rabiroute_tray.themes import register_custom_theme, theme_definition


def desktop_theme_file() -> Path | None:
    if sys.platform != "win32":
        return None
    exe = (os.getenv("RABIROUTE_HOST_EXE") or os.getenv("RABIROUTE_HOST_EXECUTABLE") or "").strip()
    local = os.getenv("LOCALAPPDATA")
    if not exe and not local:
        return None
    root = Path(exe).parent if exe else Path(local) / "Programs" / "RabiRoute"
    return root / "data" / "desktop" / "settings.json" if root.is_absolute() else None


def read_appearance(path: Path | None) -> tuple[str, dict | None]:
    name, item = read_desktop_theme(path) or ("system", None)
    if item is None:
        return name, None
    base = theme_definition("dark" if item.get("baseTheme") == "dark" else "light")["colors"]
    colors = {key: item["colors"].get(key, default) for key, default in base.items()}
    return name, {"id": name, "colors": colors, "styles": item.get("styles")}


class VoiceAppearance(QObject):
    def __init__(self, window, stylesheet: str, path: Path | None):
        super().__init__(window)
        self.window = window
        self.stylesheet = stylesheet
        self.path = path
        self.watcher = QFileSystemWatcher(self)
        self.refresh = QTimer(self, singleShot=True, interval=60)
        self.refresh.timeout.connect(self.reload)
        self.watcher.directoryChanged.connect(lambda _: self.refresh.start())
        self.watcher.fileChanged.connect(lambda _: self.refresh.start())
        self.current = None
        QApplication.instance().styleHints().colorSchemeChanged.connect(self.apply)
        self.reload()

    def reload(self):
        if self.path:
            # The file watcher is detached by atomic replacement. Its parent stays subscribed.
            watched = set(self.watcher.files() + self.watcher.directories())
            for entry in (self.path.parents[2], self.path.parents[1], self.path.parent, self.path):
                if str(entry) not in watched:
                    self.watcher.addPath(str(entry))
        selected = read_appearance(self.path)
        if selected != self.current:
            self.current = selected
            self.apply()

    def apply(self):
        app = QApplication.instance()
        theme, custom = self.current
        resolved = apply_rabi_application_theme(app, register_custom_theme(custom) or theme)
        palette = app.palette()
        surface, text = palette.button().color(), palette.buttonText().color()
        accent = palette.link().color()
        hero = mix(surface, accent, .10) if lightness(surface) < .179 else mix(surface, text, .88)
        ink = on_accent(hero)
        colors = {
            "hero": hero, "heroInk": ink, "heroDetail": readable(mix(hero, ink, .78), hero),
            "heroAccent": readable(palette.highlight().color(), hero),
            "action": accent, "actionInk": on_accent(accent),
            "actionHover": readable(mix(accent, on_accent(accent), .08), on_accent(accent)),
            "actionPressed": readable(mix(accent, on_accent(accent), .15), on_accent(accent)),
            "secondary": surface, "secondaryInk": text,
            "secondaryHover": mix(surface, accent, .08), "secondaryPressed": mix(surface, accent, .15),
        }
        sheet = theme_stylesheet(self.stylesheet, resolved)
        for token, value in colors.items():
            sheet = sheet.replace("@" + token + "@", value.name())
        self.window.setStyleSheet(sheet + rabi_menu_stylesheet(resolved))
