import os
import tempfile
import unittest
from dataclasses import replace
from pathlib import Path
from unittest.mock import Mock, patch

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
from PySide6.QtCore import QElapsedTimer, QObject, Signal, Qt
from PySide6.QtTest import QTest
from PySide6.QtWidgets import QApplication

from rabiroute_tray.agent_activity import Session
from rabiroute_tray.completion_widget import CompletionWidget, HOLD_MS, session_url
from rabiroute_tray.desktop_widgets import DesktopWidgets
from rabiroute_tray.widget_style import widget_text


class Events(QObject):
    agent_directory_changed = Signal()
    connection_changed = Signal(bool)
    connected = True


class CompletionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = QApplication.instance() or QApplication([])

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.activate = Mock()
        self.view = CompletionWidget(Path(folder.name), self.activate)
        self.addCleanup(self.view.deleteLater)
        self.addCleanup(self.view.stop)
        self.row = Session("local", "1", "电脑", "codex", "Codex", "完成通知")
        self.done = replace(self.row, state="done")

    def wait_for(self, condition):
        clock = QElapsedTimer()
        clock.start()
        while not condition() and clock.elapsed() < 2000:
            QTest.qWait(10)
        self.assertTrue(condition())

    def send(self, *rows):
        self.view.received(({r.key: r for r in rows}, False))

    def paint_lines(self, row, private=False):
        self.view.current = row
        self.view.content["private"] = private
        self.view.design_changed()
        self.view.reposition()
        self.view.phase = 1.
        # Qt offscreen can have no installed fonts. Check the lines passed to the real painter.
        with patch("rabiroute_tray.completion_widget.widget_text", wraps=widget_text) as draw:
            self.view.grab()
        return [call.args for call in draw.call_args_list]

    def test_computer_above_task_and_private_mode(self):
        row = replace(self.done, device="工作站 1", title="双屏回归测试")
        computer, task = self.paint_lines(row)
        self.assertEqual((computer[2], task[2]), (row.device, row.title))
        self.assertLess(computer[1].bottom(), task[1].top())
        self.assertIn(row.device, self.view.accessibleName())
        self.assertIn(row.title, self.view.accessibleName())
        private = self.paint_lines(row, private=True)
        self.assertEqual([line[2] for line in private], ["任务已完成"])
        self.assertEqual(self.view.accessibleName(), "任务已完成")

    def test_long_computer_fits_bounded_width(self):
        self.paint_lines(replace(self.done, title="短"))
        normal = self.view.width()
        self.paint_lines(replace(self.done, title="短", device="工作站" * 24))
        self.assertGreater(self.view.width(), normal)
        self.assertLessEqual(self.view.width(), 404)

    def test_pause_only_gates_next_notification(self):
        other = replace(self.row, thread="2")
        changes = []
        self.view.busy_changed.connect(changes.append)
        self.view.paused = True
        self.send(self.row, other)
        self.assertFalse(self.view.busy)
        self.send(self.done, replace(other, state="done"))
        self.assertTrue(self.view.busy)
        self.assertEqual(changes, [True])
        self.assertIsNone(self.view.current)
        self.view.paused = False
        self.wait_for(self.view.hold.isActive)
        self.view.paused = True
        self.assertEqual(self.view.current, self.done)
        self.assertTrue(self.view.hold.isActive())
        self.view.dismiss()
        self.wait_for(lambda: self.view.current is None)
        self.assertTrue(self.view.busy)
        self.view.paused = False
        self.assertEqual(self.view.current.thread, other.thread)
        self.assertTrue(self.view.busy)
        self.view.stop()
        self.assertFalse(self.view.busy)
        self.assertEqual(changes, [True, False])

    def test_only_live_transitions_and_new_turns(self):
        self.send(self.done)
        self.send(replace(self.row, reason="offline"))
        self.send(self.done)
        self.send(self.row)
        self.view.received(({self.row.key: None}, False))
        self.send(self.done)
        self.assertFalse(self.view.isVisible())
        self.send(self.row)
        self.send(replace(self.row, state="waiting"))
        self.view.received(OSError())
        self.assertFalse(self.view.isVisible())
        self.send(self.done)
        self.send(self.done)
        self.assertEqual(self.view.current, self.done)
        self.assertFalse(self.view.queue)
        self.send(self.row)
        self.send(self.done)
        self.assertEqual(len(self.view.queue), 1)
        self.assertFalse(self.view.pending())

    def test_timing_input_and_queue(self):
        changes = []
        self.view.busy_changed.connect(changes.append)
        other = replace(self.row, source="peer", title="跨设备校验")
        self.send(self.row, other)
        self.send(self.done)
        self.wait_for(self.view.hold.isActive)
        self.assertTrue(self.view.windowFlags() & Qt.WindowDoesNotAcceptFocus)
        self.assertFalse(self.view.windowFlags() & Qt.WindowTransparentForInput)
        self.assertTrue(self.view.hold.isActive())
        self.assertEqual(self.view.hold.interval(), 3000)
        self.send(replace(other, state="done"))
        self.assertEqual(len(self.view.queue), 1)
        self.assertEqual(self.view.current, self.done)
        image = self.view.grab().toImage()
        self.assertEqual(image.pixelColor(0, 0).alpha(), 0)
        self.assertGreater(image.pixelColor(40, 28).alpha(), 180)
        QTest.qWait(HOLD_MS - 240)
        self.assertTrue(self.view.isVisible())
        self.wait_for(lambda: self.view.current and self.view.current.key == other.key)
        self.assertEqual(self.view.title, other.title)
        self.wait_for(self.view.hold.isActive)
        QTest.mouseClick(self.view, Qt.LeftButton)
        self.activate.assert_called_once_with(replace(other, state="done"), "open")
        self.wait_for(lambda: not self.view.isVisible())
        self.assertFalse(self.view.hold.isActive())
        self.assertEqual(changes, [True, False])

    def test_completion_independent_of_activity_and_releases_resources(self):
        with tempfile.TemporaryDirectory() as tmp, patch("rabiroute_tray.desktop_widgets.start_qt_task") as start:
            root = Path(tmp)
            (root / "agent-overlay.disabled").touch()
            (root / "agent-questions.disabled").touch()
            (root / "agent-delivery.disabled").touch()
            widgets = DesktopWidgets(root, Mock(), Events())
            self.addCleanup(widgets.stop)
            with patch("rabiroute_tray.completion_widget.CompletionWidget", return_value=self.view):
                widgets.set_available(True)
            self.assertEqual(list(widgets.running), ["agent-completion"])
            self.wait_for(lambda: start.call_count == 1)
            complete = start.call_args.args[1]
            complete(start.return_value, ({self.row.key: self.row}, False))
            widgets.events.agent_directory_changed.emit()
            self.wait_for(lambda: start.call_count == 2)
            complete(start.return_value, ({self.row.key: self.done}, False))
            self.assertTrue(self.view.isVisible())
            (root / "agent-completion.disabled").touch()
            widgets.refresh()
            self.assertFalse(self.view.isVisible())
            self.assertFalse(widgets.running)
            self.assertFalse(self.view.hold.isActive())

    def test_click_during_hold_pins_original_recipient(self):
        self.view.action_path.write_text("compose")
        self.send(self.row)
        self.send(self.done)
        self.wait_for(self.view.hold.isActive)
        QTest.mousePress(self.view, Qt.LeftButton)
        other = replace(self.row, thread="2")
        self.send(other)
        self.send(replace(other, state="done"))
        self.view.dismiss()
        QTest.mouseRelease(self.view, Qt.LeftButton)
        self.activate.assert_called_once_with(self.done, "compose")
        self.wait_for(lambda: self.view.current and self.view.current.thread == "2")

    def test_owner_route(self):
        local = replace(self.row, owner="host", agent_id="local:codex")
        self.assertEqual(session_url(local, "http://localhost", "role"), "codex://threads/1")
        peer = replace(local, source="peer:a", thread="a/b", device_id="peer")
        self.assertEqual(session_url(peer, "http://localhost", "role name"),
                         "http://localhost/#/roles/role%20name/agent-sessions?sessionSource=peer%3Aa&thread=a%2Fb")

    def test_composer_preselect_survives_async_preferences(self):
        from rabiroute_tray.screenshot_composer import ScreenshotComposer
        from rabiroute_tray.manager_client import ManagerClient
        row = replace(self.done, agent_id="worker", owner="instance", instance_id="remote")
        with patch("rabiroute_tray.screenshot_composer.start_qt_task"):
            view = ScreenshotComposer(None, [], manager=Mock(), completion=row)
            self.addCleanup(view.deleteLater)
            self.addCleanup(view.close)
            view._loaded(None, ({"lastTarget": {"kind":"agent", "threadId":"old", "provider":"codex"}},
                                [{"provider":"codex", "label":"Codex"}]))
            self.assertEqual(view.delivery_selection["threadId"], row.thread)
            self.assertEqual(view.delivery_selection["sourceId"], row.source)
            self.assertEqual(view.attachments, ())
            self.assertFalse(view._send_button.isEnabled())
            view._text.setPlainText("continue")
            self.assertTrue(view._send_button.isEnabled())
            self.assertEqual(ManagerClient._thread_endpoint(view.delivery_selection)[1],
                             {"instanceBinding":{"agentId":"worker","instanceId":"remote"}})
            with self.assertRaises(ValueError):
                ManagerClient._thread_endpoint(dict(view.delivery_selection, owner=""))
            endpoint, owner = ManagerClient._thread_endpoint(dict(view.delivery_selection, owner="host",
                deviceId="abc", agentId="local:codex"))
            self.assertEqual(endpoint, "/api/rabilink/peer/http/abc/manager/api/agent/threads")
            self.assertEqual(owner, {"agentTargetId":"local:codex"})
