import os
import tempfile
import unittest
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
from PySide6.QtCore import QPoint, Qt, QTimer
from PySide6.QtTest import QTest
from PySide6.QtWidgets import QApplication

from rabiroute_tray.agent_activity import Session
from rabiroute_tray.delivery_widget import DeliveryWidget


class DeliveryWidgetTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = QApplication.instance() or QApplication([])

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.directory = Path(folder.name)
        motion = patch("rabiroute_tray.delivery_widget.allows_motion", return_value=True)
        self.motion = motion.start()
        self.addCleanup(motion.stop)
        self.activate = Mock()
        self.view = DeliveryWidget(self.directory, self.activate)
        self.addCleanup(self.view.deleteLater)
        self.addCleanup(self.view.stop)
        self.source = Session("local", "work", "开发机", "codex", "Codex", "桌面组件开发")
        self.target = Session("remote", "check", "测试机", "claude-code", "Claude Code", "双屏回归测试")

    def item(self, key="first", text="请复测断开副屏后的浮窗位置"):
        return SimpleNamespace(key=key, source=self.source, target=self.target, text=text)

    def frame(self, elapsed_ms):
        self.view.elapsed_ms = elapsed_ms
        image = self.view.grab().toImage()
        self.assertEqual(image.pixelColor(0, 0).alpha(), 0)
        return image

    @staticmethod
    def opaque(image, x, y=.5):
        return image.pixelColor(round(image.width() * x), round(image.height() * y)).alpha() > 100

    def test_staged_letter_reveals_destination_only_after_sealing_then_recenters(self):
        self.view.enqueue(self.item())
        self.assertTrue(self.view.windowFlags() & Qt.WindowDoesNotAcceptFocus)
        self.assertTrue(self.view.testAttribute(Qt.WA_ShowWithoutActivating))
        # Compact layouts put both endpoints above the wire. Sample the
        # interior of the capsules, away from the wire and the sheet.
        for width, endpoint_y in ((636, .5), (320, .23)):
            self.view.resize(width, 190)
            for ms, left, center, right, paper in (
                (500, False, True, False, False),
                (2600, False, True, False, True),
                (6600, True, False, False, False),
                (8400, True, False, True, False),
                (10250, True, False, True, False),
                (11600, False, True, False, False),
            ):
                with self.subTest(width=width, ms=ms):
                    image = self.frame(ms)
                    self.assertEqual(self.opaque(image, .05, endpoint_y), left)
                    self.assertEqual(self.opaque(image, .5, .44), center)
                    self.assertEqual(self.opaque(image, .95, endpoint_y), right)
                    self.assertEqual(self.opaque(image, .5, .68), paper)
            self.assertNotEqual(self.frame(5700), self.frame(6600))
            self.assertNotEqual(self.frame(8400), self.frame(9500))
        self.view.elapsed_ms = 13000
        self.view.advance()
        self.assertFalse(self.view.isVisible())
        self.assertFalse(self.view.busy)
        self.assertFalse(self.view.accessibleName())

    def test_pause_defers_queued_messages_without_discarding_active_delivery(self):
        changes = []
        self.view.busy_changed.connect(changes.append)
        self.assertFalse(self.view.busy)
        self.view.paused = True
        self.view.enqueue(self.item("first"))
        self.view.enqueue(self.item("second"))
        self.assertTrue(self.view.busy)
        self.assertFalse(self.view.isVisible())
        self.assertIsNone(self.view.current)
        self.view.paused = False
        self.assertEqual(self.view.current.key, "first")
        self.view.paused = True
        self.assertEqual(self.view.current.key, "first")
        self.view.finish()
        self.assertTrue(self.view.busy)
        self.assertIsNone(self.view.current)
        self.view.paused = False
        self.assertEqual(self.view.current.key, "second")
        self.view.finish()
        self.assertFalse(self.view.busy)
        self.assertEqual(changes, [True, False])

    def test_stop_while_paused_releases_the_queue_and_ignores_late_events(self):
        changes = []
        self.view.busy_changed.connect(changes.append)
        self.view.paused = True
        self.view.enqueue(self.item())
        self.view.stop()
        self.view.paused = False
        self.view.enqueue(self.item("late"))
        self.assertFalse(self.view.busy)
        self.assertFalse(self.view.isVisible())
        self.assertEqual(changes, [True, False])

    def test_queue_deduplicates_keys_and_releases_pending_notifications(self):
        for key in ("first", "first", "second", "third", "second"):
            self.view.enqueue(self.item(key))
        self.assertEqual(self.view.current.key, "first")
        self.assertEqual([item.key for item in self.view.queue], ["second", "third"])
        self.view.finish()
        self.assertEqual(self.view.current.key, "second")
        for i in range(50):
            self.view.enqueue(self.item(str(i)))
        self.assertEqual(self.view.current.key, "second")
        self.assertEqual(len(self.view.queue), 32)
        self.view.stop()
        self.assertFalse(self.view.isVisible())
        self.assertIsNone(self.view.current)
        self.assertFalse(self.view.queue)
        self.assertFalse(any(timer.isActive() for timer in self.view.findChildren(QTimer)))
        self.activate.assert_not_called()

    def test_click_uses_displayed_recipient_even_when_a_new_delivery_arrives(self):
        self.view.enqueue(self.item())
        self.frame(11600)
        point = self.view.rect().center()
        QTest.mousePress(self.view, Qt.LeftButton, pos=point)
        other = self.item("second")
        other.target = replace(self.target, thread="another")
        self.view.enqueue(other)
        QTest.mouseRelease(self.view, Qt.LeftButton, pos=point)
        self.activate.assert_called_once_with(self.target, "open")

    def test_drag_saves_its_own_position_without_opening_session(self):
        self.view.enqueue(self.item())
        self.frame(11600)
        point = self.view.rect().center()
        QTest.mousePress(self.view, Qt.LeftButton, pos=point)
        QTest.mouseMove(self.view, point + QPoint(0, 60))
        QTest.mouseRelease(self.view, Qt.LeftButton, pos=point)
        self.activate.assert_not_called()
        self.assertTrue((self.directory / "agent-delivery-position.json").is_file())
        self.assertFalse(self.view.placement.moving)

    def test_unresolved_recipient_is_displayed_but_cannot_open_another_task(self):
        item = self.item()
        item.target = replace(self.target, source="")
        self.view.enqueue(item)
        self.frame(11600)
        self.assertEqual(self.view.cursor().shape(), Qt.OpenHandCursor)
        QTest.mouseClick(self.view, Qt.LeftButton, pos=self.view.rect().center())
        self.activate.assert_not_called()
        self.assertIs(self.view.current, item)
        self.assertTrue(self.view.timer.isActive())

    def test_privacy_change_hides_both_sessions_and_body_in_place(self):
        item = self.item()
        self.view.enqueue(item)
        public = self.frame(2600)
        labels = (item.source.device, item.source.title, item.target.device, item.target.title, item.text)
        for label in labels:
            self.assertIn(label, self.view.accessibleName())
        self.view.content = {"private": True, "hold": 3}
        self.view.design_changed()
        self.assertNotEqual(self.frame(2600), public)
        for label in labels:
            self.assertNotIn(label, self.view.accessibleName())
        self.assertEqual(self.view.current, item)

    def test_long_text_and_live_theme_change_preserve_notification(self):
        item = self.item(text="第一行\n第二行\x00\t\u202e" + "跨屏复测" * 500)
        item.source = replace(self.source, title="长标题" * 100)
        self.view.enqueue(item)
        self.assertNotIn("\x00", self.view.accessibleName())
        self.assertNotIn("\u202e", self.view.accessibleName())
        self.assertIn("第一行 第二行", self.view.accessibleName())
        size = self.view.size()
        frames = []
        for background in ("#152433", "#fafdfd"):
            style = dict(theme="custom", background=background, accent="#147e7a")
            self.view.apply_record(dict(anchor=1, placement=1, pack=dict(style=style, content={})))
            frames.append(self.frame(2600))
            self.assertEqual(self.view.size(), size)
            self.assertEqual(self.view.current, item)
        self.assertNotEqual(*frames)

    def test_reduced_motion_shows_both_endpoints_and_message_without_animation(self):
        self.motion.return_value = False
        self.view.content = {"hold": 5}
        self.view.enqueue(self.item())
        self.assertTrue(self.view.isVisible())
        self.assertEqual(self.view.timer.interval(), 5000)
        for width in (636, 320):
            self.view.resize(width, 190)
            image = self.frame(0)
            self.assertEqual(image, self.frame(2400))
            self.assertTrue(self.opaque(image, .35, .2))
            self.assertTrue(self.opaque(image, .65, .2))
            self.assertTrue(self.opaque(image, .5, .65))
        self.view.elapsed_ms = 0
        QTest.mouseClick(self.view, Qt.LeftButton, pos=self.view.rect().center())
        self.activate.assert_called_once_with(self.target, "open")
