import copy
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
from PySide6.QtCore import QBuffer, QIODevice
from PySide6.QtGui import QColor, QImage, QPalette
from PySide6.QtTest import QTest
from PySide6.QtWidgets import QApplication

from rabiroute_tray.desktop_widgets import DesktopWidgets
from rabiroute_tray.personal_widget import PersonalWidget
from rabiroute_tray.widget_library import valid_widget, BUILTINS
from rabiroute_tray.widget_position import Placement
from rabiroute_tray.completion_widget import CompletionWidget


def sample(kind="note"):
    content = dict(size=17, width=260, title=True, align="left", seconds=True,
                   clock12=False, text="Today\nReview", date="2030-01-01", hold=6)
    if kind == "photo":
        img = QImage(256, 256, QImage.Format_RGBA8888)
        img.fill(QColor("#904436"))
        buf = QBuffer()
        buf.open(QIODevice.WriteOnly)
        img.save(buf, "PNG")
        content["photo"] = "data:image/png;base64," + bytes(buf.data().toBase64()).decode()
    return dict(id=kind if kind in BUILTINS else "widget-" + "a"*36, placement=1, anchor=8,
                enabled=True, pinned=False, pack=dict(type="rabiroute-widget-v1", name="Studio",
                kind=kind, style=dict(theme="follow", opacity=88, radius=16, accent="#00877c",
                                      background="#f6e9df"), content=content))


class StudioTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = QApplication.instance() or QApplication([])

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)

    def test_pet_placeholder_tracks_desktop_palette(self):
        from rabiroute_tray.desktop_pet_window import DesktopPetWindow

        previous = self.app.palette()
        self.addCleanup(self.app.setPalette, previous)
        pet = DesktopPetWindow()
        self.addCleanup(pet.close)
        pet.show_placeholder("Preview")
        pet.show()
        for background, ink in (("#eef8fa", "#163045"), ("#273244", "#e6f6ff")):
            palette = QPalette(previous)
            palette.setColor(QPalette.Window, QColor(background))
            palette.setColor(QPalette.WindowText, QColor(ink))
            self.app.setPalette(palette)
            self.app.processEvents()
            self.assertEqual(pet._label.grab().toImage().pixelColor(24, 22).name(), background)
            self.assertEqual(pet._label.palette().windowText().color().name(), ink)
            self.assertEqual(pet._label.text(), "Preview")

    def test_live_palette_and_pin_override_preserve_drag(self):
        previous = self.app.palette()
        self.addCleanup(self.app.setPalette, previous)
        record = sample()
        view = PersonalWidget(self.root, record["id"])
        self.addCleanup(view.stop)
        view.apply_record(record)
        self.assertEqual(view.placement.anchor, 8)
        palette = QPalette(previous)
        # The requested hue passes contrast on a light surface. Don't inherit
        # a dark canvas from a previous test, which would require lightening it.
        palette.setColor(QPalette.Window, QColor("#f6f8fb"))
        palette.setColor(QPalette.Highlight, QColor("#7b3692"))
        self.app.setPalette(palette)
        self.app.processEvents()
        self.assertEqual(view.colors.accent.name(), "#7b3692")
        saved = Placement("", "", 6, 5, -12, 1)
        view.placement.saved = saved
        changed = copy.deepcopy(record)
        changed["pack"]["style"]["theme"] = "custom"
        view.apply_record(changed)
        self.assertEqual(view.placement.saved, saved)
        self.app.setPalette(previous)
        self.app.processEvents()
        self.assertEqual(view.colors.accent.name(), "#00877c")
        self.assertEqual(view.colors.surface.name(), "#f6e9df")
        for anchor in range(9):
            view.apply_record(dict(changed, anchor=anchor, placement=anchor+2))
            self.assertEqual(view.placement.anchor, anchor)
            self.assertTrue(view.screen().availableGeometry().contains(view.geometry()))
        self.assertEqual(Placement.read(view.placement.path).anchor, 8)

    def test_template_windows_and_lifecycle(self):
        for kind in ("clock", "countdown", "note", "photo"):
            with self.subTest(kind=kind):
                item = sample(kind)
                self.assertTrue(valid_widget(item))
                view = PersonalWidget(self.root, item["id"])
                try:
                    view.apply_record(item)
                    self.assertFalse(view.grab().isNull())
                    self.assertEqual(view.timer.isActive(), kind in ("clock", "countdown"))
                finally:
                    view.stop()
                    view.deleteLater()
                self.assertFalse(view.timer.isActive())

    def test_builtin_changes_in_place(self):
        view = CompletionWidget(self.root, Mock())
        self.addCleanup(view.stop)
        view.current = Mock(title="Private", label="Agent", device="Device")
        item = sample("agent-completion")
        item["pack"]["content"]["private"] = True
        view.apply_record(item)
        self.assertNotIn("Private", view.accessibleName())
        self.assertEqual(view.placement.anchor, 8)
        view.phase = 1.
        view.settled()
        self.assertEqual(view.hold.interval(), 6000)

    def test_reconcile_only_enabled_instances_and_release_timers(self):
        for key in BUILTINS:
            (self.root / (key + ".disabled")).touch()
        widget = sample("clock")
        key = widget["id"]
        bad = dict(widget, id="../bad")
        self.assertFalse(valid_widget(bad))
        file = self.root / "widget-library.json"
        file.write_text(json.dumps(dict(schemaVersion=1, widgets=[widget, bad])))
        owner = DesktopWidgets(self.root, Mock(), Mock())
        self.addCleanup(owner.stop)
        owner.set_available(True)

        def sync():
            owner.refresh()
            for _ in range(100):
                QTest.qWait(10)
                if owner.library.flight is None:
                    break
            owner.refresh()

        sync()
        self.assertEqual(set(owner.running), {key})
        view = owner.views[key]
        self.assertTrue(view.timer.isActive())
        widget["pack"]["name"] = "Changed"
        file.write_text(json.dumps(dict(schemaVersion=1, widgets=[widget])))
        sync()
        self.assertIs(owner.views[key], view)
        self.assertEqual(view.pack["name"], "Changed")
        file.write_text(json.dumps(dict(schemaVersion=1, widgets=[])))
        sync()
        self.assertNotIn(key, owner.running)
        self.assertFalse(view.isVisible())
        self.assertFalse(view.timer.isActive())
