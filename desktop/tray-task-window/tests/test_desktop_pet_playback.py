import io
import os
import threading
import time
import unittest
from concurrent.futures import CancelledError, ThreadPoolExecutor
from dataclasses import replace
from unittest.mock import patch

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
from PIL import Image
from PySide6.QtCore import QCoreApplication, QEvent, QPoint, Qt
from PySide6.QtGui import QColor, QPixmap
from PySide6.QtTest import QTest, QSignalSpy
from PySide6.QtWidgets import QApplication, QLabel, QMenu, QSlider
from rabiroute_tray.desktop_pet_client import DesktopPetBinding, DesktopPetIdleBehavior, LoadedDesktopPetAnimation
from rabiroute_tray.desktop_pet_controller import DesktopPetController
from rabiroute_tray.desktop_pet_events import DesktopPetEventStream
from rabiroute_tray.desktop_pet_speech import DesktopPetSpeech
from rabiroute_tray.desktop_pet_companion import DesktopPetCompanion
from rabiroute_tray.desktop_pet_idle import DesktopPetIdleScheduler
from rabiroute_tray.desktop_pet_physics import PetFlight
from pet_motion_fixture import walking_animation, finish_walk


class PetPlaybackTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = QApplication.instance() or QApplication([])

    def setUp(self):
        self.read_binding = DesktopPetController._load_binding
        self.write_binding = DesktopPetController._persist
        self.preload = DesktopPetController._enqueue_animation_preloads
        # PySide inspects QObject methods while connecting signals. Preserve callable descriptors.
        self.patches = [patch("rabiroute_tray.desktop_pet_window.allows_motion", return_value=True),
                        patch.object(DesktopPetEventStream, "start", autospec=True, return_value=None),
                        patch.object(DesktopPetEventStream, "stop", autospec=True, return_value=None),
                        patch.object(DesktopPetSpeech, "reconnect", autospec=True, return_value=None),
                        patch.object(DesktopPetCompanion, "reconnect", autospec=True, return_value=None),
                        patch.object(DesktopPetController, "_load_dialogue", autospec=True, return_value=None),
                        patch.object(DesktopPetController, "_load_binding", autospec=True, return_value=None),
                        patch.object(DesktopPetController, "_persist", autospec=True, return_value=None),
                        patch.object(DesktopPetController, "_enqueue_animation_preloads", autospec=True, return_value=None)]
        for item in self.patches:
            item.start()
        self.controller = DesktopPetController("http://127.0.0.1:1", "sample", lambda _: None)
        pack, move = walking_animation()
        self.animations = {name: replace(move, state=replace(move.state, name=name, loop=loop, next_state="idle"))
                           for name, loop in (("idle", True), ("talking", True), ("attention", False),
                                              ("drag", True), ("move", True), ("thinking", True))}
        self.pack = replace(pack, states={name: action.state for name, action in self.animations.items()})
        self.controller._pack = self.pack
        self.controller._animation_cache = self.animations.copy()
        self.controller._binding_snapshot = DesktopPetBinding(
            enabled=True, pack_id=self.pack.pack_id, wander_enabled=True, idle_rotation_enabled=False)
        self.controller._preferred_pack_id = self.pack.pack_id
        self.window = self.controller.window
        self.window.show_on_desktop()
        self.window.move(100, 100)
        self.controller._fullscreen_timer.stop()
        self.controller.set_state("idle")

    def tearDown(self):
        self.controller.close()
        # Dispose menus and timers while their Python wrappers and mocks still exist.
        QCoreApplication.sendPostedEvents(None, QEvent.Type.DeferredDelete)
        for item in reversed(self.patches):
            item.stop()

    def finish_reaction(self):
        for _ in range(4):
            self.window._advance_png_frame()

    def capture_loads(self):
        calls = []

        def schedule(operation, completed, **_):
            task = object()
            calls.append((task, operation, completed))
            return task

        handle = patch("rabiroute_tray.desktop_pet_controller.start_qt_task", side_effect=schedule)
        handle.start()
        self.addCleanup(handle.stop)
        return calls

    def test_hiding_during_companion_events_does_not_reopen_the_pet(self):
        jobs = self.capture_loads()
        self.controller.hide()
        session = {"id": "session", "status": "active", "revision": 1}
        with patch.object(self.controller, "_owns_companion", False):
            self.controller._companion_changed({"roleId": "sample", "session": session})
        self.assertFalse(self.controller.visible)
        self.assertEqual(jobs, [])
        self.assertFalse(self.controller._hide_on_fullscreen)

    def test_disconnect_does_not_replay_an_old_enabled_binding(self):
        jobs = self.capture_loads()
        self.controller.hide()
        self.controller._event_connection_changed(False)
        self.assertFalse(self.controller.visible)
        self.assertEqual(jobs, [])

    def test_settings_already_accepted_drain_in_order_without_another_qt_callback(self):
        jobs = self.capture_loads()
        entered, resume = threading.Event(), threading.Event()
        writes = []

        def write(patch):
            writes.append(dict(patch))
            if len(writes) == 1:
                entered.set()
                if not resume.wait(12):
                    raise TimeoutError("did not release the first write")
                raise OSError("response unavailable")
            return self.controller._binding_snapshot

        with (patch.object(self.controller._client, "update_binding", side_effect=write),
              patch.object(self.controller, "_persist", side_effect=lambda value: self.write_binding(self.controller, value)),
              ThreadPoolExecutor(1) as pool):
            self.controller._persist({"locked": True})
            task, save, completed = jobs[0]
            running = pool.submit(save)
            try:
                self.assertTrue(entered.wait(10))
                self.controller._persist({"scale": 0.5})
                self.controller._persist({"scale": 0.75})
                self.controller.hide()
                self.assertEqual(len(jobs), 1)
                self.assertEqual(writes, [{"locked": True}])
                self.controller.close()
            finally:
                resume.set()
            result = running.exception(timeout=12) or running.result()
            self.assertEqual(writes, [{"locked": True}, {"scale": 0.75, "enabled": False}])
            completed(task, result)
            self.assertEqual(len(jobs), 1)

    def test_a_new_style_does_not_wait_for_a_previous_qt_receipt(self):
        jobs = self.capture_loads()
        old = self.controller._binding_snapshot
        styles = [{"maxVisible": 1}, {"maxVisible": 2}]
        with (patch.object(self.controller._client, "update_binding",
                           side_effect=lambda patch: replace(old, bubble_style=patch["bubbleStyle"])) as save,
              patch.object(self.window, "set_bubble_style") as apply,
              patch.object(self.controller, "_show_system_bubble") as notice):
            self.write_binding(self.controller, {"bubbleStyle": styles[0]})
            previous, first, done = jobs[0]
            reply = first()
            self.write_binding(self.controller, {"bubbleStyle": styles[1]})
            self.assertEqual(len(jobs), 2)
            current, second, finish = jobs[1]
            finish(current, second())
            done(previous, reply)
            self.assertEqual(save.call_count, 2)
            apply.assert_called_once_with(styles[1])
            notice.assert_called_once_with("bubbleStyleSaved")
        self.assertEqual(self.controller._binding_snapshot.bubble_style, styles[1])

    def test_rejected_style_reply_shows_failure_and_does_not_change_the_style(self):
        jobs = self.capture_loads()
        old = self.controller._binding_snapshot
        body = b'{"code":-1,"data":{"personaId":"sample","binding":{}}}'
        self.write_binding(self.controller, {"bubbleStyle": {"maxVisible": 3}})
        task, operation, completed = jobs[0]
        with (patch("rabiroute_tray.desktop_pet_client.urlopen", return_value=io.BytesIO(body)) as send,
              patch.object(self.controller, "_show_system_bubble") as notice):
            completed(task, operation())
            send.assert_called_once()
            notice.assert_called_once_with("bubbleStyleFailed")
            self.assertIs(self.controller._binding_snapshot, old)

    def test_confirmed_style_save_only_updates_style_and_keeps_the_current_window(self):
        jobs = self.capture_loads()
        old = self.controller._binding_snapshot
        style = {"maxVisible": 3}
        self.write_binding(self.controller, {"bubbleStyle": style})
        task, operation, completed = jobs[0]
        with (patch.object(self.window, "set_bubble_style") as apply,
              patch.object(self.controller, "_show_system_bubble") as notice,
              patch.object(self.controller._client, "update_binding",
                           return_value=replace(old, bubble_style=style, enabled=False))):
            completed(task, operation())
            apply.assert_called_once_with(style)
            notice.assert_called_once_with("bubbleStyleSaved")
        self.assertEqual(self.controller._binding_snapshot, replace(old, bubble_style=style))
        self.assertTrue(self.controller.visible)
        self.assertEqual(len(jobs), 1)

    def test_late_bubble_style_save_does_not_restore_the_previous_pack(self):
        jobs = self.capture_loads()
        old = self.controller._binding_snapshot
        style = {"maxVisible": 2}
        self.write_binding(self.controller, {"bubbleStyle": style})
        task, operation, completed = jobs[0]
        new = replace(old, pack_id="another", enabled=False, bubble_style={"maxVisible": 3})
        self.controller.update_persona("Updated", new)
        with patch.object(self.controller._client, "update_binding", return_value=replace(old, bubble_style=style)) as save:
            completed(task, operation())
            save.assert_called_once_with({"bubbleStyle": style})
        self.assertIs(self.controller._binding_snapshot, new)
        self.assertFalse(self.controller.visible)
        self.assertEqual(self.controller._preferred_pack_id, "another")
        self.assertEqual(len(jobs), 1)

    def test_fullscreen_hide_stops_queued_action_before_opening_http(self):
        jobs = self.capture_loads()
        self.controller._animation_cache.pop("attention")
        self.controller.set_state("attention")
        task, operation, completed = jobs[0]
        with patch("rabiroute_tray.desktop_pet_controller.is_foreground_fullscreen", return_value=True):
            self.controller._reconcile_fullscreen_visibility()
        self.assertFalse(self.controller.visible)
        with patch.object(self.controller._client, "load_animation", return_value=self.animations["attention"]) as load:
            with self.assertRaises(CancelledError) as stopped:
                operation()
            completed(task, stopped.exception)
            load.assert_not_called()
        self.assertIsNone(self.controller._animation_task)

    def test_leaving_fullscreen_resumes_preload_once_even_with_cached_idle(self):
        jobs = self.capture_loads()
        self.controller._animation_cache.pop("attention")
        with (patch.object(self.controller, "_enqueue_animation_preloads",
                           side_effect=lambda: self.preload(self.controller)),
              patch("rabiroute_tray.desktop_pet_controller.is_foreground_fullscreen",
                    side_effect=[True, False, False])):
            self.controller._enqueue_animation_preloads()
            task, operation, completed = jobs[0]
            self.assertEqual(self.controller._preloading_state, "attention")
            self.controller._reconcile_fullscreen_visibility()
            self.assertIsNone(self.controller._preload_task)
            self.controller._reconcile_fullscreen_visibility()
            self.controller._reconcile_fullscreen_visibility()
            self.assertTrue(self.controller.visible)
            self.assertEqual(self.window.active_state, "idle")
            self.assertEqual(len(jobs), 2)
            self.assertEqual(self.controller._preloading_state, "attention")
            with self.assertRaises(CancelledError) as stopped:
                operation()
            completed(task, stopped.exception)
            self.assertIs(self.controller._preload_task, jobs[1][0])

    def test_standalone_binding_refresh_coalesces_changes_during_read(self):
        jobs = self.capture_loads()
        with patch.object(self.controller, "_load_binding", side_effect=lambda: self.read_binding(self.controller)):
            self.controller._load_binding()
            for _ in range(10):
                self.controller._desktop_settings_changed({"personaId": "sample"})
            self.assertEqual(len(jobs), 1)
            previous = self.controller._binding_snapshot
            task, _, completed = jobs[0]
            completed(task, replace(previous, pack_id="obsolete"))
            self.assertIs(self.controller._binding_snapshot, previous)
            self.assertEqual(len(jobs), 2)
            task, _, completed = jobs[1]
            current = replace(previous, enabled=False)
            completed(task, current)
            self.assertIs(self.controller._binding_snapshot, current)
            self.assertFalse(self.controller.visible)
            self.assertEqual(len(jobs), 2)

    def test_close_during_frame_read_stops_the_old_action(self):
        jobs = self.capture_loads()
        started, release = threading.Event(), threading.Event()
        calls = []
        action = self.controller._animation_cache.pop("attention")
        state = replace(action.state, asset_urls=tuple(f"/{i}.png" for i in range(40)))
        self.pack.states[state.name] = state

        def download(request, **_):
            calls.append(request.full_url)
            if len(calls) == 4:
                started.set()
            if not release.wait(8):
                raise TimeoutError("fixture did not release the four readers")
            return io.BytesIO(action.assets[0])

        # Keep the cancellation checks at the boundary between queued reads and HTTP.
        with patch("rabiroute_tray.desktop_pet_client.urlopen", side_effect=download), ThreadPoolExecutor(1) as worker:
            self.controller.set_state("attention")
            self.assertEqual(len(jobs), 1)
            task, operation, completed = jobs[0]
            future = worker.submit(operation)
            try:
                self.assertTrue(started.wait(8))
                self.controller.close()
            finally:
                release.set()
            with self.assertRaises(CancelledError) as stopped:
                future.result(timeout=8)
            completed(task, stopped.exception)
        self.assertEqual(len(calls), 4)
        self.assertEqual(self.controller._animation_cache, {})

    def test_pack_change_rejects_an_old_queued_preload(self):
        jobs = self.capture_loads()
        self.controller._animation_cache.clear()
        self.window.clear_prepared_animations()
        self.controller._queue_action_preloads(["attention"])
        task, operation, completed = jobs[0]
        self.controller._apply_binding(replace(self.controller._binding_snapshot, pack_id="next", enabled=False))
        with patch.object(self.controller._client, "load_animation", return_value=self.animations["attention"]) as load:
            with self.assertRaises(CancelledError) as stopped:
                operation()
            completed(task, stopped.exception)
            load.assert_not_called()
        self.assertIsNone(self.controller._preload_task)
        self.assertEqual(self.controller._animation_cache, {})

    def test_hide_then_show_does_not_publish_a_stale_catalog(self):
        jobs = self.capture_loads()
        self.controller._pack = None
        self.controller._load_catalog()
        first, operation, completed = jobs[0]
        self.controller.hide()
        self.controller.show()
        self.assertEqual(len(jobs), 2)
        current = self.controller._catalog_task
        self.assertIsNot(first, current)
        with patch.object(self.controller._client, "packs", return_value=(self.pack,)) as query:
            with self.assertRaises(CancelledError):
                operation()
            query.assert_not_called()
        completed(first, (self.pack,))
        self.assertIsNone(self.controller._pack)
        self.assertIs(self.controller._catalog_task, current)

    def test_persona_update_invalidates_an_older_binding_read(self):
        jobs = self.capture_loads()
        self.read_binding(self.controller)
        task, _, completed = jobs[0]
        older = self.controller._binding_snapshot
        newer = replace(older, enabled=False, pack_id="next")
        self.controller.update_persona("Updated", newer)
        completed(task, older)
        self.assertIs(self.controller._binding_snapshot, newer)
        self.assertEqual(self.controller._preferred_pack_id, "next")
        self.assertFalse(self.controller.visible)

    def test_reconnect_shares_roster_reads_and_keeps_standalone_binding_refresh(self):
        with (patch.object(self.controller, "_load_binding") as binding,
              patch.object(self.controller, "_load_dialogue") as dialogue):
            with patch.object(self.controller, "_owns_events", False):
                self.controller._event_connection_changed(True)
            binding.assert_not_called()
            dialogue.assert_called_once_with()
            self.controller._event_connection_changed(True)
            binding.assert_called_once_with()
            self.assertEqual(dialogue.call_count, 2)

    def test_late_binding_does_not_reopen_a_removed_pet(self):
        jobs = self.capture_loads()
        self.read_binding(self.controller)
        task, _, completed = jobs[0]
        binding = replace(self.controller._binding_snapshot, enabled=True, pack_id="late")
        self.controller.close()
        with patch.object(self.controller, "_apply_binding") as apply:
            completed(task, binding)
            apply.assert_not_called()
        self.read_binding(self.controller)
        self.assertEqual(len(jobs), 1)

    def test_startup_png_playback_buffers_and_resumes_without_replaying_the_prefix(self):
        action = self.animations["attention"]
        assets = action.assets * 3
        state = replace(action.state, asset_urls=tuple(f"/frame/{i}" for i in range(len(assets))))
        self.pack.states[state.name] = state
        self.controller._animation_cache.clear()
        self.window.clear_prepared_animations()
        self.window.show_placeholder("Loading")
        release_tail = threading.Event()
        finished = QSignalSpy(self.window.animation_finished)

        def get_frame(url, *, cancel=None):
            index = int(url.rsplit("/", 1)[1])
            if index >= 6 and not release_tail.wait(8):
                raise TimeoutError("The test did not release the remaining frames.")
            return assets[index]

        def wait_until(predicate):
            deadline = time.monotonic() + 4
            while not predicate() and time.monotonic() < deadline:
                QTest.qWait(10)
            self.assertTrue(predicate())

        with patch.object(self.controller._client, "_get", side_effect=get_frame):
            try:
                self.controller.set_state(state.name)
                wait_until(lambda: self.window._png_index >= 1)
                self.assertEqual(self.window.active_state, state.name)
                self.assertIsNotNone(self.controller._animation_task)
                self.assertEqual(len(self.window._png_frames), 6)
                for _ in range(6):
                    self.window._advance_png_frame()
                self.assertEqual(self.window._png_index, 5)
                self.assertFalse(self.window.animation_running)
                self.assertEqual(finished.count(), 0)
            finally:
                release_tail.set()
            wait_until(lambda: self.controller._animation_task is None)
            self.assertEqual(len(self.window._png_frames), len(assets))
            self.assertGreaterEqual(self.window._png_index, 5)
            self.assertTrue(self.window.animation_running)
            self.assertEqual(finished.count(), 0)

    def test_playing_alias_uses_inflight_preload_with_its_own_playback_rules(self):
        attention = self.animations["attention"]
        alias = replace(attention.state, name="aliased-attention", fps=6, next_state="thinking")
        self.pack.states[alias.name] = alias
        self.controller._animation_cache.clear()
        self.window.clear_prepared_animations()
        tasks = []

        def schedule(operation, completed, **_):
            task = object()
            tasks.append((task, operation, completed))
            return task

        with (patch("rabiroute_tray.desktop_pet_controller.start_qt_task", side_effect=schedule),
              patch.object(self.controller._client, "load_animation", return_value=attention) as load):
            self.controller._queue_action_preloads(["attention", alias.name])
            self.controller.set_state(alias.name)
            self.assertEqual(len(tasks), 1)
            task, operation, completed = tasks[0]
            completed(task, operation())
            self.assertEqual(len(tasks), 1)
            load.assert_called_once()

        self.assertEqual(self.window.active_state, alias.name)
        self.assertEqual(self.window._frame_interval(alias.fps), 167)
        self.assertFalse(self.window._png_loop)
        self.assertEqual(self.window._png_next_state, "thinking")
        self.assertIs(self.controller._animation_cache[alias.name].assets, attention.assets)
        self.assertEqual(len(self.window._prepared_png_frames), 1)

    def test_a_full_idle_loop_can_start_a_random_gesture_without_the_pack_delay(self):
        self.pack = replace(self.pack, idle_behavior=DesktopPetIdleBehavior(75, 180, ("attention",), 0, ""))
        self.controller._pack = self.pack
        self.controller._apply_binding(replace(self.controller._binding_snapshot, idle_rotation_enabled=True))
        self.controller.set_state("idle", restart=True)
        self.assertFalse(self.controller._idle_scheduler._random_timer.isActive())
        with patch.object(self.controller._idle_scheduler._random, "uniform", return_value=0.5):
            for _ in range(len(self.window._png_frames)):
                self.window._advance_png_frame()
        self.assertEqual(self.window.active_state, "attention")
        self.controller.set_state("idle")
        was_facing_left = self.window._facing_left
        with patch.object(self.controller._idle_scheduler._random, "uniform", return_value=0.82):
            for _ in range(len(self.window._png_frames)):
                self.window._advance_png_frame()
        self.assertNotEqual(self.window._facing_left, was_facing_left)

    def test_bound_work_switches_animation_and_bubble_and_finishes_cleanly(self):
        def emit(phase, **extra):
            self.controller._events.work_changed.emit({
                "roleId": "sample", "sessionKey": "session", "turnKey": "turn", "phase": phase, **extra,
            })
        emit("thinking", roleId="another")
        self.assertEqual(self.window.active_state, "idle")
        emit("thinking")
        self.assertEqual(self.window.active_state, "thinking")
        self.assertTrue(self.window._work_bubble.isVisible())
        emit("working", activity="editing", toolKey="first")
        emit("working", activity="command", toolKey="second")
        self.assertEqual(self.window._work_bubble_text, "正在运行命令")
        emit("reviewing", toolKey="second")
        self.assertEqual(self.window._work_bubble_text, "正在修改文件")
        emit("reviewing", toolKey="first")
        self.assertEqual(self.window._work_bubble_text, "正在整理结果")
        self.controller._companion_session = {"status": "active"}
        self.controller._present_work_bubble()
        self.assertFalse(self.window._work_bubble.isVisible())
        self.controller._companion_session = {}
        self.controller._present_work_bubble()
        self.assertTrue(self.window._work_bubble.isVisible())
        emit("cleared")
        self.assertEqual(self.window.active_state, "idle")
        self.assertFalse(self.window._work_bubble.isVisible())
        emit("working", toolKey="late")
        self.assertFalse(self.window._work_bubble.isVisible())
        emit("failed")
        self.assertEqual(self.window._work_bubble_text, "这轮遇到了问题")
        self.assertTrue(self.window._work_bubble.isVisible())

    def test_bound_work_wakes_automatic_rest_but_preserves_manual_rest(self):
        sleep = replace(self.animations["idle"], state=replace(self.animations["idle"].state, name="sleep"))
        self.pack = replace(self.pack, states={**self.pack.states, "sleep": sleep.state},
                            idle_behavior=DesktopPetIdleBehavior(0, 0, (), 60, "sleep"))
        self.controller._pack = self.pack
        self.controller._animation_cache["sleep"] = sleep
        self.controller._configure_idle_scheduler()

        def start_work(turn):
            self.controller._events.work_changed.emit({
                "roleId": "sample", "sessionKey": "session", "turnKey": turn, "phase": "thinking",
            })

        self.controller._idle_scheduler._request_sleep()
        self.assertEqual(self.window.active_state, "sleep")
        start_work("one")
        self.assertEqual(self.window.active_state, "thinking")
        self.assertTrue(self.window._work_bubble.isVisible())

        self.controller._toggle_sleep()
        self.assertEqual(self.window.active_state, "sleep")
        start_work("two")
        self.assertEqual(self.window.active_state, "sleep")
        self.assertFalse(self.window._work_bubble.isVisible())
        self.controller._toggle_sleep()
        self.assertEqual(self.window.active_state, "thinking")
        self.assertTrue(self.window._work_bubble.isVisible())

    def test_saved_click_pool_rotates_and_ignores_unavailable_actions(self):
        wave = LoadedDesktopPetAnimation(replace(self.animations["attention"].state, name="idle-wave"),
                                        self.animations["attention"].assets)
        self.pack = replace(self.pack, states={**self.pack.states, "idle-wave": wave.state})
        self.controller._pack = self.pack
        self.controller._animation_cache["idle-wave"] = wave
        self.controller._apply_binding(replace(self.controller._binding_snapshot,
                                               click_animations=("missing", "idle-wave", "attention")))
        self.controller._clicked()
        self.assertEqual(self.window.active_state, "idle-wave")
        self.controller._clicked()
        self.assertEqual(self.window.active_state, "attention")

    def test_lift_throw_and_airborne_loop_restore_context_only_after_landing(self):
        for name, loop, next_state in (("lift", False, "drag"), ("throw", False, "airborne"), ("airborne", True, "")):
            self.animations[name] = replace(self.animations["drag"], state=replace(
                self.animations["drag"].state, name=name, loop=loop, next_state=next_state))
        self.pack = replace(self.pack, states={name: action.state for name, action in self.animations.items()})
        self.controller._pack = self.pack
        self.controller._animation_cache = self.animations.copy()
        self.controller.set_state("thinking")
        self.window._drag_offset = QPoint()
        self.controller._drag_started()
        self.assertEqual(self.window.active_state, "lift")
        self.finish_reaction()
        self.assertEqual(self.window.active_state, "drag")
        self.window._flight = PetFlight(100, 100, 1000, -500)
        self.window.flight_started.emit()
        self.assertEqual(self.window.active_state, "throw")
        self.finish_reaction()
        self.assertEqual(self.window.active_state, "airborne")
        for _ in range(12):
            self.window._advance_png_frame()
        self.assertEqual(self.window.active_state, "airborne")
        self.assertTrue(self.window.animation_running)
        self.window._flight = None
        self.window._drag_offset = None
        self.controller._drag_finished()
        self.assertEqual(self.window.active_state, "thinking")

    def test_older_pack_keeps_drag_animation_during_flight(self):
        self.window._drag_offset = QPoint()
        self.controller._drag_started()
        self.window._flight = PetFlight(100, 100, 1000, -500)
        self.window.flight_started.emit()
        self.assertEqual(self.window.active_state, "drag")
        self.finish_reaction()
        self.assertEqual(self.window.active_state, "drag")

    def test_failed_scene_load_retries_the_current_scene_without_another_kind_change(self):
        states = {**self.pack.states, "attention": replace(self.pack.states["attention"], loop=True)}
        self.controller._pack = replace(self.pack, states=states, companion_states={"watch": "attention"})
        self.controller._companion_session = {"id": "session", "status": "active", "activityKind": "watch"}
        self.controller._requested_state = "attention"
        self.controller._animation_unavailable()
        self.assertEqual(self.controller._requested_state, "attention")
        with patch.object(self.controller, "_resume_context") as resume:
            self.assertTrue(self.controller._animation_retry_timer.isActive())
            self.controller._animation_retry_timer.timeout.emit()
            resume.assert_called_once_with()

    def reaction(self):
        return {"roleId": "sample", "sessionId": "session", "revision": 1,
                "expiresAt": time.time() * 1000 + 20000, "state": "attention", "text": "hello"}

    def test_click_returns_to_live_speech_and_repeated_snapshots_keep_frame(self):
        self.controller._speech_changed({"status": "playing"})
        self.window._advance_png_frame()
        self.controller._speech_changed({"status": "playing"})
        self.assertEqual(self.window._png_index, 1)
        self.controller._clicked()
        self.assertEqual(self.window.active_state, "attention")
        self.finish_reaction()
        self.assertEqual(self.window.active_state, "talking")
        self.controller._speech_changed({"status": "completed"})
        self.assertEqual(self.window.active_state, "idle")

    def test_each_click_restarts_attention_using_prepared_frames(self):
        self.controller._clicked()
        frames = self.window._png_frames
        self.window._advance_png_frame()
        self.assertEqual(self.window._png_index, 1)
        with patch.object(self.window, "_decode_png_frames", wraps=self.window._decode_png_frames) as decode:
            self.controller._clicked()
            self.assertEqual(self.window.active_state, "attention")
            self.assertEqual(self.window._png_index, 0)
            self.assertIs(self.window._png_frames, frames)
            decode.assert_not_called()
        self.finish_reaction()
        self.assertEqual(self.window.active_state, "idle")

    def test_click_squashes_the_incoming_action_during_the_transition(self):
        origin = self.window.geometry()
        QTest.mouseClick(self.window, Qt.MouseButton.LeftButton, pos=QPoint(20, 20))
        self.assertEqual(self.window.active_state, "attention")
        self.assertFalse(self.window._previous_frame.isHidden())
        animation = self.window._squash_animation
        self.assertEqual(animation.state(), animation.State.Running)
        self.assertEqual(animation.duration(), 220)
        self.assertEqual(self.window._transition.duration(), 180)
        self.assertAlmostEqual(self.window._transition.easingCurve().valueForProgress(.5), .8024, places=3)
        self.window._transition.setCurrentTime(20)
        self.assertEqual(self.window._travel_opacity.opacity(), 1)
        self.assertGreater(self.window._previous_opacity.opacity(), 0)
        self.assertLess(self.window._previous_opacity.opacity(), 1)
        self.assertTrue(self.window._png_timer.isActive())
        animation.setCurrentTime(99)
        self.assertAlmostEqual(self.window._label.squash_scale, .55)
        self.assertEqual(self.window._previous_frame.squash_scale, 1)
        self.assertEqual(self.window.geometry(), origin)
        animation.setCurrentTime(170)
        self.assertGreater(self.window._label.squash_scale, 1)
        animation.setCurrentTime(animation.duration())
        self.assertEqual(self.window._label.squash_scale, 1)

        self.window._locked = True
        QTest.mouseClick(self.window, Qt.MouseButton.LeftButton, pos=QPoint(20, 20))
        self.assertEqual(animation.state(), animation.State.Running)
        animation.setCurrentTime(99)
        self.window.hide()
        self.assertEqual(animation.state(), animation.State.Stopped)
        self.assertEqual(self.window._label.squash_scale, 1)
        self.assertEqual(self.window._previous_frame.squash_scale, 1)

    def test_click_waits_for_uncached_reaction_before_starting_squash(self):
        tasks = []

        def submit(_operation, completed, **_):
            task = object()
            tasks.append((task, completed))
            return task

        animation = self.controller._animation_cache.pop("attention")
        with patch("rabiroute_tray.desktop_pet_controller.start_qt_task", side_effect=submit):
            QTest.mouseClick(self.window, Qt.MouseButton.LeftButton, pos=QPoint(20, 20))
        self.assertEqual(self.window.active_state, "idle")
        motion = self.window._squash_animation
        self.assertEqual(motion.state(), motion.State.Stopped)
        task, completed = tasks[0]
        completed(task, self.controller._load_frames(
            self.pack, "attention", self.window._target_size(self.pack), cached=animation))
        self.assertEqual(self.window.active_state, "attention")
        self.assertEqual(motion.state(), motion.State.Running)
        self.assertIsNone(self.controller._pending_click_animation)

    def test_blocked_idle_request_rearms_after_menu_closes(self):
        scheduler = self.controller._idle_scheduler
        scheduler.configure(DesktopPetIdleBehavior(1, 1, ("attention",)))
        scheduler.set_active(True)
        menu = QMenu(self.window)
        self.controller._context_menu = menu
        scheduler._request_random_animation()
        self.assertEqual(self.window.active_state, "idle")
        self.assertEqual(scheduler._current_state, "idle")
        self.assertTrue(scheduler._random_timer.isActive())
        self.controller._context_menu = None
        scheduler._request_random_animation()
        self.assertEqual(self.window.active_state, "attention")
        self.finish_reaction()
        self.assertEqual(self.window.active_state, "idle")
        self.assertTrue(scheduler._random_timer.isActive())
        menu.deleteLater()

    def test_companion_disconnect_restores_idle_scheduling(self):
        concerned = replace(self.animations["attention"], state=replace(self.animations["attention"].state, name="concerned"))
        self.controller._pack = replace(self.pack, states={**self.pack.states, "concerned": concerned.state},
                                        idle_behavior=DesktopPetIdleBehavior(1, 1, ("attention",)))
        self.controller._animation_cache["concerned"] = concerned
        scheduler = self.controller._idle_scheduler
        scheduler.configure(DesktopPetIdleBehavior(1, 1, ("attention",)))
        scheduler.set_active(False)
        self.controller._companion_session = {"id": "session", "status": "active"}
        self.controller._event_connection_changed(False)
        self.assertTrue(scheduler._active)
        self.assertEqual(self.window.active_state, "concerned")
        self.finish_reaction()
        self.assertEqual(self.window.active_state, "idle")
        self.assertTrue(scheduler._random_timer.isActive())

    def test_drag_does_not_emit_click_on_release(self):
        clicked = QSignalSpy(self.window.clicked)
        started = QSignalSpy(self.window.drag_started)
        finished = QSignalSpy(self.window.drag_finished)
        QTest.mousePress(self.window, Qt.MouseButton.LeftButton, pos=QPoint(10, 10))
        QTest.mouseMove(self.window, QPoint(50, 50), delay=1)
        self.assertEqual(self.window.active_state, "drag")
        with patch.object(self.window, "_start_squash", wraps=self.window._start_squash) as squash:
            QTest.mouseRelease(self.window, Qt.MouseButton.LeftButton, pos=QPoint(50, 50))
            squash.assert_not_called()
        QTest.qWait(230)
        self.assertEqual(clicked.count(), 0)
        self.assertEqual(started.count(), 1)
        self.assertEqual(finished.count(), 1)
        self.assertEqual(self.window.active_state, "idle")

    def test_speech_ending_during_drag_does_not_restore_stale_talking(self):
        self.controller._speech_changed({"status": "playing"})
        self.controller._drag_started()
        self.controller._speech_changed({"status": "completed"})
        self.assertEqual(self.window.active_state, "drag")
        self.controller._drag_finished()
        self.assertEqual(self.window.active_state, "idle")

    def test_companion_snapshots_and_reactions_do_not_cancel_explicit_walk(self):
        self.controller._agent_motion.command = {"requestId": "sample-command"}
        self.window.travel_to(QPoint(160, 100), "move")
        self.controller._companion_session = {"id": "session", "revision": 1, "version": 1, "status": "active"}
        with patch.object(self.controller._companion, "accept"):
            self.controller._companion_changed({"roleId": "sample", "session": {
                **self.controller._companion_session, "version": 2}})
        self.controller._companion_reaction(self.reaction())
        self.controller._speech_changed({"status": "playing"})
        self.assertTrue(self.window.travelling)
        self.assertEqual(self.window.active_state, "move")
        finish_walk(self.window)
        self.assertEqual(self.window.active_state, "talking")
        self.controller._agent_motion.command = None

    def test_lower_priority_reaction_is_dropped_without_resetting_speech(self):
        self.controller._companion_session = {"id": "session", "revision": 1}
        self.controller._speech_changed({"status": "playing"})
        self.window._advance_png_frame()
        self.controller._companion_reaction(self.reaction())
        self.assertEqual(self.window.active_state, "talking")
        self.assertEqual(self.window._png_index, 1)
        self.controller._speech_changed({"status": "completed"})
        self.assertEqual(self.window.active_state, "idle")

    def test_drag_and_travel_do_not_restore_an_interrupted_looping_reaction(self):
        self.controller._request_reaction("thinking")
        self.controller._drag_started()
        self.controller._drag_finished()
        self.assertEqual(self.window.active_state, "idle")
        self.controller._request_reaction("thinking")
        self.controller._state_before_travel = "thinking"
        self.window.travel_to(QPoint(160, 100), "move")
        finish_walk(self.window)
        self.assertEqual(self.window.active_state, "idle")

    def test_looping_companion_reaction_expires_and_does_not_count_as_user_activity(self):
        self.controller._companion_session = {"id": "session", "revision": 1}
        previous_activity = self.controller._idle_scheduler._last_activity_at
        self.controller._companion_reaction({**self.reaction(), "state": "thinking", "expiresAt": time.time() * 1000 + 70})
        self.assertEqual(self.window.active_state, "thinking")
        QTest.qWait(130)
        self.assertEqual(self.window.active_state, "idle")
        self.assertEqual(self.controller._idle_scheduler._last_activity_at, previous_activity)

    def test_bad_action_preserves_current_frame_and_clock(self):
        self.window._advance_png_frame()
        old_frame = self.window._label.pixmap().cacheKey()
        bad_state = replace(self.animations["attention"].state, asset_urls=("/broken.png",))
        bad = LoadedDesktopPetAnimation(bad_state, (b"bad png",))
        self.assertFalse(self.window.play(self.pack, bad))
        self.assertEqual(self.window.active_state, "idle")
        self.assertEqual(self.window._label.pixmap().cacheKey(), old_frame)
        self.assertTrue(self.window.animation_running)

    def test_reduced_motion_changes_state_and_direction_without_an_overlay_or_squash(self):
        with patch("rabiroute_tray.desktop_pet_window.allows_motion", return_value=False):
            self.controller.set_state("talking")
            self.assertEqual(self.window.active_state, "talking")
            self.assertTrue(self.window._previous_frame.isHidden())
            self.window.play_click_feedback()
            self.assertEqual(self.window._squash_animation.state(), self.window._squash_animation.State.Stopped)
            self.assertEqual(self.window._label.squash_scale, 1.0)
            previous = self.window._facing_left
            self.window.turn_around()
            self.assertNotEqual(self.window._facing_left, previous)
            self.assertIsNone(self.window._turn_scale)

    def test_transition_retains_old_frame_and_walking_clears_overlay(self):
        self.controller.set_state("talking")
        self.assertFalse(self.window._previous_frame.pixmap().isNull())
        QTest.qWait(180)
        self.assertFalse(self.window._previous_frame.isVisible())
        self.controller.set_state("idle")
        self.window.travel_to(QPoint(160, 100), "move")
        self.assertFalse(self.window._previous_frame.isVisible())
        self.assertEqual(self.window._travel_opacity.opacity(), 1)
        self.assertFalse(self.window._png_timer.isActive())

    def test_overdue_transition_clears_on_the_first_event_turn(self):
        self.controller.set_state("talking")
        animation = self.window._transition
        finished = QSignalSpy(animation.finished)
        self.assertEqual(animation.duration(), 120)
        # Keep the event loop idle until the original deadline has passed.
        QTest.qSleep(animation.duration() + 15)
        self.assertEqual(animation.currentTime(), 0)
        self.app.processEvents()
        self.assertEqual(finished.count(), 1)
        self.assertEqual(animation.currentTime(), animation.duration())
        self.assertFalse(self.window._previous_frame.isVisible())
        self.assertTrue(self.window._previous_frame.pixmap().isNull())
        self.assertEqual(self.window._previous_opacity.opacity(), 0)
        self.assertTrue(self.window._png_timer.isActive())

    def test_expiring_transition_can_restart_in_the_same_finished_signal(self):
        window = self.window
        self.controller.set_state("talking")
        animation = window._transition
        deadline = window._transition_deadline
        self.assertTrue(deadline.isSingleShot())
        self.assertEqual(deadline.timerType(), Qt.TimerType.PreciseTimer)
        self.assertEqual(deadline.interval(), 120)

        def restart():
            window.play(self.pack, self.animations["attention"], click_feedback=True)

        animation.finished.connect(restart)
        try:
            deadline.timeout.emit()
        finally:
            animation.finished.disconnect(restart)
        self.assertEqual(window.active_state, "attention")
        self.assertEqual(animation.state(), animation.State.Running)
        self.assertEqual(animation.currentTime(), 0)
        self.assertTrue(deadline.isActive())
        self.assertEqual(deadline.interval(), 180)
        self.assertTrue(window._previous_frame.isVisible())
        animation.setCurrentTime(120)
        self.assertGreater(window._previous_opacity.opacity(), 0)
        animation.setCurrentTime(180)
        self.assertFalse(deadline.isActive())
        self.assertFalse(window._previous_frame.isVisible())

    def test_transition_deadline_is_cancelled_on_walk_or_hide(self):
        window = self.window
        self.controller.set_state("talking")
        deadline = window._transition_deadline
        self.assertTrue(deadline.isActive())
        window.travel_to(QPoint(160, 100), "move")
        self.assertFalse(deadline.isActive())
        self.assertFalse(window._previous_frame.isVisible())
        window.cancel_travel()
        window.play(self.pack, self.animations["idle"])
        window.play(self.pack, self.animations["talking"])
        self.assertTrue(deadline.isActive())
        window.hide()
        self.assertFalse(deadline.isActive())
        self.assertFalse(window._previous_frame.isVisible())

    def test_incoming_action_plays_immediately_while_previous_frame_fades(self):
        self.window._advance_png_frame()
        previous_frame = self.window._label.pixmap().cacheKey()
        action = self.animations["attention"]
        self.assertTrue(self.window.play(self.pack, action))
        self.assertTrue(self.window.animation_running)
        self.assertTrue(self.window._png_timer.isActive())
        self.assertEqual(self.window._png_index, 0)
        self.assertEqual(self.window._travel_opacity.opacity(), 1)
        initial_opacity = self.window._previous_opacity.opacity()
        self.assertGreater(initial_opacity, 0)
        self.assertLess(initial_opacity, .5)
        transition = self.window._transition
        duration = transition.duration()
        transition.setCurrentTime(duration // 2)
        self.window._advance_png_frame()
        self.assertEqual(self.window._png_index, 1)
        self.assertEqual(self.window._previous_frame.pixmap().cacheKey(), previous_frame)
        self.assertEqual(self.window._travel_opacity.opacity(), 1)
        self.assertAlmostEqual(self.window._previous_opacity.opacity(), initial_opacity / 2)
        self.window.cancel_travel()
        self.assertAlmostEqual(self.window._previous_opacity.opacity(), initial_opacity / 2)
        transition.setCurrentTime(duration)
        self.assertTrue(self.window._png_timer.isActive())
        self.assertEqual(self.window._png_index, 1)
        self.assertTrue(self.window._previous_frame.isHidden())
        self.assertTrue(self.window.play(self.pack, action))
        self.assertTrue(self.window._previous_frame.isHidden())
        self.assertTrue(self.window._png_timer.isActive())

    def test_previous_frame_fades_visibly_even_where_the_two_frames_overlap(self):
        self.assertTrue(self.window.play(self.pack, self.animations["attention"]))
        width, height = self.window.width(), self.window.height()
        previous = QPixmap(width, height)
        previous.fill(QColor("red"))
        self.window._previous_frame.set_frame(previous, mirrored=False)
        incoming = QPixmap(width // 2, height)
        incoming.fill(QColor("blue"))
        self.window._label.set_frame(incoming, mirrored=False)
        transition = self.window._transition
        center = self.window.rect().center()
        first_pixel = self.window.grab().toImage().pixelColor(center)
        self.assertEqual(first_pixel.alpha(), 255)
        self.assertGreater(first_pixel.red(), 0)
        self.assertGreater(first_pixel.blue(), first_pixel.red())
        transition.setCurrentTime(transition.duration() // 2)
        image = self.window.grab().toImage()
        middle_pixel = image.pixelColor(center)
        self.assertGreater(middle_pixel.red(), 0)
        self.assertLess(middle_pixel.red(), first_pixel.red())
        edge = image.pixelColor(1, height // 2)
        self.assertEqual(edge.red(), 255)
        self.assertGreater(edge.alpha(), 0)
        self.assertLess(edge.alpha(), 255)
        transition.setCurrentTime(transition.duration())
        self.assertEqual(self.window.grab().toImage().pixelColor(center), QColor("blue"))

    def test_manual_rest_works_when_automatic_idle_actions_are_off(self):
        self.animations["sleep"] = replace(
            self.animations["idle"], state=replace(self.animations["idle"].state, name="sleep"))
        self.pack = replace(
            self.pack,
            states={name: action.state for name, action in self.animations.items()},
            idle_behavior=DesktopPetIdleBehavior(10, 20, ("attention",), 60, "sleep"),
        )
        self.controller._pack = self.pack
        self.controller._animation_cache = self.animations.copy()
        binding = replace(self.controller._binding_snapshot, auto_sleep_enabled=False, random_idle_enabled=False)
        self.controller._apply_binding(binding)
        scheduler = self.controller._idle_scheduler
        self.assertFalse(scheduler._random_timer.isActive())
        self.assertFalse(scheduler._sleep_timer.isActive())

        self.controller._toggle_sleep()
        self.assertEqual(self.window.active_state, "sleep")
        self.controller._clicked()
        self.assertEqual(self.window.active_state, "idle")
        self.controller._toggle_sleep()
        self.controller._drag_started()
        self.assertEqual(self.window.active_state, "drag")
        self.controller._drag_finished()
        self.assertEqual(self.window.active_state, "idle")

        self.controller._apply_binding(replace(binding, random_idle_enabled=True, auto_sleep_enabled=True))
        self.assertTrue(scheduler._random_timer.isActive())
        self.assertTrue(scheduler._sleep_timer.isActive())

    def test_gif_obeys_pack_loop_and_next_with_original_frame_durations(self):
        stream = io.BytesIO()
        Image.new("RGBA", (32, 32), "red").save(stream, format="GIF", save_all=True,
            append_images=[Image.new("RGBA", (32, 32), "blue")], duration=[80, 160], loop=0)
        state = replace(self.animations["attention"].state, kind="gif", asset_urls=("/sample.gif",))
        pack = replace(self.pack, pack_id="gif", states={"attention": state})
        self.controller.window.animation_finished.disconnect(self.controller._animation_finished)
        finished = QSignalSpy(self.window.animation_finished)
        self.assertTrue(self.window.play(pack, LoadedDesktopPetAnimation(state, (stream.getvalue(),))))
        self.assertEqual(self.window._png_frame_delays, (80, 160))
        self.window._advance_png_frame()
        self.window._advance_png_frame()
        self.assertEqual(finished.count(), 1)
        self.assertFalse(self.window.animation_running)

    def test_idle_actions_avoid_two_recent_choices_when_pool_allows(self):
        class FirstChoice:
            def choice(self, values): return values[0]
            def uniform(self, start, end): return start
        scheduler = DesktopPetIdleScheduler(random_source=FirstChoice())
        scheduler.configure(DesktopPetIdleBehavior(1, 2, ("a", "b", "c"), 900, "sleep"))
        scheduler.set_active(True)
        chosen = []
        scheduler.animation_requested.connect(chosen.append)
        for _ in range(4):
            scheduler.state_started("idle")
            scheduler._request_random_animation()
        self.assertEqual(chosen, ["a", "b", "c", "a"])
        scheduler.stop()

    def test_size_menu_previews_without_rebuilding_until_entire_menu_closes(self):
        menu = QMenu(self.window)
        scale_menu = self.controller._add_scale_control(menu)
        slider = scale_menu.findChild(QSlider)
        self.assertEqual(scale_menu.title(), "大小：50%")
        self.assertEqual((slider.minimum(), slider.maximum(), slider.singleStep()), (10, 200, 1))
        frames = self.window._png_frames
        cached = self.window._prepared_png_frames.copy()
        self.window._advance_png_frame()
        with patch.object(self.window, "_decode_png_frames", wraps=self.window._decode_png_frames) as decode:
            for value in range(10, 201):
                slider.setValue(value)
            slider.setValue(10)
            self.assertEqual(scale_menu.title(), "大小：10%")
            self.assertTrue(any(label.text() == "当前大小：10%" for label in scale_menu.findChildren(QLabel)))
            self.assertEqual(self.controller._scale, 0.5)
            self.assertEqual(self.window._scale, 0.5)
            self.assertIs(self.window._png_frames, frames)
            self.assertEqual(self.window._prepared_png_frames, cached)
            self.assertEqual(self.window._png_index, 1)
            self.assertEqual(self.window.size(), self.window._preview_size())
            self.assertLessEqual(self.window._label.pixmap().width(), self.window.width())
            self.assertTrue(self.window._png_timer.isActive())
            slider.sliderReleased.emit()
            scale_menu.aboutToHide.emit()
            QTest.qWait(160)
            decode.assert_not_called()
            self.controller._persist.assert_not_called()
            self.controller._enqueue_animation_preloads.assert_not_called()
            menu.aboutToHide.emit()
            self.assertEqual(self.controller._scale, 0.5)
            self.app.processEvents()
            self.assertEqual(self.controller._display_height_px, 51.2)
            self.assertIsNone(self.window._scale_preview)
            decode.assert_called_once()
            self.controller._persist.assert_called_once_with(self.controller, {"displayHeightPx": 51.2, "placement": self.window.placement()})
            self.controller._enqueue_animation_preloads.assert_called_once()
        menu.deleteLater()

    def test_scale_preview_returning_to_original_does_not_rebuild_or_save(self):
        menu = QMenu(self.window)
        slider = self.controller._add_scale_control(menu).findChild(QSlider)
        original_position = self.window.pos()
        with patch.object(self.window, "play") as play:
            slider.setValue(200)
            slider.setValue(50)
            menu.aboutToHide.emit()
            self.app.processEvents()
            self.assertIsNone(self.window._scale_preview)
            self.assertEqual(self.window.pos(), original_position)
            play.assert_not_called()
            self.controller._persist.assert_not_called()
        menu.deleteLater()

    def test_unedited_menu_does_not_overwrite_new_binding_scale(self):
        menu = QMenu(self.window)
        self.controller._add_scale_control(menu)
        self.controller._scale = 0.75
        menu.aboutToHide.emit()
        self.app.processEvents()
        self.assertEqual(self.controller._scale, 0.75)
        self.controller._persist.assert_not_called()
        menu.deleteLater()

    def test_queued_resize_does_not_apply_after_controller_shutdown(self):
        menu = QMenu(self.window)
        slider = self.controller._add_scale_control(menu).findChild(QSlider)
        slider.setValue(20)
        menu.aboutToHide.emit()
        self.controller.close()
        with patch.object(self.controller, "_set_display_height") as apply:
            self.app.processEvents()
            apply.assert_not_called()
        menu.deleteLater()

    def test_ten_percent_size_is_not_clamped_to_sixty_four_pixels(self):
        self.controller._set_display_height(51.2)
        target = self.window._target_size(replace(self.pack, canvas_width=512, canvas_height=512))
        self.assertEqual((target.width(), target.height()), (51, 51))

    def test_fixed_height_keeps_different_canvas_sizes_at_same_percentage(self):
        square = replace(self.pack, canvas_width=512, canvas_height=512)
        wide = replace(self.pack, canvas_width=320, canvas_height=180)
        self.controller._pack = wide
        menu = QMenu(self.window)
        action = self.controller._add_scale_control(menu)
        self.assertEqual(action.title(), "大小：18%")
        self.assertEqual(self.window._target_size(wide).height(), 90)
        self.controller._set_display_height(256)
        self.assertEqual(self.window._target_size(square).toTuple(), (256, 256))
        self.assertEqual(self.window._target_size(wide).toTuple(), (455, 256))
        menu.deleteLater()

    def test_transparent_webp_keeps_both_frames_when_the_cache_evicts_another_action(self):
        buf = io.BytesIO()
        first = Image.new("RGBA", (32, 32))
        first.putpixel((8, 8), (20, 70, 190, 110))
        second = first.copy()
        second.putpixel((18, 18), (100, 150, 210, 200))
        first.save(buf, format="WEBP", save_all=True, append_images=[second],
                   lossless=True, duration=[40, 70])
        state = replace(self.animations["attention"].state, kind="webp", asset_urls=("/attention.webp",))
        webp = LoadedDesktopPetAnimation(state, (buf.getvalue(),))
        with patch("rabiroute_tray.desktop_pet_window._PREPARED_FRAME_BUDGET", 1):
            self.assertTrue(self.window.play(self.pack, webp))
        self.assertEqual(tuple(self.window._png_frame_delays), (40, 70))
        self.assertEqual(len(self.window._png_frames), 2)
        self.assertTrue(self.window.has_decoded_frames(self.pack, webp))
        self.assertFalse(self.window.has_decoded_frames(self.pack, self.animations["idle"]))
        self.assertTrue(self.window._png_frames[0].toImage().hasAlphaChannel())

    def test_loop_restarts_after_last_frame_without_stopping_timer(self):
        count = len(self.window._png_frames)
        for _ in range(count):
            self.window._advance_png_frame()
        self.assertEqual(self.window._png_index, 0)
        self.assertTrue(self.window._png_timer.isActive())


if __name__ == "__main__":
    unittest.main()
