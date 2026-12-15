import os
import tempfile
import unittest
from pathlib import Path

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
from PySide6.QtCore import QPoint, QRect, QSize
from PySide6.QtWidgets import QApplication

from rabiroute_tray.widget_position import anchored_rect, nearest_anchor, offset_for
from rabiroute_tray.widget_style import DesktopSurface


class AnchorTests(unittest.TestCase):
    def test_nine_matching_points_preserve_offset_when_screen_and_widget_change(self):
        # The first display is left of and above the primary. The second has
        # a different resolution and a taskbar along its top edge.
        old = QRect(-1920, -1080, 1920, 1040)
        new = QRect(1280, 48, 1440, 900)
        for row, dy in enumerate((24, -14, -28)):
            for col, dx in enumerate((18, 12, -32)):
                anchor = 3 * row + col
                with self.subTest(anchor=anchor):
                    initial = QRect(old.x() + col * 800 + dx, old.y() + row * 470 + dy, 320, 100)
                    self.assertEqual(nearest_anchor(initial, old), anchor)
                    offset = offset_for(initial, old, anchor)
                    self.assertEqual(offset, QPoint(dx, dy))
                    self.assertEqual(anchored_rect(initial.size(), old, anchor, offset), initial)
                    expected = QRect(new.x() + col * 510 + dx, new.y() + row * 280 + dy, 420, 340)
                    self.assertEqual(anchored_rect(expected.size(), new, anchor, offset), expected)

    def test_nearest_compares_matching_edges_not_just_the_widget_center(self):
        area = QRect(-1000, 0, 1000, 800)
        # Horizontal travel is 600. At 120 the left edge is 120 from the
        # work area edge, while the two centers are 180 apart.
        for x, expected in ((120, 0), (180, 1), (420, 1), (480, 2)):
            with self.subTest(x=x):
                self.assertEqual(nearest_anchor(QRect(area.x() + x, 20, 400, 100), area), expected)

    def test_work_area_clamps_all_edges_without_resizing(self):
        area = QRect(-1024, 42, 1024, 700)
        size = QSize(300, 180)
        for x, left in ((-1200, -1024), (1200, -300)):
            for y, top in ((-900, 42), (900, 562)):
                with self.subTest(x=x, y=y):
                    actual = anchored_rect(size, area, 4, QPoint(x, y))
                    self.assertEqual(actual, QRect(QPoint(left, top), size))


class WidgetPositionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = QApplication.instance() or QApplication([])

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.directory = Path(folder.name)
        self.area = self.app.primaryScreen().availableGeometry()

    def surface(self, key):
        widget = DesktopSurface()
        self.addCleanup(widget.deleteLater)
        self.addCleanup(widget.close)
        widget.configure_position(self.directory, key)
        return widget

    def test_each_widget_restores_its_own_anchor_after_recreation(self):
        area = self.area
        targets = {
            "agent-overlay": QRect(area.x() + 12, area.y() + 18, 160, 56),
            "agent-questions": QRect(area.right() - 178, area.bottom() - 69, 160, 56),
            "agent-completion": QRect(area.right() - 185, area.y() + 26, 160, 56),
        }
        for key, rect in targets.items():
            view = self.surface(key)
            view.setGeometry(rect)
            view.save_position(rect.center())
            view.close()
            self.assertTrue((self.directory / (key + "-position.json")).is_file())
        for key, initial in targets.items():
            with self.subTest(widget=key):
                restored = self.surface(key)
                restored.set_placed_geometry(QRect(area.center(), QSize(210, 96)))
                expected = QRect(initial.topLeft(), QSize(210, 96))
                if key == "agent-questions":
                    expected.moveBottomRight(initial.bottomRight())
                elif key == "agent-completion":
                    expected.moveTopRight(initial.topRight())
                self.assertEqual(restored.geometry(), expected)

    def test_only_the_guide_waits_for_a_frame_and_uses_the_last_move(self):
        view = self.surface("agent-overlay")
        view.resize(150, 60)
        view.show()
        start = self.area.topLeft() + QPoint(20, 40)
        view.drag_to(start, start)
        guide = view.placement.guide
        for dx in range(1, 36):
            pos = start + QPoint(dx, 0)
            view.drag_to(pos, pos)
            self.assertEqual(view.pos(), pos)
        self.assertTrue(guide.frame.isActive())
        self.assertEqual(guide.target.topLeft(), start - self.area.topLeft())
        guide.frame.stop()
        guide.flush()
        self.assertEqual(guide.target.topLeft(), pos - self.area.topLeft())
        self.assertLess(guide.previous.boundingRect().width(), self.area.width())
        self.assertLess(guide.previous.boundingRect().height(), self.area.height())

        # Releasing before the next paint must persist the actual view position.
        final = pos + QPoint(5, 0)
        view.drag_to(final, final)
        view.save_position(final)
        self.assertFalse(guide.frame.isActive())
        restored = self.surface("agent-overlay")
        restored.set_placed_geometry(QRect(self.area.center(), view.size()))
        self.assertEqual(restored.pos(), final)

    def test_invalid_position_uses_the_widget_default(self):
        key = "agent-questions"
        (self.directory / (key + "-position.json")).write_text("{", encoding="utf-8")
        view = self.surface(key)
        default = QRect(self.area.topLeft() + QPoint(21, 31), QSize(170, 84))
        view.set_placed_geometry(default)
        self.assertEqual(view.geometry(), default)

class DragTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = QApplication.instance() or QApplication([])

    def drag(self, view, handle, destination):
        from PySide6.QtGui import QMouseEvent
        from PySide6.QtCore import Qt, QEvent
        button = Qt.LeftButton
        origin = handle.rect().center()
        grab_offset = handle.mapToGlobal(origin) - view.pos()
        def send(kind, global_point, change, buttons):
            event = QMouseEvent(kind, handle.mapFromGlobal(global_point).toPointF(), global_point.toPointF(),
                                change, buttons, Qt.NoModifier)
            QApplication.sendEvent(handle, event)
        send(QEvent.MouseButtonPress, handle.mapToGlobal(origin), button, button)
        end = destination + grab_offset
        send(QEvent.MouseMove, end, Qt.NoButton, button)
        self.assertTrue(view.placement.moving)
        self.assertTrue(view.placement.guide.isVisible())
        self.assertEqual(view.placement.guide.anchor, 0)
        send(QEvent.MouseButtonRelease, end, button, Qt.NoButton)
        self.assertEqual(view.pos(), destination)
        self.assertFalse(view.placement.moving)
        self.assertTrue(view.placement.path.exists())

    def test_drag_on_question_heading_keeps_answer(self):
        from PySide6.QtTest import QTest
        from rabiroute_tray.agent_questions import Inbox, Question, Request
        from rabiroute_tray.question_widget import QuestionWidget
        with tempfile.TemporaryDirectory() as tmp:
            view = QuestionWidget(Inbox(Path(tmp), {}))
            self.addCleanup(view.deleteLater)
            self.addCleanup(view.stop)
            q = Question("Which device?", ("A", "B"))
            view.refresh("codex", [Request("codex", "id", "Session", "question", (q,))])
            view.controls[0][0][1].click()
            QTest.qWait(300)
            dest = view.screen().availableGeometry().topLeft() + QPoint(15, 16)
            self.drag(view, view.session, dest)
            self.assertEqual(view.answers(), [["B"]])

    def test_completion_drag_does_not_activate_and_restarts_hold(self):
        from PySide6.QtTest import QTest
        from rabiroute_tray.completion_widget import CompletionWidget
        from rabiroute_tray.agent_activity import Session
        from unittest.mock import Mock
        with tempfile.TemporaryDirectory() as tmp:
            activate = Mock()
            view = CompletionWidget(Path(tmp), activate)
            self.addCleanup(view.deleteLater)
            self.addCleanup(view.stop)
            view.queue.append(Session("source", "id", "PC", "codex", "Codex", "Done"))
            view.present()
            view.motion.setCurrentTime(view.motion.duration())
            QTest.qWait(30)
            dest = view.screen().availableGeometry().topLeft() + QPoint(18, 12)
            self.drag(view, view, dest)
            activate.assert_not_called()
            self.assertTrue(view.hold.isActive())
            self.assertEqual(view.hold.interval(), 3000)
