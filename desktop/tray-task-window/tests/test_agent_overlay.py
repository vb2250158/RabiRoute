import json
import os
import tempfile
import time
import unittest
from dataclasses import replace
from pathlib import Path
from unittest.mock import patch

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
from PySide6.QtCore import QPoint, Qt
from PySide6.QtTest import QTest
from PySide6.QtWidgets import QApplication

from rabiroute_tray.agent_activity import Activity, Session, snapshot
from rabiroute_tray.agent_overlay import AgentOverlay, remaining_fraction
from rabiroute_tray.theme import apply_rabi_application_theme


def wait_for(predicate, timeout_ms):
    deadline = time.monotonic() + timeout_ms / 1000
    while not predicate() and time.monotonic() < deadline:
        QTest.qWait(15)
    return predicate()


def sample():
    rows = [Session("a", "1", "工作站", "codex", "Codex", "优化工作台加载速度"),
            Session("a", "2", "工作站", "codex", "Codex", "整理本周版本记录"),
            Session("b", "1", "笔记本", "claude-code", "Claude Code", "检查多设备同步", "waiting"),
            Session("c", "3", "笔记本", "dsh", "DSH", "生成设计预览", "done")]
    return {r.key: r for r in rows}


class TestActivity(unittest.TestCase):
    def test_owner_paging_and_transitions(self):
        def request(url):
            self.assertNotIn("/read", url)
            if "?q=" in url:
                if "q=1" in url:
                    raise OSError()
                return dict(data=dict(threads=[dict(sourceId="a", sourceState="ready", id="2", state="idle")]))
            page = int(url.split("offset=")[-1])
            return dict(data=dict(sources=[dict(sourceId=s, state="ready") for s in "abc"],
                                  threads=[dict(state="running", provider="codex", id="1", sourceId="ac"[page])],
                                  nextOffset=1 if not page else None, ready=True, peerReady=True, complete=False))
        rows, partial = snapshot(request, list(sample().values())[:3])
        self.assertTrue(partial)
        self.assertEqual([r.state for r in rows.values()], ["running", "running", "done", "waiting"])

    def test_complete_activity_dismisses_unreported_and_archived_without_finishing(self):
        source = dict(sourceId="a", deviceId="pc", state="ready", activityComplete=True, complete=False)
        def request(url):
            threads = [] if "?q=" in url else [dict(id="1", sourceId="a")]
            return dict(data=dict(threads=threads, sources=[source], nextOffset=None, ready=True, peerReady=True))

        with tempfile.TemporaryDirectory() as root:
            f = Path(root) / "activity.json"
            a = Activity(f)
            a.apply((sample(), False))
            self.assertFalse(a.apply(snapshot(request, a.pending())))
            self.assertEqual(set(Activity(f).rows), {("b", "1"), ("c", "3")})
            self.assertEqual(a.rows["b", "1"].state, "waiting")
            self.assertEqual(a.rows["c", "3"].state, "done")
            # A new turn on the same task must immediately show up again.
            item = dict(id="2", sourceId="a", provider="codex", state="running")
            page = dict(data=dict(threads=[item], sources=[source], nextOffset=None, ready=True, peerReady=True))
            a.apply(snapshot(lambda _: page, a.pending()))
            self.assertEqual(a.rows["a", "2"].state, "running")
            item["state"] = "idle"
            self.assertEqual(a.apply(snapshot(lambda _: page, a.pending())), {("a", "2")})

    def test_partial_or_disconnected_source_cannot_retire_tasks(self):
        for state, complete, ready, peer_ready in [
                ("ready", False, True, True), ("offline", True, True, True), ("unavailable", True, True, True),
                ("ready", True, False, True), ("ready", True, True, False)]:
            source = dict(sourceId="a", deviceId="pc", state=state, activityComplete=complete)
            page = dict(data=dict(threads=[dict(id="1", sourceId="a")], sources=[source],
                                  nextOffset=None, ready=ready, peerReady=peer_ready))
            rows, partial = snapshot(lambda _: page, list(sample().values())[:2])
            self.assertTrue(partial)
            self.assertEqual([r.state for r in rows.values()], ["running", "running"])

    def test_event_during_read_reloads_once_and_updates_counts(self):
        app = QApplication.instance() or QApplication([])
        with tempfile.TemporaryDirectory() as root, patch("rabiroute_tray.agent_overlay.start_qt_task") as start:
            view = AgentOverlay(Path(root), None)
            self.addCleanup(view.stop)
            view.connected = True
            view.invalidate()
            view.invalidate()
            QTest.qWait(80)
            self.assertEqual(start.call_count, 1)
            view.received(None, (sample(), False))
            QTest.qWait(100)
            self.assertEqual(start.call_count, 2)
            view.received(None, ({("a", "1"): None, ("a", "2"): replace(sample()["a", "2"], state="done")}, False))
            self.assertEqual((view.running, view.done), (0, 2))
            self.assertEqual(view.flash, {("a", "2")})
            view.stop()

    def test_sync_warning_tracks_visible_tasks_and_clears_on_recovery(self):
        app = QApplication.instance() or QApplication([])
        with tempfile.TemporaryDirectory() as root, patch("rabiroute_tray.agent_overlay.start_qt_task"):
            view = AgentOverlay(Path(root), None)
            self.addCleanup(view.stop)
            source = dict(sourceId="a", state="ready", activityComplete=True, label="Codex")
            page = dict(ready=True, peerReady=True, nextOffset=None,
                        sources=[source, dict(sourceId="b", state="offline"),
                                 dict(sourceId="c", state="unavailable"),
                                 dict(sourceId="d", state="ready", activityComplete=False, threadCount=42)],
                        threads=[dict(id="1", sourceId="a", provider="codex", computer="工作站", state="running")])

            def publish():
                view.received(None, snapshot(lambda _: dict(data=page), view.activity.pending()))

            publish()
            self.assertFalse(view.activity.partial)
            self.assertIn("1 个离线", view.sync_tip())
            self.assertIn("1 个暂不可用", view.sync_tip())
            self.assertIn("1 个运行状态不完整", view.sync_tip())
            self.assertEqual(view.running, 1)
            source["state"] = "offline"
            publish()
            self.assertTrue(view.activity.partial)
            self.assertEqual(view.note, "1 项沿用上次状态")
            self.assertIn("工作站 · Codex · 设备离线", view.sync_tip())
            self.assertEqual(view.done, 0)
            source["state"] = "ready"
            publish()
            self.assertFalse(view.activity.partial)
            self.assertNotIn("工作站", view.sync_tip())
            page["peerReady"] = False
            publish()
            self.assertTrue(view.activity.partial)
            self.assertEqual(view.note, "设备目录同步中")
            view.stop()

    def test_reconnect_clear_restart(self):
        with tempfile.TemporaryDirectory() as root:
            f = Path(root) / "activity.json"
            a = Activity(f)
            a.apply((sample(), False))
            self.assertFalse(a.apply(OSError()))
            self.assertTrue(a.error)
            self.assertEqual(a.rows, sample())
            change = sample()
            change["a", "2"] = replace(change["a", "2"], state="done")
            self.assertEqual(a.apply((change, False)), {("a", "2")})
            self.assertFalse(a.apply((change, False)))
            a = Activity(f)
            self.assertEqual(len(a.pending()), 2)
            a.apply((sample(), False))
            self.assertEqual(len(a.pending()), 3)
            a.clear_done()
            self.assertEqual(len(Activity(f).rows), 3)

    def test_retention_across_restart_and_new_turn(self):
        with tempfile.TemporaryDirectory() as root, patch("rabiroute_tray.agent_activity.time.time") as now:
            f = Path(root) / "activity.json"
            now.return_value = 1000.
            first = Activity(f)
            first.apply((sample(), False))
            now.return_value = 1090.
            first.apply((sample(), False))
            later = replace(sample()["a", "2"], state="done")
            first.apply(({later.key: later}, False))
            resumed = Activity(f)
            now.return_value = 1179.
            self.assertFalse(resumed.clear_done(180))
            now.return_value = 1180.
            self.assertFalse(resumed.clear_done(0))
            self.assertEqual(resumed.clear_done(180), {("c", "3")})
            self.assertEqual(len(Activity(f).rows), 3)
            resumed.apply(({later.key: replace(later, state="running")}, False))
            now.return_value = 1300.
            self.assertFalse(resumed.clear_done(180))
            resumed.apply(({later.key: later}, False))
            self.assertEqual(resumed.rows[later.key].completed_at, 1300.)
            self.assertEqual(resumed.clear_done(), {later.key})
            self.assertEqual({r.state for r in resumed.rows.values()}, {"waiting", "running"})

    def test_legacy_done_rows_get_one_interval(self):
        with tempfile.TemporaryDirectory() as root, patch("rabiroute_tray.agent_activity.time.time") as now:
            f = Path(root) / "activity.json"
            f.write_text(json.dumps({"rows": [dict(source="pc", thread="1", device="pc", provider="codex",
                                                   label="Codex", title="Test", state="done")]}), encoding="utf-8")
            now.return_value = 1000.
            self.assertFalse(Activity(f).clear_done(180))
            now.return_value = 1180.
            self.assertEqual(Activity(f).clear_done(180), {("pc", "1")})

    def test_live_retention_and_animation(self):
        app = QApplication.instance() or QApplication([])
        with tempfile.TemporaryDirectory() as root, patch("rabiroute_tray.agent_overlay.start_qt_task"):
            view = AgentOverlay(Path(root), None)
            self.addCleanup(view.stop)
            view.received(None, (sample(), False))
            self.assertEqual(view.retention, 180)
            self.assertTrue(view.expiry.isActive())
            view.retention_path.write_text("0", encoding="utf-8")
            view.read_preferences()
            self.assertFalse(view.expiry.isActive())
            QTest.mouseClick(view, Qt.LeftButton, pos=QPoint(30, 24))
            QTest.qWait(1050)
            self.assertEqual(view.done, 1)
            recent = replace(sample()["a", "2"], state="done")
            view.received(None, ({recent.key: recent}, False))
            view.retention_path.write_text("1", encoding="utf-8")
            view.read_preferences()
            self.assertEqual(view.removing, {("c", "3")})
            self.assertTrue(wait_for(lambda: not view.erasing, 900))
            self.assertEqual(view.done, 1)
            self.assertIn(recent.key, view.activity.rows)
            self.assertTrue(wait_for(lambda: recent.key not in view.activity.rows and not view.erasing, 2500))
            self.assertEqual((view.done, view.running), (0, 1))
            self.assertEqual(len(Activity(view.activity.file).pending()), 2)
            self.assertFalse(view.expiry.isActive())
            view.stop()

    def test_corner_resize_survives_refresh_collapse_and_restart(self):
        app = QApplication.instance() or QApplication([])
        with tempfile.TemporaryDirectory() as root, patch("rabiroute_tray.agent_overlay.start_qt_task"):
            view = AgentOverlay(Path(root), None)
            self.addCleanup(view.stop)
            view.activity.position = [400, 20]
            view.expanded = True
            view.received(None, (sample(), False))
            anchor = view.pos()
            grip = view.grip.center()
            QTest.mouseMove(view, grip)
            self.assertEqual(view.cursor().shape(), Qt.SizeFDiagCursor)
            QTest.mousePress(view, Qt.LeftButton, pos=grip)
            QTest.mouseMove(view, grip + QPoint(90, -108))
            view.received(None, (sample(), False))
            self.assertEqual((view.width(), view.height(), view.visible_rows), (440, 198, 2))
            QTest.mouseRelease(view, Qt.LeftButton, pos=view.grip.center())
            self.assertEqual(view.pos(), anchor)
            saved = Activity(view.activity.file)
            self.assertEqual((saved.width, saved.row_limit), (440, 2))
            self.assertEqual(saved.position, [view.geometry().right(), view.y()])
            view.finish_collapse()
            self.assertEqual(view.width(), 142)
            self.assertTrue(view.grip.isEmpty())
            QTest.mouseClick(view, Qt.LeftButton, pos=QPoint(30, 24))
            self.assertEqual((view.width(), view.height()), (440, 198))
            QTest.mousePress(view, Qt.LeftButton, pos=view.grip.center())
            QTest.mouseMove(view, QPoint(25, 20))
            QTest.mouseRelease(view, Qt.LeftButton, pos=view.grip.center())
            self.assertEqual((view.width(), view.height()), (300, 144))
            self.assertTrue(view.expanded)
            self.assertEqual(view.done, 1)

    def test_countdown_tracks_completion_and_only_animates_when_visible(self):
        app = QApplication.instance() or QApplication([])
        row = replace(sample()["c", "3"], completed_at=100.)
        self.assertEqual([remaining_fraction(row, 180, t) for t in (99, 190, 281)], [1., .5, 0.])
        self.assertIsNone(remaining_fraction(row, 0, 110))
        self.assertIsNone(remaining_fraction(replace(row, state="running"), 180, 110))
        with tempfile.TemporaryDirectory() as root, patch("rabiroute_tray.agent_overlay.start_qt_task"):
            view = AgentOverlay(Path(root), None)
            self.addCleanup(view.stop)
            view.received(None, ({row.key: row}, False))
            self.assertFalse(view.clock.isActive())
            view.expanded = True
            view.arrange()
            self.assertTrue(view.clock.isActive())
            self.assertEqual(view.clock.interval(), 1000)
            view.retention_path.write_text("0", encoding="utf-8")
            view.read_preferences()
            view.grab()
            self.assertFalse(view.clock.isActive())
            self.assertEqual(view.done, 1)

    def test_window(self):
        app = QApplication.instance() or QApplication([])
        with tempfile.TemporaryDirectory() as root, patch("rabiroute_tray.agent_overlay.start_qt_task"):
            view = AgentOverlay(Path(root), None)
            self.addCleanup(view.stop)
            view.received(None, (sample(), False))
            self.assertTrue(view.windowFlags() & Qt.WindowStaysOnTopHint)
            self.assertTrue(view.windowFlags() & Qt.WindowDoesNotAcceptFocus)
            QTest.mouseClick(view, Qt.LeftButton, pos=QPoint(30, 24))
            self.assertTrue(view.expanded)
            QTest.qWait(510)
            QTest.mouseMove(view, QPoint(view.width()-33, 79))
            self.assertIn("运行中", view.toolTip())
            QTest.mouseMove(view, QPoint(view.width()-33, 187))
            self.assertIn("等待输入", view.toolTip())
            for theme in ("light", "dark"):
                apply_rabi_application_theme(app, theme)
                frame = view.grab().toImage()
                self.assertFalse(frame.isNull())
                self.assertEqual(frame.pixelColor(5, 60).alpha(), 0)
                self.assertEqual(frame.pixelColor(280, 105).alpha(), 0)
                for x, y in ((130, 27), (270, 74), (270, 128), (223, 282)):
                    self.assertTrue(155 < frame.pixelColor(x, y).alpha() < 252)
            change = sample()
            change["a", "2"] = replace(change["a", "2"], state="done")
            view.received(None, (change, False))
            self.assertTrue(view.flash)
            view.connected = True
            view.dirty = False
            view.received(None, (change, False))
            self.assertTrue(view.flash)
            view.tick()
            self.assertIsNone(view.flight)
            view.invalidate()
            QTest.qWait(100)
            self.assertIsNotNone(view.flight)
            self.assertFalse(view.grab().isNull())
            QTest.mouseClick(view, Qt.LeftButton, pos=view.erase.center())
            QTest.qWait(260)
            self.assertEqual((view.running, view.done, len(view.layout_rows)), (1, 0, 2))
            view.disabled_path.touch()
            view.tick()
            self.assertFalse(view.isVisible())
            self.assertFalse(view.clock.isActive())
            view.disabled_path.unlink()
            view.tick()
            self.assertTrue(view.isVisible())
            view.stop()


if __name__ == "__main__":
    unittest.main()
