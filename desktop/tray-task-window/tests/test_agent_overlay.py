import json
import os
import tempfile
import unittest
from dataclasses import replace
from pathlib import Path
from unittest.mock import patch

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
from PySide6.QtCore import QPoint, Qt
from PySide6.QtTest import QTest
from PySide6.QtWidgets import QApplication

from rabiroute_tray.agent_activity import Activity, Session, snapshot
from rabiroute_tray.agent_overlay import AgentOverlay
from rabiroute_tray.theme import apply_rabi_application_theme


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
            QTest.qWait(260)
            self.assertEqual(view.done, 1)
            self.assertIn(recent.key, view.activity.rows)
            QTest.qWait(1050)
            self.assertEqual((view.done, view.running), (0, 1))
            self.assertEqual(len(Activity(view.activity.file).pending()), 2)
            self.assertFalse(view.expiry.isActive())
            view.stop()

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
