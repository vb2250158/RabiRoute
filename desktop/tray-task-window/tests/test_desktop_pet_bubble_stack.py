import os
import time
import unittest
import hashlib
import io
import json
from types import SimpleNamespace
from unittest.mock import Mock, patch

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
from PySide6.QtCore import QAbstractAnimation, Qt
from PySide6.QtWidgets import QApplication, QMenu
from PySide6.QtTest import QTest
from rabiroute_tray.desktop_pet_window import DesktopPetWindow
from rabiroute_tray.desktop_pet_work import DesktopPetWork
from rabiroute_tray.desktop_pet_dialogue import DesktopPetDialogue
from rabiroute_tray.desktop_pet_client import DesktopPetClient, DesktopPetWorkBindingMissing
from rabiroute_tray.desktop_pet_controller import DesktopPetController
from rabiroute_tray.desktop_pet_assistant import speech_bubble_segment, AssistantPresentation


class BubbleStackTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = QApplication.instance() or QApplication([])

    def test_queued_work_bubble_opens_at_the_restored_pet_position(self):
        window = DesktopPetWindow()
        self.addCleanup(window.close)
        window.set_work_bubble("Working")
        self.assertFalse(window._work_bubble.isVisible())

        window.restore_placement({"xRatio": 0.65, "yRatio": 0.75})
        window.show_on_desktop()

        bubble = window._work_bubble
        self.assertTrue(bubble.isVisible())
        self.assertEqual(bubble.geometry().bottom(), window.geometry().top() - 9)
        self.assertEqual(bubble.x(), window.geometry().center().x() - bubble.width() // 2)
        self.assertEqual(bubble._motion.state(), QAbstractAnimation.State.Stopped)

    def test_dialogue_follows_pet_move_without_reflow_animation(self):
        window = DesktopPetWindow()
        self.addCleanup(window.close)
        window.restore_placement({"xRatio": 0.55, "yRatio": 0.75})
        window.show_on_desktop()
        window.show_speech_bubble("First sentence", playing=True, key="first")
        previous = window._bubble
        self.assertEqual(previous.geometry().bottom(), window.geometry().top() - 9)
        window.show_speech_bubble("Second sentence", playing=True, key="second")
        current = window._bubble
        self.assertEqual(previous._motion.state(), QAbstractAnimation.State.Running)

        window.restore_placement({"xRatio": 0.7, "yRatio": 0.6})

        self.assertEqual(current.geometry().bottom(), window.geometry().top() - 9)
        self.assertEqual(current.x(), window.geometry().center().x() - current.width() // 2)
        self.assertEqual(previous.geometry().bottom(), current.geometry().top() - 9)
        self.assertEqual(previous.geometry().center().x(), current.geometry().center().x())
        for bubble in (previous, current):
            self.assertEqual(bubble._motion.state(), QAbstractAnimation.State.Stopped)

    def test_call_caption_uses_the_speech_stack_without_changing_playback(self):
        window = DesktopPetWindow()
        self.addCleanup(window.close)
        window.show_on_desktop()
        speech = {"status": "playing", "text": "Local speech"}
        controller = SimpleNamespace(
            _closed=False, persona_id="sample", visible=True, _muted_until=0,
            _binding_snapshot=None, _speech_job=speech, window=window,
        )
        window.show_speech_bubble(speech["text"], playing=True, key="local")
        previous_bubble = window._bubble
        event = {"personaId": "other", "id": "sentence", "text": "On the call"}
        DesktopPetController._show_utterance(controller, event)
        self.assertIs(window._bubble, previous_bubble)

        DesktopPetController._show_utterance(controller, dict(event, personaId="sample"))
        self.assertEqual(window._bubble_key, "utterance:sentence")
        self.assertTrue(window._bubble.isVisible())
        self.assertIs(window._previous_bubbles[0][0], previous_bubble)
        self.assertTrue(window._speech_active)
        self.assertIs(controller._speech_job, speech)
        self.assertIsNotNone(window._bubble_deadline)

    def test_call_caption_gets_a_new_deadline_after_the_previous_caption_expires(self):
        window = DesktopPetWindow()
        self.addCleanup(window.close)
        window.show_on_desktop()
        window.show_speech_bubble("First line", playing=None, key="first")
        first_deadline = window._bubble_deadline
        with patch("rabiroute_tray.desktop_pet_window.time.monotonic", return_value=first_deadline + 1):
            window._expire_bubbles()
            self.assertFalse(window._bubble_displayed)
            window.show_speech_bubble("Next line", playing=None, key="next")
            self.assertGreater(window._bubble_deadline, first_deadline + 1)

    def test_pet_menu_loads_and_saves_the_default_for_the_selected_role(self):
        menu = QMenu()
        self.addCleanup(menu.close)
        speech_default = Mock(side_effect=[False, True])
        controller = SimpleNamespace(
            _context_menu=menu, _closed=False, _client=SimpleNamespace(utterance_speech_default=speech_default),
            window=Mock(),
        )
        with patch("rabiroute_tray.desktop_pet_controller.start_qt_task", side_effect=lambda work, done: done(None, work())):
            DesktopPetController._add_speech_default(controller, menu)
            action = menu.actions()[0]
            self.assertTrue(action.isEnabled())
            self.assertFalse(action.isChecked())
            action.trigger()
            self.assertTrue(action.isChecked())
        self.assertEqual(speech_default.call_args_list[0].args, ())
        self.assertEqual(speech_default.call_args_list[1].args, (True,))

    def test_concurrent_steps_results_and_click_targets(self):
        work = DesktopPetWork()
        first = dict(sessionKey="a", turnKey="1", openKey="open-a")
        second = dict(sessionKey="b", turnKey="2", openKey="open-b")
        work.accept(dict(first, phase="working", activity="editing", taskStep="检查桌宠"), 10)
        self.assertEqual(work.bubble(10, "step", 10)[:2], ("检查桌宠", "open-a"))
        self.assertEqual(work.bubble(10, "phase", 10)[0], "正在修改文件")
        self.assertFalse(work.bubble(10, "hidden", 10)[0])
        work.accept(dict(second, phase="thinking"), 11)
        work.accept(dict(first, phase="completed"), 12)
        self.assertEqual(work.bubble(13, "hidden", 4), ("这轮忙完啦", "open-a", True, 16))
        self.assertEqual(work.bubble(13, "step", 0)[:2], ("正在想下一步", "open-b"))
        self.assertEqual(work.bubble(16, "step", 4)[:2], ("正在想下一步", "open-b"))
        work.accept(dict(first, phase="detached"), 14)
        self.assertEqual(work.bubble(14, "step", 4)[:2], ("正在想下一步", "open-b"))

    def test_click_opens_only_the_displayed_work_bubble(self):
        window = DesktopPetWindow()
        opened = []
        window.work_session_requested.connect(opened.append)
        window.show()
        try:
            window.set_work_bubble("校验设置", open_key="original")
            bubble = window._work_bubble
            self.assertEqual(bubble._text.toPlainText(), "校验设置")
            QTest.mouseClick(bubble, Qt.MouseButton.LeftButton)
            self.assertEqual(opened, ["original"])
            QTest.mousePress(bubble, Qt.MouseButton.LeftButton)
            window.set_work_bubble("校验设置", open_key="other")
            QTest.mouseRelease(bubble, Qt.MouseButton.LeftButton)
            window.set_work_bubble("校验设置")
            QTest.mouseClick(bubble, Qt.MouseButton.LeftButton)
            self.assertEqual(opened, ["original"])
        finally:
            window.close()

    def test_work_bubble_takes_attachment_when_its_slot_pushes_dialogue_away(self):
        window = DesktopPetWindow()
        self.addCleanup(window.close)
        window.restore_placement({"xRatio": 0.5, "yRatio": 0.75})
        window.show_on_desktop()
        window.show_speech_bubble("Short", playing=True, key="first")
        dialogue = window._bubble
        attached_height = dialogue.height()
        window.set_work_bubble("Longer work status to test positioning", open_key="work")
        work = window._work_bubble
        self.assertTrue(work._attached)
        self.assertFalse(dialogue._attached)
        self.assertLess(dialogue.height(), attached_height)
        self.assertLess(dialogue.width(), work.width())
        window.set_work_bubble("")
        self.assertTrue(dialogue._attached)
        self.assertEqual(dialogue.height(), attached_height)

    def test_open_resolves_the_binding_again_at_click_time(self):
        client = DesktopPetClient("http://localhost", "sample")
        session = {"sessionId": "任务", "roleId": "sample", "agentType": "dsh", "cwd": "workspace"}
        key = hashlib.sha256('["dsh","任务"]'.encode()).hexdigest()
        sessions = [dict(session, roleId="other"), dict(session, agentType="codex"),
                    dict(session, sourceInstance={"instanceId": "other-device"}), session]
        with patch.object(client, "_get", return_value=json.dumps({"data": {"sessions": sessions}}).encode()), patch(
                "rabiroute_tray.desktop_pet_client.urlopen", return_value=io.BytesIO(b'{"code":0}')) as send:
            client.open_work_session(key)
            self.assertEqual(json.loads(send.call_args.args[0].data), {
                "action": "open", "agentAdapter": "dsh", "agentTargetId": "local:dsh", "threadId": "任务", "cwd": "workspace"})
        with patch.object(client, "_get", return_value=json.dumps({"data": {"sessions": sessions[:-1]}}).encode()), patch(
                "rabiroute_tray.desktop_pet_client.urlopen") as send:
            with self.assertRaises(LookupError):
                client.open_work_session(key)
            send.assert_not_called()

    def test_legacy_binding_uses_the_provider_in_the_work_key(self):
        client = DesktopPetClient("http://localhost", "sample")
        session = {"sessionId": "opaque-id", "roleId": "sample"}
        for provider in ("dsh", "codex"):
            with self.subTest(provider=provider):
                key = hashlib.sha256(json.dumps([provider, "opaque-id"], separators=(",", ":")).encode()).hexdigest()
                with patch.object(client, "_get", return_value=json.dumps({"data": {"sessions": [session]}}).encode()), patch(
                        "rabiroute_tray.desktop_pet_client.urlopen", return_value=io.BytesIO(b'{"code":0}')) as send:
                    client.open_work_session(key)
                    request = json.loads(send.call_args.args[0].data)
                    self.assertEqual((request["agentAdapter"], request["threadId"]), (provider, "opaque-id"))

    def test_missing_binding_exposes_settings_but_open_failure_offers_retry(self):
        window = Mock()
        controller = SimpleNamespace(_closed=False, _opening_work_session=False, _click_through=False,
                                     window=window, _client=Mock(), _dialogue=DesktopPetDialogue())
        def run_task(work, finish):
            try:
                work()
            except Exception as error:
                finish(None, error)

        with patch("rabiroute_tray.desktop_pet_controller.start_qt_task", side_effect=run_task):
            controller._client.open_work_session.side_effect = DesktopPetWorkBindingMissing()
            DesktopPetController._open_work_session(controller, "key")
            self.assertTrue(window.show_bubble.call_args.kwargs["open_work_settings"])
            self.assertFalse(controller._opening_work_session)

            controller._client.open_work_session.side_effect = TimeoutError()
            with self.assertLogs("rabiroute_tray.desktop_pet_controller", level="WARNING"):
                DesktopPetController._open_work_session(controller, "key")
            self.assertNotIn("open_work_settings", window.show_bubble.call_args.kwargs)

    def test_notice_config_link_is_cleared_when_the_bubble_is_reused(self):
        window = DesktopPetWindow()
        opened = []
        window.work_settings_requested.connect(lambda: opened.append(True))
        window.show()
        try:
            window.show_bubble("打开消息连接器", open_work_settings=True)
            self.assertEqual(window._bubble._text.toPlainText(), "打开消息连接器")
            QTest.mouseClick(window._bubble, Qt.MouseButton.LeftButton)
            self.assertEqual(opened, [True])
            window.show_speech_bubble("语音回复", playing=True, key="speech")
            QTest.mouseClick(window._bubble, Qt.MouseButton.LeftButton)
            self.assertEqual(opened, [True])
        finally:
            window.close()

    def test_configuration_link_opens_the_current_personas_connectors(self):
        controller = SimpleNamespace(_closed=False, _click_through=False, persona_id="sample role",
                                     _client=SimpleNamespace(manager_url="http://localhost:3801"))
        with patch("rabiroute_tray.desktop_pet_controller.QDesktopServices.openUrl", return_value=True) as open_url:
            DesktopPetController._open_work_settings(controller)
            self.assertEqual(open_url.call_args.args[0].toEncoded().data().decode(),
                             "http://localhost:3801/#/roles/sample%20role/config?tab=messages")

    def test_task_result_temporarily_uses_the_only_slot_and_restores_dialogue(self):
        window = DesktopPetWindow()
        window.show()
        window.set_bubble_style({"maxVisible": 1, "displaySeconds": 12})
        try:
            window.show_bubble("正在显示的对话")
            deadline = window._bubble_deadline
            window.set_work_bubble("正在处理")
            self.assertTrue(window._bubble.isVisible())
            self.assertFalse(window._work_bubble.isVisible())
            window.set_work_bubble("任务完成", terminal=True)
            self.assertTrue(window._work_bubble.isVisible())
            self.assertFalse(window._bubble.isVisible())
            self.assertEqual(window._bubble_deadline, deadline)
            window.show_speech_bubble("新的语音回复", playing=True, key="reply")
            self.assertTrue(window._work_bubble.isVisible())
            self.assertFalse(window._bubble.isVisible())
            window.set_work_bubble("")
            self.assertFalse(window._work_bubble.isVisible())
            self.assertTrue(window._bubble.isVisible())
            self.assertEqual(window._bubble._text.toPlainText(), "新的语音回复")
        finally:
            window.close()

    def test_new_sentences_push_old_bubbles_up_and_expire_independently(self):
        window = DesktopPetWindow()
        window.show()
        window.set_bubble_style({"maxVisible": 3, "displaySeconds": 12})
        try:
            for index in range(4):
                window.show_speech_bubble(f"第{index}句。", playing=True, key=str(index))
            self.assertEqual(len(window._previous_bubbles), 2)
            self.assertEqual([bubble._text.toPlainText() for bubble, _ in window._previous_bubbles], ["第1句。", "第2句。"])
            previous = window._previous_bubbles[0][0]
            window.show_speech_bubble("第3句更新。", playing=True, key="3")
            self.assertEqual(len(window._previous_bubbles), 2)
            self.assertIs(window._previous_bubbles[0][0], previous)
            bubble, _ = window._previous_bubbles[0]
            window._previous_bubbles[0] = (bubble, time.monotonic() - 1)
            window._expire_bubbles()
            self.assertEqual(len(window._previous_bubbles), 1)
            self.assertTrue(window._bubble.isVisible())
            window.show_speech_bubble("第3句更新。", playing=False, key="3")
            deadline = window._bubble_deadline
            window.show_speech_bubble("第3句更新。", playing=False, key="3")
            self.assertEqual(window._bubble_deadline, deadline)
            window.set_bubble_style({"maxVisible": 1})
            self.assertFalse(window._previous_bubbles)
            window.hide_bubble()
            self.assertFalse(window._bubble_timer.isActive())
        finally:
            window.close()

    def test_assistant_projects_only_the_current_spoken_segment_with_persona_fence(self):
        self.assertEqual(speech_bubble_segment("第一句。第二句。", 6), (4, "第二句。"))
        state = AssistantPresentation("test")
        value = dict(personaId="test", ownerId="owner", ownerStartedAt=1, revision=1,
                     responseId="response", playbackId="audio", text="旧文字。第一句。第二句。",
                     speechText="第一句。第二句。", textOffset=4, spokenEnd=10, speechStatus="playing")
        job = state.accept(value, {})
        self.assertEqual(job["text"], "第二句。")
        self.assertTrue(job["bubbleKey"].endswith(":4"))
        self.assertIsNone(state.accept(dict(value, personaId="other", revision=2), job))

    def test_live_transcript_and_reply_use_separate_windows_inside_the_work_area(self):
        window = DesktopPetWindow()
        area = QApplication.primaryScreen().availableGeometry()
        window.move(area.right() - window.width() + 1, area.bottom() - window.height() + 1)
        window.show()
        try:
            window.show_speech_bubble("这是桌宠的回复。", playing=True, key="reply")
            window.set_transcript_preview(("", False))
            bubble = window._transcript_bubble
            self.assertTrue(bubble.isVisible())
            self.assertEqual(bubble.status.text(), "你 · 正在转写")
            window.set_transcript_preview(("这是语音转", False))
            window.set_transcript_preview(("这是语音转写的最终稿。", True))
            self.assertEqual(bubble.status.text(), "你 · 转写完成")
            self.assertEqual(bubble.text.text(), "这是语音转写的最终稿。")
            self.assertTrue(bubble.windowFlags() & Qt.WindowType.WindowTransparentForInput)
            self.assertTrue(window._bubble.isVisible())
            self.assertEqual(window._bubble._text.toPlainText(), "这是桌宠的回复。")
            self.assertFalse(window._previous_bubbles)
            for _ in range(2):
                self.assertTrue(area.contains(bubble.frameGeometry()))
                self.assertFalse(bubble.frameGeometry().intersects(window._visible_sprite_rect()))
                self.assertFalse(bubble.frameGeometry().intersects(window._bubble.placement_bounds()))
                window.move(area.topLeft())
            window.set_transcript_preview(None)
            self.assertFalse(bubble.isVisible())
            self.assertEqual(bubble.text.text(), "")
            self.assertTrue(window._bubble.isVisible())
        finally:
            window.close()

    def test_old_bubble_loses_attachment_and_repeated_updates_keep_motion_and_text(self):
        window = DesktopPetWindow()
        window.move(300, 500)
        window.show()
        try:
            window.show_speech_bubble("第一句。", playing=True, key="first")
            QTest.qWait(300)
            first = window._bubble
            window.show_speech_bubble("第二句。", playing=True, key="second")
            target = first._motion_target
            for _ in range(8):
                window.set_bubble_style({})
                window.show_speech_bubble("第二句。", playing=True, key="second")
            QTest.qWait(320)
            self.assertFalse(first._attached)
            self.assertEqual(first.height(), first.height_with_attachment(False))
            self.assertTrue(window._bubble._attached)
            self.assertEqual(first.pos(), target)
            self.assertEqual(first._text.toPlainText(), "第一句。")
            window.finish_speech_bubble()
            self.assertTrue(window._bubble.isVisible())
            self.assertEqual(len(window._previous_bubbles), 1)
            deadline = window._bubble_deadline
            window.finish_speech_bubble()
            self.assertEqual(window._bubble_deadline, deadline)
        finally:
            window.hide_bubble()
            window.close()
