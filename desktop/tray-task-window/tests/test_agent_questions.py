import json
import os
from pathlib import Path
import sqlite3
import tempfile
import time
import unittest
from unittest.mock import Mock, patch

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
from PySide6.QtWidgets import QApplication

from rabiroute_tray.agent_questions import (CodexQuestions, Inbox, Question, Request, ServerQuestions,
                                           codex_prompt, OPEN, CLOSE)
from rabiroute_tray.question_widget import QuestionWidget
from rabiroute_tray.manager_client import ManagerClient, RolePanelSendResult


class Questions(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = QApplication.instance() or QApplication([])

    def setUp(self):
        self.addCleanup(self.app.setProperty, "rabiApplicationTheme", self.app.property("rabiApplicationTheme"))
        self.addCleanup(self.app.setPalette, self.app.palette())
        self.addCleanup(self.app.setStyleSheet, self.app.styleSheet())
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.file = self.root / "sessions" / "rollout-now-id.jsonl"
        self.file.parent.mkdir()
        self.file.touch()
        db = sqlite3.connect(self.root / "state_5.sqlite")
        db.execute("create table threads(id,rollout_path,name,title,cwd,archived,originator,source,updated_at)")
        db.execute("insert into threads values ('id',?,null,'Test','workspace',0,'Codex Desktop','vscode',?)",
                   (str(self.file), time.time()))
        db.commit()
        db.close()
        self.manager = Mock()
        self.source = CodexQuestions(self.manager, self.root)
        self.inbox = Inbox(self.root, {"codex": self.source})

    def append(self, payload):
        with self.file.open("ab") as f:
            f.write(json.dumps(dict(timestamp="2099-01-01", type="response_item", payload=payload)).encode()+b"\n")

    def ask(self):
        self.append(dict(type="function_call", name="request_user_input_async", call_id="cid",
                         arguments=json.dumps({"questions": [{"title": "A", "options": ["x","y"]}, {"title":"B"}]})))
        self.assertFalse(self.source.pending())
        self.append(dict(type="function_call_output", call_id="cid", output='{"accepted":true}'))
        return self.source.pending()

    def test_native_identity_and_resolution(self):
        a, b = self.ask()
        self.assertEqual(json.loads(b.request_id), ["request_user_input_async", "cid", 1])
        self.assertEqual(self.inbox.submit(b, [["ok <&>"]]), "waiting")
        self.inbox.submit(b, [["again"]])
        self.manager.send_thread_message.assert_called_once()
        target, text, images, delivery = self.manager.send_thread_message.call_args.args
        self.assertEqual(target, dict(threadId="id", provider="codex", cwd="workspace"))
        self.assertEqual(images, ())
        self.assertEqual(json.loads(text.split(OPEN)[1].split(CLOSE)[0]),
                         [dict(questionItemId=b.request_id, question="B", answer="ok <&>")])
        self.append(dict(type="message", role="user", content=[dict(text="## 消息源\n...\n## 消息内容\n"+text)]))
        self.assertEqual(self.source.pending(), [a])
        self.assertEqual(self.inbox.submit(b, [["late"]]), "expired")
        self.assertEqual(CodexQuestions(self.manager,self.root).pending(), [a])

    def test_pending_external_reply_and_partial_line(self):
        a, b = self.ask()
        line = json.dumps(dict(type="response_item",payload=dict(type="message",role="user",
                          content=[dict(text=codex_prompt(a,[["x"]]).split("\n",1)[1])]))).encode()
        with self.file.open("ab") as f:
            f.write(line[:40])
            f.flush()
            self.assertEqual(self.source.pending(), [a,b])
            f.write(line[40:]+b"\n")
        self.assertEqual(self.inbox.submit(a, [["x"]]), "expired")
        self.manager.send_thread_message.assert_not_called()
        self.assertEqual(self.source.pending(), [b])

    def test_uncertain_restart_is_not_resent(self):
        a, b = self.ask()
        self.manager.send_thread_message.side_effect = TimeoutError()
        self.assertEqual(self.inbox.submit(a, [["x"]]), "waiting")
        self.assertEqual(Inbox(self.root, {"codex":self.source}).submit(a, [["y"]]), "waiting")
        self.manager.send_thread_message.assert_called_once()

    def test_direct_send_timeout_checks_original_without_repair_or_replay(self):
        a, _ = self.ask()
        client = ManagerClient("http://127.0.0.1:1234", application_generation_id="generation",
                               manager_instance_id="manager", timeout_seconds=3)
        self.source.manager = client
        with patch.object(client, "_post_json", side_effect=TimeoutError()) as post:
            self.assertEqual(self.inbox.submit(a, [["x"]]), "waiting")
            post.assert_called_once()
            endpoint, body = post.call_args.args
            self.assertEqual(endpoint, "/api/agent/threads")
            self.assertGreater(post.call_args.kwargs["timeout_seconds"], 3)
            self.assertEqual(body["threadId"], a.thread)
            self.assertFalse(body["createIfMissing"])
            token = body["deliveryId"]
            self.assertEqual(self.inbox.receipt(a).read_text(), token)
            restarted = Inbox(self.root, {"codex": self.source})
            for status, expected in (("queued", "queued"), ("received", "sent")):
                with patch.object(client, "_get_json", side_effect=[
                    {"code": 0, "data": {"deliveryId": "original"}},
                    {"code": 0, "data": {"intentId": token, "state": status,
                                        "target": {"provider": "codex", "sessionId": a.thread}}}
                ]) as read:
                    self.assertEqual(restarted.check(a), expected)
                    self.assertTrue(read.call_args_list[0].args[0].endswith("/caller/" + token))
            self.assertNotIn(a, restarted.visible(self.source))
            post.assert_called_once()

    def test_only_unstarted_reservation_allows_manual_resume(self):
        a, _ = self.ask()
        self.manager.send_thread_message.side_effect = TimeoutError()
        self.inbox.submit(a, [["x"]])
        token = self.inbox.receipt(a).read_text()
        client = ManagerClient("http://127.0.0.1:1234", application_generation_id="generation",
                               manager_instance_id="manager")
        self.source.manager = client
        view = QuestionWidget(Inbox(self.root, {"codex": self.source}))
        self.addCleanup(view.deleteLater)
        self.addCleanup(view.stop)
        view.refresh("codex", [a])
        record = dict(intentId=token, target=dict(provider="codex", sessionId=a.thread))
        with patch.object(client, "_get_json", side_effect=lambda url, **kw: {"code": 0, "data":
                {"deliveryId": "original"} if "/caller/" in url else record}), patch.object(client, "_post_json") as post:
            for state, code, expected in [
                ("queued", "", "queued"), ("awaiting_confirmation", "DELIVERY_NOT_SENT", "queued"),
                ("queued", "DELIVERY_NOT_SENT", "retry")]:
                record.update(state=state, errorCode=code)
                self.assertEqual(view.inbox.check(a), expected)
                view.checked(a, expected)
            post.assert_not_called()
            self.assertFalse(view.send.isEnabled())
            view.controls[0][0][0].click()
            self.assertTrue(view.send.isEnabled())
            with patch("rabiroute_tray.question_widget.start_qt_task") as task:
                view.send.click()
                view.submit()
                task.assert_called_once()
                post.return_value = {"code": -1, "ok": False}
                self.assertEqual(task.call_args.args[0](), "retry")
            post.assert_called_once()
            self.assertEqual(post.call_args.args[1]["deliveryId"], token)
            self.assertEqual(post.call_args.args[1]["prompt"], codex_prompt(a, [["x"]]))
            self.assertEqual(view.inbox.receipt(a).read_text(), token)
            record["state"] = "received"
            self.assertEqual(view.inbox.submit(a, [["x"]], retry=True), "sent")
            post.assert_called_once()

    def test_marker_and_explicit_retry(self):
        a, b = self.ask()
        self.manager.send_thread_message.side_effect = TimeoutError()
        self.inbox.submit(a, [["x"]])
        original = self.inbox.receipt(a).read_text()
        self.manager.read_thread_delivery.return_value = None
        self.assertEqual(self.inbox.check(a), "waiting")
        self.assertTrue(self.inbox.receipt(a).exists())
        self.manager.read_thread_delivery.return_value = RolePanelSendResult(ok=False)
        self.assertEqual(self.inbox.check(a), "failed")
        self.assertFalse(self.inbox.receipt(a).exists())
        self.inbox.submit(a, [["y"]])
        token = self.inbox.receipt(a).read_text()
        self.assertNotEqual(original, token)
        prompt = codex_prompt(a, [["y"]]) + "\n\n[投递编号]\ndeliveryId: " + token
        self.append(dict(type="message", role="user", content=[dict(text=prompt)]))
        self.assertEqual(self.source.pending(), [b])

    def test_busy_question_does_not_lock_other_cards_or_lose_draft(self):
        a, b = self.ask()
        view = QuestionWidget(self.inbox)
        self.addCleanup(view.deleteLater)
        self.addCleanup(view.stop)
        view.refresh("codex", [a, b])
        view.controls[0][0][1].click()
        with patch("rabiroute_tray.question_widget.start_qt_task") as task:
            view.send.click()
            view.submit()
            task.assert_called_once()
            self.assertFalse(view.send.isEnabled())
            self.assertTrue(view.note.isVisible())
            self.assertTrue(view.later.isEnabled() and view.skip.isEnabled())
            view.next.click()
            self.assertEqual(view.current, b)
            view.controls[0][1].insert("draft")
            task.call_args.args[1](None, "failed")
            self.assertEqual(view.answers(), [["draft"]])
            view.prev.click()
            self.assertEqual(view.answers(), [["y"]])
            self.assertTrue(view.send.isEnabled())
            self.assertIn("重试", view.note.text())

    def test_explicit_failure_releases_lock(self):
        a, b = self.ask()
        self.manager.send_thread_message.return_value = Mock(ok=False, uncertain=False, queued=False)
        self.assertEqual(self.inbox.submit(a, [["x"]]), "failed")
        self.assertFalse(self.inbox.receipt(a).exists())

    def test_server_contract(self):
        for adapter in ("opencode","kilo-code"):
            server = ServerQuestions(adapter, 1234, "test")
            server._call = Mock(return_value=[dict(sessionID="session",id="qid",questions=[
                dict(question="pick", multiple=True, custom=False, options=[dict(label="1"),dict(label="2")]),
                dict(question="type", options=[])])])
            request, = server.pending()
            inbox = Inbox(self.root, {adapter:server})
            self.assertEqual(inbox.submit(request, [["other"],["A"]]), "failed")
            server._call.side_effect = [server._call.return_value, True]
            self.assertEqual(inbox.submit(request, [["1","2"],["A"]]), "sent")
            server._call.assert_called_with("/question/qid/reply", {"answers":[["1","2"],["A"]]})

    def test_widget_drafts_and_snooze(self):
        view = QuestionWidget(self.inbox)
        self.addCleanup(view.deleteLater)
        self.addCleanup(view.stop)
        a, b = self.ask()
        view.refresh("codex",[a,b])
        self.assertTrue(view.isVisible())
        self.assertFalse(view.send.isEnabled())
        toggles, edit = view.controls[0]
        toggles[1].click()
        self.assertEqual(view.answers(), [["y"]])
        edit.insert("draft")
        self.assertEqual(view.answers(), [["draft"]])
        view.next.click()
        self.assertEqual(view.current,b)
        view.later.click()
        self.assertEqual(view.answers(), [["draft"]])
        view.refresh("codex",[])
        self.assertFalse(view.isVisible())
        view.stop()
        view.refresh("codex",[b])
        self.assertFalse(view.isVisible())

    def test_skip_survives_restart_and_never_answers(self):
        a, b = self.ask()
        view = QuestionWidget(self.inbox)
        self.addCleanup(view.deleteLater)
        self.addCleanup(view.stop)
        view.refresh("codex", [a,b])
        view.controls[0][0][0].click()
        view.skip.click()
        self.assertEqual(view.current, b)
        view.refresh("codex", [a,b])
        self.assertEqual(view.current, b)
        restarted = Inbox(self.root, {"codex": self.source})
        self.assertEqual(restarted.visible(self.source), [b])
        self.assertEqual(restarted.submit(a, [["x"]]), "expired")
        self.assertEqual(self.source.pending(), [a,b])
        self.manager.send_thread_message.assert_not_called()
        view.skip.click()
        self.assertFalse(view.isVisible())

    def test_shared_material_themes_and_long_content(self):
        from rabiroute_tray.theme import apply_rabi_application_theme
        from rabiroute_tray.widget_style import WidgetColors
        view = QuestionWidget(self.inbox)
        self.addCleanup(view.deleteLater)
        self.addCleanup(view.stop)
        q = Question("长问题" * 50, tuple("desktop option " * 10 for _ in range(12)))
        row = Request("codex","s","session","q",(q,))
        view.refresh("codex",[row])
        view.controls[0][0][0].click()
        for theme in ("dark","light"):
            apply_rabi_application_theme(self.app,theme)
            self.app.processEvents()
            self.assertEqual(view.colors.surface, WidgetColors.current().surface)
            self.assertEqual(view.answers(), [[q.options[0]]])
            self.assertTrue(view.scroll.verticalScrollBar().maximum() > 0)
            self.assertTrue(view.send.isVisible() and view.skip.isVisible())
            self.assertTrue(view.send.isEnabled())
            frame = view.grab().toImage()
            self.assertEqual(frame.pixelColor(0,0).alpha(),0)
            if view.colors.translucent:
                self.assertTrue(165 < frame.pixelColor(12,80).alpha() < 255)

    def test_widget_multiple(self):
        view = QuestionWidget(self.inbox)
        self.addCleanup(view.deleteLater)
        self.addCleanup(view.stop)
        view.refresh("opencode",[Request("opencode","s","session","id",(
            Question("question",("yes","no"), True, False, ("tip","tip")),
            Question("explain",()),))])
        for toggle in view.controls[0][0]:
            toggle.click()
        self.assertFalse(view.send.isEnabled())
        view.controls[1][1].insert("detail")
        self.assertEqual(view.answers(), [["yes","no"],["detail"]])
        self.assertTrue(view.send.isEnabled())

    def test_theme_change_preserves_selection_scroll_and_receipt(self):
        from rabiroute_tray.theme import apply_rabi_application_theme
        apply_rabi_application_theme(self.app, "light")
        view = QuestionWidget(self.inbox)
        self.addCleanup(view.deleteLater)
        self.addCleanup(view.stop)
        row = Request("codex", "s", "session", "id", (Question("choose", tuple(map(str, range(24)))),))
        view.refresh("codex", [row])
        self.app.processEvents()
        page, edit = view.page, view.controls[0][1]
        edit.setFocus()
        edit.insert("01234567")
        edit.setSelection(1, 3)
        view.scroll.verticalScrollBar().setValue(180)
        view.animation.stop()
        self.app.processEvents()
        self.assertTrue(edit.hasFocus())
        self.assertEqual(edit.selectedText(), "123")
        apply_rabi_application_theme(self.app, "dark")
        self.app.processEvents()
        self.assertIs(view.page, page)
        self.assertTrue(edit.hasFocus())
        self.assertEqual(edit.selectedText(), "123")
        self.assertEqual(view.scroll.verticalScrollBar().value(), 180)
        self.assertEqual(view.animation.state(), view.animation.State.Stopped)
        view.result(row, "queued")
        apply_rabi_application_theme(self.app, "light")
        self.app.processEvents()
        self.assertEqual(view.answers(), [["01234567"]])
        self.assertFalse(view.send.isEnabled())
        self.assertIn("已排队", view.send.accessibleName())
        self.assertEqual(view.note.text(), view.send.toolTip())

    def test_submit_feedback_tracks_real_receipt_and_retry_once(self):
        view = QuestionWidget(self.inbox)
        self.addCleanup(view.deleteLater)
        self.addCleanup(view.stop)
        a, b = self.ask()
        with patch("rabiroute_tray.question_widget.allows_motion", return_value=True):
            view.refresh("codex", [a, b])
            view.controls[0][0][1].click()
            view.result(a, "waiting")
            self.assertIn("等待", view.send.accessibleName())
            self.assertEqual(view.feedback.state(), view.feedback.State.Stopped)
            view.result(a, "failed")
            self.assertEqual(view.feedback.state(), view.feedback.State.Running)
            self.assertIn("重试", view.send.accessibleName())
            view.feedback.stop()
            retry_icon = view.send.icon().cacheKey()
            view.result(a, "failed")
            view.controls[0][1].insert("edit")
            self.assertEqual(view.send.icon().cacheKey(), retry_icon)
            self.assertEqual(view.feedback.state(), view.feedback.State.Stopped)
            self.assertIn("重试", view.send.accessibleName())
            with patch("rabiroute_tray.question_widget.start_qt_task") as send:
                view.send.click()
                self.assertIn("正在发送", view.send.accessibleName())
                send.call_args.args[1](None, "sent")
            self.assertEqual(view.feedback.state(), view.feedback.State.Running)
            self.assertEqual(view.send.toolTip(), "已送达")
            self.assertEqual(view.send.accessibleName(), view.note.text())
            view.stop()
            self.assertEqual(view.feedback.state(), view.feedback.State.Stopped)

    def test_reduced_motion_retains_static_feedback(self):
        view = QuestionWidget(self.inbox)
        self.addCleanup(view.deleteLater)
        self.addCleanup(view.stop)
        a, b = self.ask()
        with patch("rabiroute_tray.question_widget.allows_motion", return_value=False):
            view.refresh("codex", [a, b])
            self.assertEqual(view.animation.state(), view.animation.State.Stopped)
            self.assertEqual(view.windowOpacity(), 1.)
            self.assertEqual(view.origin, view.pos())
            toggle = view.controls[0][0][0]
            toggle.click()
            self.assertTrue(toggle.isChecked())
            self.assertEqual(toggle.parent().pulse.state(), view.animation.State.Stopped)
            self.assertEqual(toggle.iconSize().width(), 15)
            view.result(a, "expired")
            self.assertEqual(view.feedback.state(), view.feedback.State.Stopped)
            self.assertEqual(view.send.toolTip(), "原问题已更新")
            self.assertEqual(view.note.text(), view.send.accessibleName())
