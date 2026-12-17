"""Isolated desktop theme fixtures. No Manager, device or input service is started."""
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

os.environ["QT_QPA_PLATFORM"] = "offscreen"
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from PySide6.QtCore import QTimer
from PySide6.QtTest import QTest
from PySide6.QtWidgets import QApplication, QMenu
from rabiroute_tray.theme import apply_rabi_application_theme
from session import MacPermissionError
from viewer import Viewer, create_session_widget, read_desktop_theme
from desktop_theme_file import shared_theme_reader


class ViewerThemeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = QApplication.instance() or QApplication([])

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.desktop = Path(temp.name) / "desktop"
        self.desktop.mkdir()
        self.path = self.desktop / "settings.json"
        apply_rabi_application_theme(self.app, "system")

    def open(self):
        config = dict(instanceId="demo", fps=60, exitShortcut=dict(code="Enter", ctrlKey=True,
                      altKey=True, shiftKey=False, metaKey=False))
        with patch("starlight.motion_enabled", return_value=False):
            view = create_session_widget("remote-control", Viewer, self.desktop, config)
        self.addCleanup(lambda: view.close() if view.isVisible() else None)
        view.open_widget()
        return view

    def until(self, condition):
        end = time.monotonic() + 4
        while not condition():
            self.assertLess(time.monotonic(), end, "Qt change did not arrive")
            QTest.qWait(15)

    def replace(self, name, accent="#ba57a0", radius=8):
        entry = dict(id=name, name="private", colors=dict(canvas="#151328", text="#f6f5fc", accent=accent),
                     styles=dict(cornerRadius=radius))
        pending = self.path.with_suffix(".pending")
        pending.write_text(json.dumps(dict(theme=name, customThemes=[entry], private="ignored")), encoding="utf-8")
        # Match the Manager's bounded retry on Windows when a destination is briefly open.
        for attempt in range(24):
            try:
                pending.replace(self.path)
                return
            except PermissionError:
                if sys.platform != "win32" or attempt == 23:
                    raise
                QTest.qWait(25)

    def test_open_file_can_move_and_parsing_does_not_block_replacement(self):
        self.replace("light")
        with open(self.path, "rb", opener=shared_theme_reader) as reader:
            self.path.rename(self.path.with_suffix(".old"))
            self.assertEqual(json.load(reader)["theme"], "light")
        self.replace("dark")
        loads = json.loads

        def replace_during_parse(content):
            self.path.with_suffix(".old").replace(self.path)
            return loads(content)

        with patch("desktop_theme_file.json.loads", replace_during_parse):
            self.assertEqual(read_desktop_theme(self.path), ("dark", None))
        self.assertEqual(read_desktop_theme(self.path), ("light", None))

    def test_window_follows_same_id_and_keeps_control_and_menu(self):
        self.replace("dark")
        view = self.open()
        self.until(lambda: view.appearance.local)
        self.assertEqual(view.appearance.current, ("dark", None))
        self.assertEqual(view.colors.surface.name(), "#121a22")
        view.connected = True
        view.session.source = dict(width=1920, height=1080)
        session = view.session
        menu = QMenu(view)
        self.addCleanup(menu.deleteLater)
        view.keys.add("Shift")
        view.buttons.add("left")
        view.pause.setChecked(True)
        self.replace("custom:sample", "#e9baef")
        self.until(lambda: view.colors.accent.name() == "#e9baef")
        self.assertNotIn("name", view.appearance.current[1])
        self.assertTrue(menu.styleSheet())
        self.replace("custom:sample", "#b2f4df")
        self.until(lambda: view.colors.accent.name() == "#b2f4df")
        self.replace("custom:sample", "#b2f4df", 5)
        self.until(lambda: view.appearance.current[1]["styles"]["cornerRadius"] == 5)
        if hasattr(view.colors, "radius"):
            self.assertEqual(view.colors.radius, 5)
        view.theme.emit("light", None)
        self.assertEqual(view.colors.accent.name(), "#b2f4df")
        self.assertIs(session, view.session)
        self.assertEqual(view.keys, {"Shift"})
        self.assertEqual(view.buttons, {"left"})
        self.assertTrue(view.pause.isChecked())
        self.assertTrue(view.connected)
        view.keys.clear()
        view.buttons.clear()
        self.path.unlink()
        self.until(lambda: view.appearance.current == ("system", None))
        self.replace("light")
        self.until(lambda: view.appearance.current == ("light", None))
        self.path.write_text('{"theme":"dark"}', encoding="utf-8")
        self.until(lambda: view.appearance.current == ("dark", None))
        view.close()
        self.assertEqual(view.appearance.watcher.files() + view.appearance.watcher.directories(), [])
        self.assertFalse(view.appearance.debounce.isActive())

    def test_permission_help_and_selection_survive_recolor(self):
        view = self.open()
        self.until(lambda: not view.appearance.reading)
        view.theme.emit("dark", None)
        self.assertEqual(view.appearance.current, ("dark", None))
        error = MacPermissionError("辅助功能")
        error.can_retry = True
        view.failure(error)
        view.help.body.selectAll()
        before = view.help.body.textCursor().selectedText()
        self.assertTrue(before)
        old = view.help.retry.styleSheet()
        self.replace("light")
        self.until(lambda: view.appearance.current[0] == "light")
        self.assertNotEqual(view.help.retry.styleSheet(), old)
        self.assertTrue(view.help.retry.isVisible())
        self.assertEqual(view.help.body.textCursor().selectedText(), before)
        self.replace("custom:sample", "#b2f4df")
        self.until(lambda: "#b2f4df" in view.help.retry.styleSheet())
        self.assertEqual(view.help.body.textCursor().selectedText(), before)
        self.assertTrue(view.failed)

    def test_stalled_file_read_does_not_block_or_overwrite_newer_event(self):
        entered = threading.Event()
        release = threading.Event()
        seen = []

        def slow(path):
            value = read_desktop_theme(path)
            seen.append(threading.get_ident())
            if not entered.is_set():
                entered.set()
                release.wait(4)
            return value

        self.replace("dark")
        with patch("viewer.read_desktop_theme", slow):
            try:
                view = self.open()
                self.until(entered.is_set)
                self.assertNotEqual(seen[0], threading.get_ident())
                event = threading.Event()
                QTimer.singleShot(10, event.set)
                self.until(event.is_set)
                self.replace("light")
                self.until(lambda: view.appearance.revision > 0)
            finally:
                release.set()
            self.until(lambda: view.appearance.current == ("light", None))
            self.assertGreaterEqual(len(seen), 2)

    def test_close_during_read_discards_result(self):
        entered = threading.Event()
        release = threading.Event()
        returned = threading.Event()

        def slow(_):
            entered.set()
            release.wait(4)
            returned.set()
            return "dark", None

        with patch("viewer.read_desktop_theme", slow):
            try:
                view = self.open()
                self.until(entered.is_set)
                view.close()
                self.assertTrue(view.appearance.closed)
            finally:
                release.set()
            self.until(returned.is_set)
            QTest.qWait(30)
            self.assertEqual(view.appearance.current, ("system", None))
