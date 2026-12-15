import os
import tempfile
import unittest
from pathlib import Path

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
from PySide6.QtCore import QPoint, QRect, QSize
from PySide6.QtWidgets import QApplication

from rabiroute_tray.widget_position import Placement, anchored_rect, nearest_anchor, offset_for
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

    def test_drag_threshold_stabilizes_each_axis_independently(self):
        area = QRect(-1000, 40, 1000, 800)
        rect = QRect(-848, 492, 400, 200)  # 2 px beyond both seams
        self.assertEqual(nearest_anchor(rect, area), 7)
        self.assertEqual(nearest_anchor(rect, area, 3), 3)
        self.assertEqual(nearest_anchor(rect.translated(10, 0), area, 3), 4)
        self.assertEqual(nearest_anchor(rect.translated(0, 10), area, 3), 6)
        self.assertEqual(nearest_anchor(rect.translated(10, 10), area, 3), 7)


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

    def test_all_motion_frames_preserve_the_same_point_on_both_axes(self):
        view = self.surface("agent-overlay")
        for index in range(9):
            with self.subTest(anchor=index):
                view.placement.saved = Placement("", "", index, 0, 0)
                motion = view.placement.motion(2)
                col, row = index % 3, index // 3
                self.assertEqual(motion.offset(12), QPoint(12 * (col-1), 12 * (row-1)))
                self.assertEqual(motion.row_distance(row * 2, 5), 0)
                for bounds, w, h in ((QRect(0, 0, 350, 252), 142, 50),
                                     (QRect(6, 6, 271, 46), 48, 24)):
                    for k in (0., .25, .75, 1., .5):
                        frame = motion.frame(bounds, w, h, k)
                        self.assertAlmostEqual(frame.width(), w + (bounds.width()-w) * k)
                        self.assertAlmostEqual(frame.height(), h + (bounds.height()-h) * k)
                        self.assertAlmostEqual(frame.x() + frame.width() * col / 2,
                                               bounds.x() + bounds.width() * col / 2)
                        self.assertAlmostEqual(frame.y() + frame.height() * row / 2,
                                               bounds.y() + bounds.height() * row / 2)

    def test_overlay_reverses_from_its_current_frame_and_returns_to_strip(self):
        from rabiroute_tray.agent_overlay import AgentOverlay
        view = AgentOverlay(self.directory)
        self.addCleanup(view.stop)
        view.resize(350, 252)
        view.expanded = True
        view.opened = 10.
        self.assertEqual(view.fold_frame(0).toRect(), QRect(208, 0, 142, 50))
        view.placement.saved = Placement("", "", 6, 0, 0)
        current = view.fold_frame(view.fold_progress(10.08))
        view.closing = 10.08
        self.assertEqual(view.fold_frame(view.fold_progress(10.08)), current)
        self.assertEqual(view.fold_frame(view.fold_progress(10.3)).toRect(), QRect(0, 202, 142, 50))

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

    def test_bottom_strip_stays_put_and_the_visible_rows_and_controls_are_clickable(self):
        from PySide6.QtCore import Qt
        from PySide6.QtTest import QTest
        from rabiroute_tray.agent_overlay import AgentOverlay
        from rabiroute_tray.agent_activity import Session
        import time

        for index in (6, 7, 8):
            with self.subTest(anchor=index):
                opened = []
                view = AgentOverlay(self.directory / str(index), lambda row, _: opened.append(row.key))
                self.addCleanup(view.stop)
                view.placement.saved = Placement(self.app.primaryScreen().name(), "", index, 0, -30)
                rows = [Session("a", str(i), "PC", "codex", "Codex", str(i),
                                "done" if i == 3 else "running") for i in range(4)]
                view.received(({r.key: r for r in rows}, False))
                bottom = view.geometry().bottom()
                QTest.mouseClick(view, Qt.LeftButton, pos=view.rect().center())
                view.opened = time.monotonic() - 1
                self.assertEqual(view.geometry().bottom(), bottom)
                self.assertTrue(view.summary.bottom() < view.list_rect.top() < view.strip.top())
                self.assertTrue(view.strip.contains(view.toggle.center()))
                self.assertTrue(view.strip.contains(view.erase.center()))
                self.assertTrue(view.summary.contains(view.grip.center()))
                self.assertEqual(view.grip.left() == 0, index == 8)
                for j in (0, 3):
                    QTest.mouseClick(view, Qt.LeftButton, pos=QPoint(57, 37 + 54*j + 25))
                self.assertEqual(opened, [rows[0].key, rows[3].key])
                QTest.mouseClick(view, Qt.LeftButton, pos=view.erase.center())
                view.settle_rows()
                self.assertEqual(view.done, 0)
                self.assertEqual(view.geometry().bottom(), bottom)
                grip = view.grip.center()
                QTest.mousePress(view, Qt.LeftButton, pos=grip)
                QTest.mouseMove(view, grip + QPoint(0, 54))
                QTest.mouseRelease(view, Qt.LeftButton, pos=view.grip.center())
                self.assertEqual(view.visible_rows, 2)
                self.assertEqual(view.placement.saved.anchor, index)
                self.assertEqual(view.geometry().bottom(), bottom)
                QTest.mouseClick(view, Qt.LeftButton, pos=view.toggle.center())
                self.assertTrue(view.closing)
                deadline = time.monotonic() + 1.
                while view.expanded and time.monotonic() < deadline:
                    QTest.qWait(15)
                self.assertFalse(view.expanded)
                self.assertEqual(view.geometry().bottom(), bottom)

    def test_bottom_strip_limits_rows_to_the_space_above_it(self):
        from rabiroute_tray.agent_overlay import AgentOverlay
        from rabiroute_tray.agent_activity import Session
        view = AgentOverlay(self.directory)
        self.addCleanup(view.stop)
        view.placement.saved = Placement(self.app.primaryScreen().name(), "", 7, 0, -104)
        view.activity.row_limit = 100
        rows = [Session("pc", str(i), "PC", "codex", "Codex", str(i)) for i in range(100)]
        view.expanded = True
        view.received(({r.key: r for r in rows}, False))
        self.assertEqual(view.geometry().bottom(), self.area.bottom() - 104)
        self.assertEqual(view.visible_rows, (self.area.height() - 104 - 90) // 54)
        self.assertGreaterEqual(view.y(), self.area.top())

    def test_expanded_drag_reflows_before_release_and_commits_the_preview(self):
        from PySide6.QtCore import Qt
        from PySide6.QtTest import QTest
        from unittest.mock import Mock
        from rabiroute_tray.agent_overlay import AgentOverlay
        from rabiroute_tray.agent_activity import Session

        activate = Mock()
        view = AgentOverlay(self.directory, activate)
        self.addCleanup(view.stop)
        view.expanded = True
        row = Session("pc", "id", "PC", "codex", "Codex", "Test")
        view.received(({row.key: row}, False))
        view.move(self.area.topLeft() + QPoint(15, 15))
        view.save_position(view.geometry().center())
        original = view.placement.path.read_bytes()
        size = view.size()
        grab = QPoint(45, 26)
        QTest.mousePress(view, Qt.LeftButton, pos=grab)
        travel = self.area.height() - size.height()
        seam = (travel + travel // 2) // 2
        right = self.area.width() - size.width() - 15
        for x, y, index in ((15, seam - 12, 3), (15, seam + 12, 6),
                            (right, seam + 12, 8), (right, seam - 12, 5),
                            (right, seam + 12, 8), (right, seam - 1, 8)):
            target = self.area.topLeft() + QPoint(x, y)
            QTest.mouseMove(view, view.mapFromGlobal(target + grab))
            self.assertEqual(view.geometry(), QRect(target, size))
            self.assertEqual(view.placement.guide.anchor, index)
            self.assertEqual(view.placement.anchor, index)
            self.assertEqual(view.strip.y() > view.list_rect.y(), index >= 6)
            self.assertEqual(view.grip.left() == 0, index % 3 == 2)
            self.assertEqual(view.row_at(view.list_rect.center()), row)
            self.assertEqual(view.placement.path.read_bytes(), original)
        QTest.mouseRelease(view, Qt.LeftButton, pos=grab)
        self.assertTrue(view.expanded and view.opens_up)
        self.assertIsNone(view.placement.preview)
        self.assertEqual(Placement.read(view.placement.path).anchor, 8)
        self.assertEqual(view.pos(), target)
        activate.assert_not_called()

    def test_cancelling_a_drag_drops_the_live_anchor(self):
        from rabiroute_tray.agent_overlay import AgentOverlay
        view = AgentOverlay(self.directory)
        self.addCleanup(view.stop)
        view.expanded = True
        view.received(({}, False))
        dest = self.area.bottomRight() - view.rect().bottomRight()
        view.drag_to(dest, dest)
        self.assertTrue(view.opens_up and view.grip_left)
        view.placement.cancel()
        self.assertFalse(view.opens_up or view.grip_left)
        self.assertIsNone(view.placement.anchor)
        self.assertFalse(view.placement.path.exists())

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
