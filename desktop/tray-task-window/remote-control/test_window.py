"""Standalone window behavior. No active connection, desktop input or OS confinement."""
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

os.environ["QT_QPA_PLATFORM"] = "offscreen"
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from PySide6.QtCore import QEvent, QPoint, QRect, Qt
from PySide6.QtGui import QKeyEvent
from PySide6.QtTest import QTest
from PySide6.QtWidgets import QApplication
from rabiroute_tray.widget_position import Placement
from viewer import Viewer, create_session_widget


class WindowTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = QApplication.instance() or QApplication([])

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.directory = Path(tmp.name)
        self.addCleanup(tmp.cleanup)
        self.rect = QRect(48, 46, 504, 310)

    def open(self, owner="a", instance="desktop"):
        config = dict(instanceId=instance, ownerDeviceId=owner, fps=60,
                      exitShortcut=dict(code="Enter", ctrlKey=True, altKey=True, shiftKey=False, metaKey=False))
        with patch("starlight.motion_enabled", return_value=False):
            view = create_session_widget("remote-control", Viewer, self.directory, config)
        self.addCleanup(lambda: view.close() if view.isVisible() else None)
        view.open_widget()
        view.session.source = dict(width=1920, height=1080)
        view.connected = True
        view.surface.show()
        view.refresh_buttons()
        return view

    def assert_normal(self, view):
        self.assertTrue(view.isVisible())
        self.assertEqual(view.windowType(), Qt.Window)
        self.assertFalse(view.windowFlags() & Qt.WindowStaysOnTopHint)
        self.assertFalse(view.testAttribute(Qt.WA_ShowWithoutActivating))
        for flag in (Qt.WindowSystemMenuHint, Qt.WindowMinimizeButtonHint,
                     Qt.WindowMaximizeButtonHint, Qt.WindowCloseButtonHint):
            self.assertTrue(view.windowFlags() & flag)
        self.assertFalse(view.windowIcon().isNull())
        self.assertIn(view.minimize, view.actions)
        self.assertFalse(view.surface.testAttribute(Qt.WA_TransparentForMouseEvents))

    def test_switcher_minimize_and_compact_modes(self):
        view = self.open()
        self.assert_normal(view)
        view.setGeometry(self.rect)
        view.minimize.click()
        self.assertTrue(view.isMinimized())
        self.assertFalse(view.closing)
        view.showNormal()
        for mode in ("mini", "bubble"):
            view.set_mode(mode)
            self.assertEqual(view.windowType(), Qt.Tool)
            self.assertNotIn(view.minimize, view.actions)
            self.assertFalse(view.border.isVisible())
            if mode == "mini":
                self.assertTrue(view.surface.testAttribute(Qt.WA_TransparentForMouseEvents))
            view.move(142, 182)
            view.save_position(view.geometry().center())
            view.set_mode("window")
            self.assert_normal(view)
            self.assertEqual(view.geometry(), self.rect)
        view.set_mode("mini")
        self.assertEqual(view.pos(), QPoint(142, 182))
        view.close()
        self.assertEqual(self.open().geometry(), self.rect)

    def test_device_specific_fullscreen_keeps_normal_geometry(self):
        view = self.open()
        view.setGeometry(self.rect)
        view.maximize_window()
        self.assertTrue(view.isFullScreen())
        self.assertFalse(view.locked)
        view.set_mode("mini")
        view.maximize_window()
        view.set_mode("window")
        self.assertTrue(view.isFullScreen())
        self.assertFalse(view.exclusive)
        view.close()
        for owner, instance in (("b", "desktop"), ("a", "other")):
            other = self.open(owner, instance)
            self.assertFalse(other.isFullScreen())
            self.assertNotEqual(other.geometry(), self.rect)
            other.close()
        resumed = self.open()
        self.assertTrue(resumed.isFullScreen())
        self.assertFalse(resumed.locked)
        resumed.maximize_window()
        self.assertEqual(resumed.geometry(), self.rect)
        resumed.close()
        normal = self.open()
        self.assertFalse(normal.isFullScreen())
        self.assertEqual(normal.geometry(), self.rect)

    def test_close_from_system_maximize_or_minimize(self):
        for action in ("showMaximized", "showMinimized"):
            with self.subTest(action=action):
                view = self.open(instance=action)
                view.setGeometry(self.rect)
                getattr(view, action)()
                view.close()
                resumed = self.open(instance=action)
                self.assertFalse(resumed.isMinimized())
                self.assertEqual(resumed.isFullScreen(), action == "showMaximized")
                if resumed.isFullScreen():
                    resumed.maximize_window()
                self.assertEqual(resumed.geometry(), self.rect)
                resumed.close()

    def test_fullscreen_drag_cannot_rewrite_the_restore_anchor(self):
        view = self.open()
        view.setGeometry(self.rect)
        for mode in ("window", "mini"):
            with self.subTest(mode=mode):
                if mode == "mini":
                    view.set_mode(mode)
                    view.move(140, 96)
                    view.save_position(view.geometry().center())
                before = view.geometry()
                view.maximize_window()
                anchor = view.placement.saved
                start = QPoint(72, 4)
                QTest.mousePress(view, Qt.LeftButton, pos=start)
                QTest.mouseMove(view, start + QPoint(40, 25))
                QTest.mouseRelease(view, Qt.LeftButton, pos=start + QPoint(40, 25))
                self.assertEqual(view.placement.saved, anchor)
                self.assertFalse(view.placement.moving)
                view.maximize_window()
                self.assertEqual(view.geometry(), before)

    def test_disconnect_preserves_minimized_state(self):
        for full in (False, True):
            with self.subTest(full=full):
                view = self.open(instance=str(full))
                view.setGeometry(self.rect)
                if full:
                    view.maximize_window()
                view.showMinimized()
                view.failure("连接中断，请重新连接")
                self.assertTrue(view.isMinimized())
                self.assertFalse(view.isFullScreen())
                self.assertTrue(view.failed)
                self.assertFalse(view.connected)
                view.showNormal()
                self.assertEqual(view.geometry(), self.rect)
                self.assertEqual(view.actions, [view.disconnect])
                view.close()

    def test_resize_border_and_missing_display(self):
        view = self.open()
        view.setGeometry(self.rect)
        edge = view.border
        self.assertTrue(edge.isVisible())
        self.assertFalse(edge.mask().intersects(view.surface.geometry()))
        point = edge.rect().bottomRight() - QPoint(2, 2)
        QTest.mousePress(edge, Qt.LeftButton, pos=point)
        QTest.mouseMove(edge, point + QPoint(48, 34))
        QTest.mouseRelease(edge, Qt.LeftButton, pos=point + QPoint(48, 34))
        self.assertEqual(view.geometry(), self.rect.adjusted(0, 0, 48, 34))
        view.close()
        resumed = self.open()
        self.assertEqual(resumed.geometry(), view.geometry())
        resumed.close()
        state = resumed.layout_state
        absent = Placement("unplugged", "serial", 8, -18000, -18000)
        absent.save(state.placement.path)
        state.path.write_text(json.dumps(dict(width=64000, height=50000, full=False)), encoding="utf-8")
        fallback = self.open()
        area = QApplication.primaryScreen().availableGeometry()
        self.assertTrue(area.contains(fallback.geometry()))
        fallback.close()
        self.assertEqual(Placement.read(state.placement.path), absent)
        self.assertEqual(json.loads(state.path.read_text())["width"], 64000)
        state.path.write_text("{}", encoding="utf-8")
        self.assertTrue(area.contains(self.open().geometry()))

    def test_local_shortcuts_and_close_release(self):
        view = self.open()
        sent = []
        view.loop = Mock()
        view.loop.is_closed.return_value = False
        view.loop.call_soon_threadsafe.side_effect = lambda fn, *args: fn(*args)
        def record(action, epoch):
            self.assertEqual(epoch, view.session.input_epoch)
            sent.append(action)
        view.session.enqueue = record

        def key(vk, alt=True, down=True):
            event = QKeyEvent(QEvent.KeyPress if down else QEvent.KeyRelease, vk,
                              Qt.AltModifier if alt else Qt.NoModifier, 0, vk, 0)
            view.key(event)

        key(18)
        view.application_state(Qt.ApplicationInactive)
        key(18, False, False)
        key(18)
        key(9)
        key(18, False, False)
        self.assertFalse(sent)
        self.assertFalse(view.closing)
        key(18)
        key(65)
        key(65, down=False)
        key(18, False, False)
        self.assertEqual([row["keys"] for row in sent], [["Alt"], ["A"], ["A"], ["Alt"]])
        sent.clear()
        view.buttons.add("left")
        key(18)
        key(115)
        self.assertEqual(sent, [dict(type="release", button="left")])
        self.assertTrue(view.session.stopped.is_set())
        self.assertFalse(view.isVisible())

    def test_drag_reaches_desktop_edge_and_release_position_before_button_up(self):
        view = self.open()
        view.setGeometry(QRect(20, 20, 656, 376))
        view.settled()
        view.resize(656, 376)
        view.send = Mock()
        surface = view.surface
        self.assertEqual((surface.width(), surface.height()), (640, 360))
        QTest.mousePress(surface, Qt.LeftButton, pos=QPoint(320, 180))
        QTest.mouseMove(surface, QPoint(240, 1))
        self.assertFalse(view.bar.isVisible())
        QTest.mouseRelease(surface, Qt.LeftButton, pos=QPoint(650, -2))
        self.assertEqual([call.kwargs for call in view.send.call_args_list], [
            dict(type="press", x=960, y=540, button="left"),
            dict(type="move", x=720, y=3),
            dict(type="move", x=1919, y=0),
            dict(type="release", button="left"),
        ])
        self.assertFalse(view.buttons)

    def test_read_only_preview_and_letterbox_do_not_send_input(self):
        view = self.open()
        view.setGeometry(QRect(10, 10, 656, 496))
        view.send = Mock()
        surface = view.surface
        QTest.mouseClick(surface, Qt.LeftButton, pos=QPoint(320, 18))
        view.send.assert_not_called()
        QTest.mouseClick(surface, Qt.LeftButton, pos=QPoint(320, 240))
        self.assertEqual([call.kwargs for call in view.send.call_args_list], [
            dict(type="press", x=960, y=540, button="left"),
            dict(type="release", button="left"),
        ])
        view.send.reset_mock()
        view.set_mode("mini")
        QTest.mouseMove(surface, QPoint(45, 45))
        QTest.mouseClick(surface, Qt.LeftButton, pos=QPoint(45, 45))
        view.send.assert_not_called()

    def test_exclusive_mode_is_never_restored(self):
        view = self.open()
        view.setGeometry(self.rect)
        with patch.object(view, "lock_pointer"):
            view.fullscreen()
            self.assertFalse(view.close())
            view.key(QKeyEvent(QEvent.KeyPress, Qt.Key_Return, Qt.AltModifier | Qt.ControlModifier, 0, 13, 0))
            self.assertFalse(view.isVisible())
        resumed = self.open()
        self.assertFalse(resumed.exclusive)
        self.assertFalse(resumed.isFullScreen())
        self.assertEqual(resumed.geometry(), self.rect)


if __name__ == "__main__":
    unittest.main()
