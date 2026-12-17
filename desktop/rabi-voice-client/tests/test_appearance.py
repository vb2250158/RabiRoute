from __future__ import annotations

import json
import sys
from unittest.mock import patch

from PySide6.QtCore import QCoreApplication
from PySide6.QtTest import QTest
from PySide6.QtWidgets import QApplication

from rabi_voice_client.appearance import desktop_theme_file, read_appearance
from rabi_voice_client.gui import VoiceClientWindow
from desktop_theme_file import shared_theme_reader


def test_theme_writer_can_move_an_open_file_and_replace_during_parse(tmp_path):
    path = tmp_path / "settings.json"
    path.write_text('{"theme":"dark"}', encoding="utf-8")
    with open(path, "rb", opener=shared_theme_reader) as reader:
        path.rename(tmp_path / "previous.json")
        assert json.load(reader) == {"theme": "dark"}
    path.write_text('{"theme":"light"}', encoding="utf-8")
    loads = json.loads

    def save_while_parsing(content):
        (tmp_path / "previous.json").replace(path)
        return loads(content)

    with patch("desktop_theme_file.json.loads", save_while_parsing):
        assert read_appearance(path) == ("light", None)
    assert read_appearance(path) == ("dark", None)


def test_theme_source_and_projection(tmp_path, monkeypatch):
    monkeypatch.setenv("RABIROUTE_HOST_EXE", str(tmp_path / "RabiRouteHost.exe"))
    file = tmp_path / "data" / "desktop" / "settings.json"
    assert desktop_theme_file() == (file if sys.platform == "win32" else None)
    assert read_appearance(file) == ("system", None)
    file.parent.mkdir(parents=True)
    file.write_text("{", encoding="utf-8")
    assert read_appearance(file) == ("system", None)
    file.write_text(json.dumps({"theme": "custom:sample", "private": "ignored", "customThemes": [
        {"id": "custom:sample", "name": "ignored", "baseTheme": "dark", "colors": {"asset": "ignored"}, "styles": {}}
    ]}), encoding="utf-8")
    name, theme = read_appearance(file)
    assert name == "custom:sample" and theme["colors"]["canvas"] == "#121a22"
    assert "name" not in theme and "asset" not in theme["colors"]


def test_open_window_follows_atomic_settings_without_resetting_draft(tmp_path, monkeypatch):
    app = QApplication.instance() or QApplication(["voice-test", "-platform", "offscreen"])
    monkeypatch.setenv("RABIROUTE_HOST_EXE", str(tmp_path / "RabiRouteHost.exe"))
    file = tmp_path / "data" / "desktop" / "settings.json"
    file.parent.mkdir(parents=True)
    file.write_text('{"theme":"light"}', encoding="utf-8")
    with patch("rabi_voice_client.gui.desktop_theme_file", return_value=file), patch("rabi_voice_client.gui.sd.query_devices", return_value=[]):
        window = VoiceClientWindow(tmp_path / "missing.json")
    window.show()
    QCoreApplication.processEvents()
    window.name_input.setText("Keep this edit")

    def expect(theme):
        for _ in range(120):
            if window.appearance.current[0] == theme:
                return
            QTest.qWait(20)
        raise AssertionError(f"Theme {theme} not applied")

    try:
        expect("light")
        assert app.palette().window().color().name() == "#f6f8fb"
        temp = file.with_suffix(".pending")
        temp.write_text('{"theme":"dark"}', encoding="utf-8")
        temp.replace(file)
        expect("dark")
        assert app.palette().window().color().name() == "#121a22"
        file.unlink()
        expect("system")
        file.write_text(json.dumps({"theme": "custom:sample", "customThemes": [
            {"id": "custom:sample", "colors": {"canvas": "#fff0ee", "accent": "#bc4511"}, "styles": {"cornerRadius": 5}}
        ]}), encoding="utf-8")
        expect("custom:sample")
        assert app.palette().window().color().name() == "#fff0ee"
        assert app.palette().highlight().color().name() == "#bc4511"
        assert "border-radius: 5px;" in window.styleSheet()
        assert "QScrollBar::handle:vertical" in app.styleSheet()
        assert window.name_input.text() == "Keep this edit"
        assert window.worker is None
    finally:
        window.close()
        window.deleteLater()
