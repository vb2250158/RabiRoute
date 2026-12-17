"""Composer ownership tests with synthetic paths and no screen, clipboard or Agent access."""
import gc
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import weakref

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")

from PySide6.QtCore import QCoreApplication, QEvent, QObject
from PySide6.QtGui import QIcon
from PySide6.QtWidgets import QApplication, QToolButton

from rabiroute_tray.screenshot_composer import ScreenshotComposer
from rabiroute_tray.system_screenshot import SystemScreenshotController
from rabiroute_tray.system_selection import SelectionDeliveryTarget


def targets():
    return [SelectionDeliveryTarget("mock", "Test")]


class _OfflineOwner(SystemScreenshotController):
    """Keep the real composer lifecycle without creating hotkeys or capture services."""

    def __init__(self, root):
        QObject.__init__(self)
        self._manager = self._send_task = self._composer = None
        self._project_root = root
        self._delivery_targets_provider = targets

    def request_capture(self):
        raise AssertionError("Unexpected capture")

    def _send_screenshot(self, *_):
        raise AssertionError("Unexpected delivery")

    @staticmethod
    def _show_composer(composer):
        composer.show()


class ScreenshotComposerLifetimeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = QApplication.instance() or QApplication([])

    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)

    def assert_released(self, *refs):
        gc.collect()
        QCoreApplication.sendPostedEvents(None, QEvent.DeferredDelete)
        gc.collect()
        self.assertTrue(all(ref() is None for ref in refs))

    def test_remove_selected_attachment_and_release_with_one_remaining(self):
        first = self.root / "a" / "image.png"
        second = self.root / "b" / "image.png"
        composer = ScreenshotComposer(first, targets(), app_icon=QIcon())
        ref = weakref.ref(composer)
        try:
            composer.append_attachment(second)
            composer.show()
            composer._attachments[first][0].findChild(QToolButton, "composerRemove").clicked.emit()
            self.assertEqual(list(composer._attachments), [second])
        finally:
            composer.close()
        del composer
        self.assert_released(ref)

    def test_finished_releases_only_the_current_composer(self):
        owner = _OfflineOwner(self.root)
        with patch("rabiroute_tray.system_screenshot.project_app_icon", return_value=QIcon()):
            owner._open_composer(None)
            previous = owner._composer
            previous.close()
            self.assertIsNone(owner._composer)
            owner._open_composer(None)
        current = owner._composer
        refs = weakref.ref(previous), weakref.ref(current)
        try:
            previous.finished.emit(0)
            self.assertIs(owner._composer, current)
        finally:
            current.reject()
        self.assertIsNone(owner._composer)
        del previous, current
        self.assert_released(*refs)
