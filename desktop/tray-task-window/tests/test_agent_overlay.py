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
