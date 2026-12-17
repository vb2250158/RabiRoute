"""Closing a pet releases the controller, its independent window and all bubble windows."""
import gc
import os
import unittest
import weakref
from unittest.mock import patch

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")

from PySide6.QtCore import QCoreApplication, QEvent
from PySide6.QtTest import QSignalSpy
from PySide6.QtWidgets import QApplication
from rabiroute_tray.desktop_pet_companion import DesktopPetCompanion
from rabiroute_tray.desktop_pet_controller import DesktopPetController
from rabiroute_tray.desktop_pet_events import DesktopPetEventStream
from rabiroute_tray.desktop_pet_speech import DesktopPetSpeech
from rabiroute_tray.desktop_pet_window import DesktopPetWindow


class DesktopPetLifetimeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = QApplication.instance() or QApplication([])

    def assert_released(self, refs):
        gc.collect()
        QCoreApplication.sendPostedEvents(None, QEvent.DeferredDelete)
        gc.collect()
        self.assertTrue(all(ref() is None for ref in refs))

    def test_notice_click_and_window_release(self):
        window = DesktopPetWindow()
        refs = [weakref.ref(item) for item in
                (window, window._bubble, window._work_bubble, window._transcript_bubble)]
        try:
            requested = QSignalSpy(window.work_settings_requested)
            window._bubble.open_requested.emit("settings")
            self.assertEqual(requested.count(), 1)
            del requested
        finally:
            window.close()
        del window
        self.assert_released(refs)

    def test_placement_save_and_controller_release(self):
        for owner, name in ((DesktopPetEventStream, "start"), (DesktopPetEventStream, "stop"),
                            (DesktopPetSpeech, "reconnect"), (DesktopPetCompanion, "reconnect"),
                            (DesktopPetController, "_load_binding"), (DesktopPetController, "_load_dialogue")):
            mock = patch.object(owner, name, new=lambda *_: None)
            mock.start()
            self.addCleanup(mock.stop)
        controller = DesktopPetController("http://127.0.0.1:1", "sample", lambda _: None)
        refs = [weakref.ref(controller), weakref.ref(controller.window)]
        try:
            with patch.object(controller, "_persist") as persist:
                placement = {"x": 100, "y": 50}
                controller.window.placement_changed.emit(placement)
                persist.assert_called_once_with({"placement": placement})
        finally:
            controller.close()
        del controller
        self.assert_released(refs)
