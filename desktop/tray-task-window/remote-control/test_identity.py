"""The standalone viewer owns the process identity. Embedders keep theirs."""
import io
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock, call, patch

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from PySide6.QtCore import QEvent, QObject
from PySide6.QtGui import QIcon, QPlatformSurfaceEvent, QSurfaceFormat
from PySide6.QtWidgets import QApplication
import viewer


class ViewerIdentityTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.host = QApplication.instance() or QApplication([])

    def start(self, error=None):
        previous = QSurfaceFormat.defaultFormat()
        self.addCleanup(QSurfaceFormat.setDefaultFormat, previous)
        shell, app = Mock(), Mock()
        identify = shell.SetCurrentProcessExplicitAppUserModelID
        identify.side_effect = error

        def create(args):
            identify.assert_called_once_with("RabiRoute.Desktop.RemoteControl")
            self.assertEqual(QSurfaceFormat.defaultFormat().swapInterval(), 0)
            return app

        with patch("viewer.QCoreApplication.instance", return_value=None), \
                patch("viewer.QApplication", create), patch.object(sys, "platform", "win32"), \
                patch("viewer.ctypes.OleDLL", return_value=shell, create=True):
            self.assertIs(viewer.create_viewer_application(), app)
        app.setApplicationName.assert_called_once_with("RabiRoute · 远程控制")
        app.setApplicationDisplayName.assert_not_called()  # Qt would append it to the device title.
        app.setWindowIcon.assert_called_once()
        return app.setWindowIcon.call_args.args[0]

    def test_startup_sets_shell_identity_before_qt_and_uses_brand_icon(self):
        icon = self.start()
        expected = QIcon(str(viewer.artwork_path("rabiroute-icon.ico")))
        for size in (16, 32, 256):
            image = icon.pixmap(size, size).toImage()
            self.assertFalse(image.isNull())
            self.assertEqual(image, expected.pixmap(size, size).toImage())

    def test_shell_error_preserves_icon_and_stdout_ready_protocol(self):
        with patch("sys.stdout", io.StringIO()) as out, patch("sys.stderr", io.StringIO()) as err:
            self.assertFalse(self.start(OSError("test")).isNull())
        self.assertEqual(out.getvalue(), "")
        self.assertIn("AppUserModelID", err.getvalue())

    def test_group_icon_tracks_native_surface_lifetime(self):
        parent = QObject()
        listener = viewer.ViewerTaskbarIcon(parent)
        window = Mock()
        window.winId.side_effect = (11, 12)
        created, destroyed = Mock(), Mock()
        created.type.return_value = destroyed.type.return_value = QEvent.PlatformSurface
        created.surfaceEventType.return_value = QPlatformSurfaceEvent.SurfaceCreated
        destroyed.surfaceEventType.return_value = QPlatformSurfaceEvent.SurfaceAboutToBeDestroyed
        path = viewer.artwork_path("rabiroute-icon.ico")
        with patch("viewer.set_taskbar_icon") as write:
            for event in (created, QEvent(QEvent.Hide), destroyed, destroyed, created, destroyed):
                self.assertFalse(listener.eventFilter(window, event))
        self.assertEqual(write.call_args_list, [call(11, path), call(11, None), call(12, path), call(12, None)])

    def test_existing_host_keeps_its_identity_icon_and_surface_format(self):
        def snapshot():
            return (self.host.applicationName(), self.host.applicationDisplayName(),
                    self.host.windowIcon().cacheKey(), QSurfaceFormat.defaultFormat().swapInterval())

        previous = snapshot()
        with patch("viewer.ctypes.OleDLL", create=True) as shell:
            self.assertIs(viewer.create_viewer_application(), self.host)
        shell.assert_not_called()
        self.assertEqual(snapshot(), previous)
