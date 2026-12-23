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
import av
from PySide6.QtCore import QBuffer, QEvent, QIODevice, QPoint, QRect, Qt
from PySide6.QtGui import QImage, QKeyEvent, QSurfaceFormat
from PySide6.QtTest import QSignalSpy, QTest
from PySide6.QtWidgets import QApplication
from rabiroute_tray.widget_position import Placement
from session import ControlEnded, InputFailure, MacPermissionError
from viewer import Viewer, create_session_widget, create_viewer_application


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
        view.presenting_epoch = view.input_epoch
        view.surface.paints = 1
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

    def test_viewer_requests_zero_swap_interval_before_startup(self):
        previous = QSurfaceFormat.defaultFormat()
        self.addCleanup(QSurfaceFormat.setDefaultFormat, previous)

        def start(args):
            self.assertEqual(QSurfaceFormat.defaultFormat().swapInterval(), 0)
            return self.app

        with (patch("viewer.QCoreApplication.instance", return_value=None), patch("viewer.QApplication", start),
              patch("viewer.ctypes.OleDLL", create=True), patch.object(self.app, "setApplicationName"),
              patch.object(self.app, "setWindowIcon")):
            self.assertIs(create_viewer_application(), self.app)

    def test_refresh_waits_for_a_painted_frame_and_reports_display_fallback(self):
        view = self.open()
        view.set_monitors([dict(displayId="old")], "old")
        view.session.request_refresh()
        self.assertIsNone(view.input_source())
        self.assertIn("刷新", view.hint.text)
        self.assertFalse(view.hint.dismiss.isActive())
        view.session.input_epoch += 1
        view.clear_input(view.session.input_epoch)
        view.set_monitors([dict(displayId="new", primary=True)], "new")
        view.session.switch.clear()
        view.session.refresh_pending = False
        view.session.source = dict(displayId="new", width=1920, height=1080)
        with patch.object(view.surface, "display_frame"):
            view.publish(object())
            self.app.processEvents()
            view.check_refresh()
            self.assertIsNone(view.input_source())
            self.assertTrue(view.refresh_active)
            view.surface.paints += 1
            view.check_refresh()
            self.assertIs(view.input_source(), view.session.source)
            self.assertFalse(view.refresh_active)
            self.assertIn("主屏", view.hint.text)
            self.assertTrue(view.hint.dismiss.isActive())

    def test_refresh_hint_keeps_clear_of_toolbar_and_explicit_end_requires_a_click(self):
        view = self.open()
        view.bar.hide()
        view.begin_refresh()
        view.hover_at(QPoint(100, 1))
        self.assertTrue(view.bar.isVisible())
        self.assertFalse(view.hint.geometry().intersects(view.bar.geometry()))
        view.pause.setChecked(True)
        view.session.stopped.set()
        with patch.object(view, "start_connection") as start:
            view.failure(ControlEnded("远端控制会话已结束"))
            self.assertEqual(view.toolbar_state(), "已断开")
            self.assertTrue(view.help.retry.isVisible())
            self.assertNotIn("键鼠已暂停", view.bar.toolTip())
            self.assertFalse(view.hint.isVisible())
            start.assert_not_called()
            view.help.retry.click()
            start.assert_called_once()

    def test_refresh_preserves_exit_hint_and_does_not_enable_a_paused_window(self):
        view = self.open()
        view.pause.setChecked(True)
        view.hint.display(view.exit_hint)
        view.begin_refresh()
        view.check_refresh()
        self.assertEqual(view.hint.text, view.exit_hint)
        self.assertTrue(view.pause.isChecked())
        for mode in ("mini", "bubble"):
            view.hint.hide()
            view.mode = mode
            view.begin_refresh()
            self.assertFalse(view.hint.isVisible())

    def test_window_identity_and_controls_explain_their_effects(self):
        view = self.open(instance="Test PC")
        self.assertEqual(view.windowTitle(), "Test PC · RabiRoute 远程控制")
        self.assertIn("不锁定鼠标", view.maximize.toolTip())
        self.assertIn("锁定鼠标", view.full.toolTip())
        self.assertIn(view.shortcut, view.full.toolTip())
        self.assertIn("断开", view.disconnect.toolTip())
        self.assertIn("拖动", view.preview.toolTip())
        view.set_rate(144)
        view.report()
        self.assertIn("视频", view.indicator)
        self.assertIn("H.264", view.bar.toolTip())
        view.mode = "mini"
        view.refresh_buttons()
        self.assertIn("只读", view.bar.toolTip())
        self.assertIn("返回", view.preview.toolTip())
        view.mode = "bubble"
        view.refresh_buttons()
        self.assertIn("Test PC", view.toolTip())

    def test_stalled_input_hint_yields_to_shortcuts_and_clears_with_a_fresh_frame(self):
        view = self.open()
        view.session.source = None
        with patch.object(view.session, "input_stalled", return_value=True):
            view.clear_input(1)
            self.assertTrue(view.hint.isVisible())
            self.assertIn("键鼠已暂停", view.hint.text)
            self.assertFalse(view.hint.dismiss.isActive())
            self.assertTrue(view.hint.testAttribute(Qt.WA_TransparentForMouseEvents))
            with patch.object(view.surface, "display_frame"):
                view.publish(object())
                self.app.processEvents()
                self.assertIsNone(view.latest)
                self.assertTrue(view.hint.isVisible())
                view.session.source = dict(width=1920, height=1080)
                view.publish(object())
                self.app.processEvents()
                self.assertIsNone(view.latest)
                self.assertFalse(view.hint.isVisible())
                view.session.source = None
                view.hint.display(view.exit_hint)
                view.clear_input(2)
                view.session.source = dict(width=1920, height=1080)
                view.publish(object())
                self.app.processEvents()
                self.assertIsNone(view.latest)
                self.assertEqual(view.hint.text, view.exit_hint)
                self.assertTrue(view.hint.isVisible())

    def test_stall_does_not_cover_the_preview_or_a_screen_change(self):
        view = self.open()
        view.session.source = None
        with patch.object(view.session, "input_stalled", return_value=True):
            for index, mode in enumerate(("mini", "bubble", "window")):
                view.mode = mode
                if mode == "window":
                    view.session.switch.set()
                view.clear_input(index + 1)
                self.assertFalse(view.hint.isVisible())

    def test_toolbar_distinguishes_local_input_delay_from_receipt_time(self):
        view = self.open()
        view.set_rate(60)
        view.report()
        self.assertNotIn("输入排队", view.bar.toolTip())
        view.session.queue_ms, view.session.input_ms = 142, 35
        view.report()
        self.assertIn("输入排队 142 ms", view.bar.toolTip())
        self.assertIn("输入回执 35 ms", view.bar.toolTip())

    def test_high_rate_coalesces_on_screen_clock_and_flushes_the_last_frame(self):
        view = self.open()
        view.set_rate(240)
        with patch.object(view, "screen") as screen, patch("viewer.time.monotonic") as clock, \
                patch.object(view.surface, "display_frame") as paint:
            screen.return_value.refreshRate.return_value = 60
            clock.return_value = 100.
            view.latest = "first"
            view.present()
            clock.return_value += .004
            view.latest = "next"
            view.present()
            self.assertTrue(view.paint_timer.isActive())
            self.assertTrue(view.paint_timer.isSingleShot())
            self.assertEqual(view.paint_timer.interval(), 13)
            view.publish("last")
            paint.assert_called_once_with("first")
            self.assertEqual(view.latest, "last")
            clock.return_value = 100.017
            self.assertTrue(QSignalSpy(view.paint_timer.timeout).wait(1000))
            paint.assert_called_with("last")
            self.assertEqual(paint.call_count, 2)
            self.assertIsNone(view.latest)
            self.assertFalse(view.paint_timer.isActive())

            screen.return_value.refreshRate.return_value = 239.97
            view.latest = "new screen"
            view.present()
            paint.assert_called_with("new screen")
            self.assertFalse(view.paint_timer.isActive())

    def test_early_timer_tick_does_not_add_an_extra_paint(self):
        view = self.open()
        view.set_rate(240)
        with patch.object(view, "screen") as screen, patch("viewer.time.monotonic") as clock, \
                patch.object(view.surface, "display_frame") as paint:
            screen.return_value.refreshRate.return_value = 120
            clock.return_value = 100.
            view.latest = "first"
            view.present()
            # At 120 Hz the first 8 ms tick is 0.33 ms before the deadline.
            clock.return_value += .008
            view.latest = "second"
            view.present()
            clock.return_value += .0002
            view.latest = "third"
            view.present()
            self.assertTrue(view.paint_timer.isActive())
            self.assertEqual(paint.call_count, 2)
            self.assertEqual(view.latest, "third")

    def test_pending_presentation_stops_at_close(self):
        view = self.open()
        view.set_rate(240)
        with patch.object(view, "screen") as screen, patch("viewer.time.monotonic", return_value=10.):
            screen.return_value.refreshRate.return_value = 60
            view.next_paint = 10.012
            view.latest = "pending"
            view.present()
            self.assertTrue(view.paint_timer.isActive())
        view.close()
        self.assertFalse(view.paint_timer.isActive())

    def test_hidden_surface_presents_latest_frame_on_show(self):
        surface = self.open().surface
        layer = surface.layer = Mock()
        layer.present.side_effect = lambda frame: surface.isVisible()
        surface.hide()
        latest = av.VideoFrame(16, 16, "yuv420p")
        surface.display_frame(av.VideoFrame(16, 16, "yuv420p"))
        surface.display_frame(latest)
        layer.present.assert_not_called()
        layer.hide.assert_not_called()
        surface.show()
        layer.present.assert_called_once_with(latest)
        layer.hide.assert_not_called()

        surface.hide()
        layer.reset_mock()
        surface.display_frame("AA==")
        surface.show()
        layer.present.assert_not_called()
        layer.hide.assert_called_once_with()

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

    def test_mac_help_switches_permission_and_copies_only_the_application_path(self):
        view = self.open()
        view.setGeometry(QRect(10, 10, 400, 240))
        for section in ("辅助功能", "屏幕与系统录音"):
            view.failure(MacPermissionError(section))
            self.app.processEvents()
            guide = view.help
            self.assertTrue(guide.isVisible())
            self.assertTrue(guide.copy.isVisible())
            self.assertTrue(guide.retry.isHidden())
            self.assertIn(section, guide.body.toPlainText())
            self.assertIn("RabiRoute 远程控制", guide.body.toPlainText())
            self.assertEqual(guide.copy.text(), "~/Applications/RabiRoute 远程控制.app")
            self.assertTrue(view.rect().contains(guide.geometry()))
            self.assertFalse(view.bar.geometry().intersects(guide.geometry()))
            self.assertFalse(guide.body.geometry().intersects(guide.copy.geometry()))
            with patch("viewer.QApplication.clipboard") as clipboard:
                QTest.mouseClick(guide.copy, Qt.LeftButton)
                clipboard.return_value.setText.assert_called_once_with(guide.path)
            with patch.object(view, "start_connection") as start:
                view.retry_connection()
                start.assert_not_called()
        QTest.mouseClick(guide.dismiss, Qt.LeftButton)
        self.assertTrue(view.closing)

    def test_mac_retry_replaces_only_the_refused_session_once(self):
        view = self.open()
        old = view.session
        old.source = None
        old.stopped.set()
        refusal = MacPermissionError("辅助功能")
        refusal.can_retry = True
        view.failure(refusal)
        self.assertTrue(view.help.retry.isVisible())
        with patch.object(view, "start_connection") as start:
            QTest.mouseClick(view.help.retry, Qt.LeftButton)
            view.retry_connection()
            start.assert_called_once()
        self.assertIsNot(view.session, old)
        self.assertIsNone(view.session.control)
        self.assertFalse(view.session.stopped.is_set())
        self.assertFalse(view.failed)
        self.assertFalse(view.connected)
        self.assertTrue(view.help.isHidden())
        self.assertTrue(view.stats.isActive())
        self.assertTrue(view.pause.isEnabled())
        self.assertIn("连接中", view.status)

    def test_new_coordinates_wait_until_the_new_picture_is_drawn(self):
        view = self.open()
        self.assertIsNotNone(view.input_source())
        data = QBuffer()
        data.open(QIODevice.WriteOnly)
        image = QImage(32, 18, QImage.Format_RGB32)
        image.fill(Qt.white)
        self.assertTrue(image.save(data, "JPEG"))
        jpeg = bytes(data.data().toBase64()).decode("ascii")
        view.publish(jpeg)
        view.session.input_epoch = 1
        view.clear_input(1)
        view.session.source = dict(width=32, height=18)
        self.app.processEvents()
        self.assertIsNone(view.input_source())
        view.publish(jpeg)
        self.assertIsNone(view.input_source())
        view.present()
        self.assertIsNone(view.input_source())
        view.surface.grab()
        self.assertIs(view.input_source(), view.session.source)

    def test_input_notice_and_explicit_retry_do_not_restore_old_gestures_or_frames(self):
        view = self.open()
        old = view.session
        view.input_hint.emit("画面已过期，请在刷新后重新操作")
        self.assertTrue(view.hint.isVisible())
        self.assertTrue(view.hint.testAttribute(Qt.WA_TransparentForMouseEvents))
        view.hint.display(view.exit_hint)
        view.input_hint.emit("等待刷新")
        self.assertEqual(view.hint.text, view.exit_hint)
        old.stopped.set()
        old.source = None
        problem = InputFailure("输入回执中断")
        view.failure(problem)
        self.assertTrue(view.help.retry.isHidden())
        problem.can_retry = True
        view.failure(problem)
        self.assertTrue(view.help.retry.isVisible())
        self.assertTrue(view.help.copy.isHidden())
        self.assertIn("检查远端画面", view.help.body.toPlainText())
        view.buttons.add("left")
        view.keys.add("Ctrl")
        view.pending_alt = True
        view.latest = view.surface.image = object()
        view.previous, view.negotiated = 193, 120
        with patch.object(view, "start_connection") as start:
            QTest.mouseClick(view.help.retry, Qt.LeftButton)
            view.retry_connection()
            start.assert_called_once()
        self.assertIsNot(view.session, old)
        self.assertFalse(view.buttons or view.keys or view.pending_alt)
        self.assertIsNone(view.latest)
        self.assertIsNone(view.surface.image)
        self.assertIsNone(view.negotiated)
        self.assertEqual(view.previous, 0)
        self.assertFalse(view.failed or view.connected)

    def test_long_non_permission_failures_are_plain_text_with_vertical_scroll(self):
        view = self.open()
        view.setGeometry(QRect(12, 12, 400, 240))
        message = "<a href='file:///test'>Mac</a>\n" + "x" * 900 + "结束"
        view.failure(message)
        self.app.processEvents()
        self.assertEqual(view.help.body.toPlainText(), message)
        self.assertGreater(view.help.body.verticalScrollBar().maximum(), 0)
        self.assertEqual(view.help.body.horizontalScrollBar().maximum(), 0)
        self.assertTrue(view.help.copy.isHidden())
        self.assertTrue(view.help.retry.isHidden())
        self.assertTrue(view.help.dismiss.isVisible())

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
