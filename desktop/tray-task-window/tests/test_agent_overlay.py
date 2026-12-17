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
from rabiroute_tray.agent_overlay import AgentOverlay, remaining_fraction, status_tip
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
    def setUp(self):
        # Animation assertions must be independent of Windows accessibility preferences.
        motion = patch("rabiroute_tray.agent_overlay.allows_motion", return_value=True)
        self.motion = motion.start()
        self.addCleanup(motion.stop)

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

    def test_completion_updates_counts(self):
        app = QApplication.instance() or QApplication([])
        with tempfile.TemporaryDirectory() as root:
            view = AgentOverlay(Path(root))
            self.addCleanup(view.stop)
            view.received((sample(), False))
            view.received(({("a", "1"): None, ("a", "2"): replace(sample()["a", "2"], state="done")}, False))
            self.assertEqual((view.running, view.done), (0, 2))
            self.assertEqual(view.flash, {("a", "2")})
            view.stop()

    def test_sync_warning_tracks_visible_tasks_and_clears_on_recovery(self):
        app = QApplication.instance() or QApplication([])
        with tempfile.TemporaryDirectory() as root:
            view = AgentOverlay(Path(root))
            self.addCleanup(view.stop)
            source = dict(sourceId="a", state="ready", activityComplete=True, label="Codex")
            page = dict(ready=True, peerReady=True, nextOffset=None,
                        sources=[source, dict(sourceId="b", state="offline"),
                                 dict(sourceId="c", state="unavailable"),
                                 dict(sourceId="d", state="ready", activityComplete=False, threadCount=42)],
                        threads=[dict(id="1", sourceId="a", provider="codex", computer="工作站", state="running")])

            def publish():
                view.received(snapshot(lambda _: dict(data=page), view.activity.pending()))

            publish()
            self.assertFalse(view.activity.partial)
            self.assertIn("1 个离线", view.sync_tip())
            self.assertIn("1 个暂不可用", view.sync_tip())
            self.assertIn("1 个运行状态不完整", view.sync_tip())
            self.assertEqual(view.running, 1)
            source["state"] = "offline"
            publish()
            self.assertTrue(view.activity.partial)
            self.assertEqual(view.note, "1 项待同步")
            self.assertIn("工作站 · Codex · 设备离线", view.sync_tip())
            self.assertEqual((view.running, view.done), (0, 0))
            self.assertFalse(view.clock.isActive())
            self.assertEqual(view.activity.display_state(view.layout_rows[0]), "history")
            source["state"] = "ready"
            publish()
            self.assertFalse(view.activity.partial)
            self.assertEqual(view.running, 1)
            self.assertNotIn("工作站", view.sync_tip())
            page["peerReady"] = False
            publish()
            self.assertTrue(view.activity.partial)
            self.assertEqual(view.note, "设备目录同步中")
            self.assertEqual(view.running, 1)
            view.stop()

    def test_stale_remote_rows_keep_history_without_inflating_live_count(self):
        self._check_source_recovery(moving=True)

    def test_reduced_motion_keeps_counts_without_spinning_or_flashing(self):
        self._check_source_recovery(moving=False)

    def _check_source_recovery(self, *, moving):
        self.motion.return_value = moving
        app = QApplication.instance() or QApplication([])
        with tempfile.TemporaryDirectory() as root:
            view = AgentOverlay(Path(root))
            self.addCleanup(view.stop)
            page = dict(ready=True, peerReady=True, nextOffset=None,
                        sources=[dict(sourceId="a", state="ready"), dict(sourceId="b", state="stale")],
                        threads=[dict(sourceId=s, id="1", provider="codex", state="running") for s in "ab"])
            view.received(snapshot(lambda _: dict(data=page), ()))
            self.assertEqual((view.running, view.done, len(view.layout_rows)), (1, 0, 2))
            self.assertIn("1 项待同步", view.accessibleName())
            row = view.layout_rows[1]
            self.assertEqual(status_tip(row, view.activity), "上次记录 · 运行中\n上次同步已过期")
            self.assertIn(row, view.activity.pending())
            view.expanded = True
            view.arrange()
            for theme in ("light", "dark"):
                apply_rabi_application_theme(app, theme)
                with patch("rabiroute_tray.agent_overlay.time.monotonic") as clock:
                    def icons(now):
                        clock.return_value = now
                        image = view.grab().toImage()
                        return [image.copy(view.width()-45, view.list_rect.top()+14+i*54, 24, 24) for i in (0, 1)]
                    live, old = icons(5.)
                    live_after, old_after = icons(5.5)
                    self.assertEqual(live != live_after, moving)
                    self.assertEqual(old, old_after)
                    self.assertNotEqual(old, live)
            QTest.mouseMove(view, QPoint(20, 20))
            QTest.mouseMove(view, QPoint(view.width()-33, view.list_rect.top()+26))
            self.assertIn("正在处理", view.toolTip())
            view.received(OSError())
            self.assertEqual((view.running, view.done), (0, 0))
            self.assertFalse(view.flash)
            self.assertIn("上次记录", view.toolTip())
            self.assertNotIn("正在处理", view.toolTip())
            page["sources"][1]["state"] = "ready"
            page["threads"][1]["state"] = "idle"
            view.received(snapshot(lambda _: dict(data=page), view.activity.pending()))
            self.assertEqual((view.running, view.done), (1, 1))
            self.assertIn("正在处理", view.toolTip())
            self.assertEqual(view.flash, {row.key} if moving else set())
            QTest.mouseMove(view, QPoint(20, 20))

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
            self.assertEqual([a.display_state(row) for row in a.rows.values()], ["history", "done", "history", "done"])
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

    def test_arrivals_and_directory_removal_animate_without_replaying_updates(self):
        app = QApplication.instance() or QApplication([])
        with tempfile.TemporaryDirectory() as root:
            view = AgentOverlay(Path(root))
            self.addCleanup(view.stop)
            old = sample()["a", "1"]
            new = replace(old, source="z", device="远端")
            view.received(({old.key: old}, False))
            view.expanded = True
            view.arrange()
            view.received(({new.key: new}, False))
            self.assertEqual(view.layout_rows, [new, old])
            self.assertEqual(list(Activity(view.activity.file).rows), [new.key, old.key])
            view.row_motion.setCurrentTime(130)
            self.assertEqual(view.row_frames()[new.key], (new, -.5, .5))
            self.assertEqual(view.row_frames()[old.key], (old, .5, 1.))
            self.assertEqual(view.height(), 171)
            changed = replace(new, title="更新标题")
            view.received(({old.key: old, new.key: changed}, False))
            self.assertEqual(view.row_frames()[new.key], (changed, -.5, .5))
            view.settle_rows()
            view.received(({new.key: None}, False))
            view.row_motion.setCurrentTime(52)
            self.assertAlmostEqual(view.row_frames()[new.key][2], .5)
            self.assertFalse(view.flash)
            self.assertEqual(view.height(), 198)
            view.row_motion.setCurrentTime(170)
            self.assertNotIn(new.key, view.row_frames())
            self.assertTrue(144 < view.height() < 198)
            slot = view.row_frames()[old.key][1]
            view.received(({new.key: new}, False))
            self.assertEqual(view.row_frames()[old.key][1], slot)
            self.assertTrue(wait_for(lambda: not view.row_origins, 900))
            self.assertEqual(view.layout_rows, [new, old])
            view.received(({new.key: None, old.key: None}, False))
            self.assertEqual(len(view.row_frames()), 2)
            self.assertTrue(wait_for(lambda: not view.row_origins, 900))
            self.assertFalse(view.row_frames())
            self.assertEqual(view.height(), 144)
            self.assertFalse(view.clock.isActive())

    def test_full_viewport_and_scrolled_anchor(self):
        app = QApplication.instance() or QApplication([])
        with tempfile.TemporaryDirectory() as root:
            view = AgentOverlay(Path(root))
            self.addCleanup(view.stop)
            view.activity.row_limit = 2
            view.received((sample(), False))
            view.expanded = True
            view.arrange()
            first, second = view.visible_slice()
            new = replace(first, thread="new")
            view.received(({new.key: new}, False))
            view.row_motion.setCurrentTime(130)
            self.assertEqual(view.row_frames()[second.key][1], 1.5)
            view.settle_rows()
            view.scroll = 1
            batch = [replace(first, thread=str(i)) for i in (8, 7)]
            view.received(({r.key: r for r in batch}, False))
            self.assertEqual(view.layout_rows[:3], [*batch, new])
            self.assertEqual(view.visible_slice(), [first, second])
            self.assertFalse(view.row_origins)

    def test_live_retention_and_animation(self):
        app = QApplication.instance() or QApplication([])
        with tempfile.TemporaryDirectory() as root:
            view = AgentOverlay(Path(root))
            self.addCleanup(view.stop)
            view.received((sample(), False))
            self.assertEqual(view.retention, 180)
            self.assertTrue(view.expiry.isActive())
            view.retention_path.write_text("0", encoding="utf-8")
            view.read_preferences()
            self.assertFalse(view.expiry.isActive())
            QTest.mouseClick(view, Qt.LeftButton, pos=QPoint(30, 24))
            QTest.qWait(1050)
            self.assertEqual(view.done, 1)
            recent = replace(sample()["a", "2"], state="done")
            view.received(({recent.key: recent}, False))
            view.retention_path.write_text("1", encoding="utf-8")
            view.read_preferences()
            self.assertIn(("c", "3"), view.row_origins)
            self.assertTrue(wait_for(lambda: not view.row_origins, 900))
            self.assertEqual(view.done, 1)
            self.assertIn(recent.key, view.activity.rows)
            self.assertTrue(wait_for(lambda: recent.key not in view.activity.rows and not view.row_origins, 2500))
            self.assertEqual((view.done, view.running), (0, 1))
            self.assertEqual(len(Activity(view.activity.file).pending()), 2)
            self.assertFalse(view.expiry.isActive())
            view.stop()

    def test_click_routes_the_pressed_session_and_skips_drag_or_reorder(self):
        app = QApplication.instance() or QApplication([])
        with tempfile.TemporaryDirectory() as root:
            opened = []
            view = AgentOverlay(Path(root), lambda row, action: opened.append((row.key, action)))
            self.addCleanup(view.stop)
            view.activity.position = [400, 20]
            view.expanded = True
            rows = sample()
            first = rows["a", "1"] = replace(rows["a", "1"], owner="host", agent_id="local:codex")
            second = rows["b", "1"] = replace(rows["b", "1"], owner="instance",
                                               agent_id="claude", instance_id="remote")
            view.received((rows, False))
            top, third = QPoint(85, 79), QPoint(85, 187)
            QTest.mouseClick(view, Qt.LeftButton, pos=top)
            self.assertEqual(opened, [(first.key, "open")])
            with patch.object(view, "click_action", return_value="compose"):
                QTest.mouseMove(view, third)
                self.assertEqual(view.cursor().shape(), Qt.PointingHandCursor)
                QTest.mouseClick(view, Qt.LeftButton, pos=third)
                # Restored records without a full owner binding must not silently target local.
                QTest.mouseClick(view, Qt.LeftButton, pos=QPoint(85, 133))
                self.assertEqual(opened[1:], [(second.key, "compose"), (("a", "2"), "open")])
            opened.clear()
            QTest.mouseClick(view, Qt.LeftButton, pos=QPoint(85, 105))
            QTest.mousePress(view, Qt.LeftButton, pos=top)
            fresh = replace(first, thread="new")
            view.received(({fresh.key: fresh}, False))
            QTest.mouseRelease(view, Qt.LeftButton, pos=top)
            self.assertFalse(opened)
            QTest.mousePress(view, Qt.LeftButton, pos=top)
            QTest.mouseMove(view, top + QPoint(50, 30))
            QTest.mouseRelease(view, Qt.LeftButton, pos=top)
            self.assertFalse(opened)
            self.assertTrue(view.expanded)
            QTest.mouseClick(view, Qt.LeftButton, pos=top)
            self.assertEqual(opened, [(fresh.key, "open")])

    def test_corner_resize_survives_refresh_collapse_and_restart(self):
        app = QApplication.instance() or QApplication([])
        with tempfile.TemporaryDirectory() as root:
            view = AgentOverlay(Path(root))
            self.addCleanup(view.stop)
            view.activity.position = [400, 20]
            view.expanded = True
            view.received((sample(), False))
            anchor = view.pos()
            grip = view.grip.center()
            QTest.mouseMove(view, grip)
            self.assertEqual(view.cursor().shape(), Qt.SizeFDiagCursor)
            QTest.mousePress(view, Qt.LeftButton, pos=grip)
            QTest.mouseMove(view, grip + QPoint(90, -108))
            view.received((sample(), False))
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
        with tempfile.TemporaryDirectory() as root:
            view = AgentOverlay(Path(root))
            self.addCleanup(view.stop)
            view.received(({row.key: row}, False))
            self.assertFalse(view.clock.isActive())
            view.expanded = True
            view.arrange()
            self.assertTrue(view.clock.isActive())
            self.assertTrue(48 <= view.clock.interval() < 1000)
            with patch("rabiroute_tray.agent_overlay.time.time") as clock:
                for theme in ("light", "dark"):
                    apply_rabi_application_theme(app, theme)
                    for age in (0, 90, 179):
                        clock.return_value = view.layout_rows[0].completed_at + age
                        frame = view.grab().toImage()
                        width = sum(frame.pixelColor(x, 101) == view.palette().link().color()
                                    for x in range(view.width()))
                        self.assertAlmostEqual(width, (view.width()-48) * (1-age/180), delta=1)
                        if age == 0:
                            icon = frame.copy(view.width()-47, 65, 28, 28)
                        else:
                            self.assertEqual(frame.copy(view.width()-47, 65, 28, 28), icon)
            view.retention_path.write_text("0", encoding="utf-8")
            view.read_preferences()
            view.grab()
            self.assertFalse(view.clock.isActive())
            self.assertEqual(view.done, 1)

    def test_window(self):
        app = QApplication.instance() or QApplication([])
        with tempfile.TemporaryDirectory() as root:
            view = AgentOverlay(Path(root))
            self.addCleanup(view.stop)
            view.received((sample(), False))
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
                for y in (49, 105, 159, frame.height() - 18):
                    self.assertTrue(all(frame.pixelColor(x, y).alpha() == 0 for x in range(0, 150)))
                for x, y in ((130, 27), (270, 74), (270, 128), (223, 282)):
                    self.assertTrue(155 < frame.pixelColor(x, y).alpha() < 252)
            change = sample()
            change["a", "2"] = replace(change["a", "2"], state="done")
            view.received((change, False))
            self.assertTrue(view.flash)
            view.received((change, False))
            self.assertTrue(view.flash)
            self.assertFalse(view.grab().isNull())
            QTest.mouseClick(view, Qt.LeftButton, pos=view.erase.center())
            self.assertIn(("a", "2"), view.row_origins)
            self.assertTrue(wait_for(lambda: not view.row_origins, 900))
            self.assertEqual((view.running, view.done, len(view.layout_rows)), (1, 0, 2))
            view.stop()
            self.assertFalse(view.isVisible())
            self.assertFalse(view.clock.isActive())


if __name__ == "__main__":
    unittest.main()
