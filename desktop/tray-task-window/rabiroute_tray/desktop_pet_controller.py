from __future__ import annotations

import time
import math
import random
import logging
from collections import deque
from collections.abc import Callable, Iterable
from concurrent.futures import CancelledError
from dataclasses import replace
from threading import Event, Lock
from urllib.error import HTTPError, URLError
from urllib.parse import quote

from PySide6.QtCore import QObject, QPoint, QRect, QSize, Qt, QTimer, QUrl, Signal
from PySide6.QtGui import QDesktopServices
from PySide6.QtWidgets import QApplication, QLabel, QMenu, QSlider, QVBoxLayout, QWidget, QWidgetAction

from .desktop_pet_client import DESKTOP_PET_BASE_HEIGHT_PX, DesktopPetBinding, DesktopPetClient, DesktopPetIdleBehavior, DesktopPetModeAnimationSet, DesktopPetPack, DesktopPetWorkBindingMissing, LoadedDesktopPetAnimation
from .desktop_pet_frames import (
    MOTION_FRAME_STATES, DesktopPetFrames, FrameSource, decode_desktop_pet_frames,
    frame_source, prepare_desktop_pet_frames,
)
from .desktop_pet_events import DesktopPetEventStream
from .desktop_pet_companion import DesktopPetCompanion
from .desktop_pet_companion_notice import CompanionFailureNotice
from .desktop_pet_speech import DesktopPetSpeech
from .desktop_pet_assistant import AssistantPresentation
from .desktop_pet_dialogue import DesktopPetDialogue
from .desktop_pet_bubble_settings import DesktopPetBubbleSettings
from .desktop_pet_fullscreen import is_foreground_fullscreen
from .desktop_pet_idle import DesktopPetIdleScheduler
from .desktop_pet_work import DesktopPetWork, WORK_PHASE_ACTIONS, WORK_TERMINAL_PHASES
from .desktop_pet_motion import corner_positions, foreground_window, logical_bounds, matches_monitor, travel_kind
from .desktop_pet_window import DesktopPetWindow
from .desktop_pet_agent_motion import DesktopPetAgentMotion
from .qt_async import QtAsyncTask, start_qt_task
from .theme import apply_menu_theme_for_application

_LOGGER = logging.getLogger(__name__)
_STARTUP_FRAME_BATCH_SIZE = 6
_CATALOG_RETRY_INITIAL_MS = 1500
_CATALOG_RETRY_MAX_MS = 30000
_DEFAULT_CLICK_ANIMATIONS = ("attention", "idle-wave", "idle-pout", "idle-cover-mouth")


DESKTOP_PET_STATE_LABELS = {
    "idle": "待机",
    "thinking": "思考",
    "talking": "说话",
    "success": "完成",
    "concerned": "担心",
    "attention": "回应",
    "sleep": "睡觉",
    "drag": "拖动",
    "lift": "提起",
    "throw": "抛出",
    "airborne": "空中待机",
    "move": "走路",
    "run": "奔跑",
    "teleport-out": "传送离开",
    "teleport-in": "传送抵达",
    "idle-reading": "读书",
    "idle-wave": "挥手",
    "idle-pout": "噘嘴",
    "idle-cover-mouth": "捂嘴",
    "companion-watch": "陪你看视频",
    "companion-play": "陪你玩游戏",
    "companion-work": "陪你工作",
}

def desktop_pet_state_label(state_name: str) -> str:
    """Keep Manager state keys stable while giving common actions clear menu text."""
    return DESKTOP_PET_STATE_LABELS.get(state_name, state_name)


class DesktopPetController(QObject):
    visibility_changed = Signal(bool)
    click_through_changed = Signal(bool)

    def __init__(
        self,
        manager_url: str,
        persona_id: str,
        open_persona: Callable[[str], None],
        *,
        persona_name: str | None = None,
        initial_binding: DesktopPetBinding | None = None,
        event_stream: DesktopPetEventStream | None = None,
        speech_event_stream: DesktopPetEventStream | None = None,
        default_slot: int = 0,
        companion: DesktopPetCompanion | None = None,
    ) -> None:
        super().__init__()
        self.persona_id = persona_id
        self.persona_name = str(persona_name or persona_id)
        self.window = DesktopPetWindow(self.persona_name, default_slot)
        self.window.clicked.connect(self._clicked)
        self.window.work_session_requested.connect(self._open_work_session)
        self.window.work_settings_requested.connect(self._open_work_settings)
        self.window.double_clicked.connect(self._double_clicked)
        self.window.animation_finished.connect(self._animation_finished)
        self.window.animation_looped.connect(self._animation_looped)
        self.window.placement_changed.connect(self._save_placement)
        self.window.context_menu_requested.connect(self._show_context_menu)
        self.window.drag_started.connect(self._drag_started)
        self.window.flight_started.connect(self._throw_started)
        self.window.drag_finished.connect(self._drag_finished)
        self.window.travel_phase_changed.connect(self._travel_phase_changed)
        self.window.travel_result.connect(self._travel_finished)
        self._application = QApplication.instance()
        if self._application is not None:
            self._application.screenRemoved.connect(self._screen_removed)
        self._open_persona = open_persona
        self._client = DesktopPetClient(manager_url, persona_id)
        self._dialogue = DesktopPetDialogue()
        self._dialogue_task: QtAsyncTask | None = None
        self._dialogue_reload_pending = False
        self._idle_line_timer = QTimer(self)
        self._idle_line_timer.setSingleShot(True)
        self._idle_line_timer.timeout.connect(self._show_idle_line)
        self._last_idle_line = ""
        self._events = event_stream or DesktopPetEventStream(manager_url)
        self._assistant_presentation = AssistantPresentation(persona_id)
        self._events.voice_assistant_presentation.connect(self._assistant_changed)
        self._speech_events = speech_event_stream or DesktopPetEventStream(manager_url, path="/api/speech/events")
        self._owns_speech_events = speech_event_stream is None
        self._speech_job: dict = {}
        self._speech = DesktopPetSpeech(manager_url, persona_id, self._speech_events, self)
        self._speech.changed.connect(self._speech_changed)
        self._owns_events = event_stream is None
        self._events.work_ended.connect(self._work_ended)
        self._work = DesktopPetWork()
        self._work_phase = ""
        self._opening_work_session = False
        self._work_played_completion = False
        self._work_timer = QTimer(self)
        self._work_timer.setSingleShot(True)
        self._work_timer.timeout.connect(self._refresh_work)
        self._events.work_changed.connect(self._work_changed)
        self._seen_panel_messages: deque[str] = deque(maxlen=128)
        self._pending_panel_messages: deque[str] = deque(maxlen=32)
        self._panel_message_timer = QTimer(self)
        self._panel_message_timer.setSingleShot(True)
        self._panel_message_timer.timeout.connect(self._show_next_panel_message)
        self._events.role_panel_message.connect(self._role_panel_message)
        self._companion_session: dict = {}
        self._companion_failure_notice = CompanionFailureNotice()
        self._owns_companion = companion is None
        self._companion = companion if companion is not None else DesktopPetCompanion(manager_url, persona_id, self)
        self._companion.changed.connect(self._companion_changed)
        self._companion.failed.connect(self._companion_failed)
        if self._owns_companion:
            self._events.companion_changed.connect(self._companion_changed)
        self._events.companion_reaction.connect(self._companion_reaction)
        self._events.connection_changed.connect(self._event_connection_changed)
        self._events.settings_changed.connect(self._desktop_settings_changed)
        if self._owns_events:
            self._events.start()
        self._agent_motion = DesktopPetAgentMotion(self, manager_url, self._events)
        self._pack: DesktopPetPack | None = None
        self._idle_scheduler = DesktopPetIdleScheduler(self)
        self._idle_scheduler.animation_requested.connect(self._idle_action)
        self._idle_scheduler.turn_requested.connect(self.window.turn_around)
        self._idle_behavior_snapshot: DesktopPetIdleBehavior | None = None
        self._last_click_state = ""
        self._read_stops: dict[QtAsyncTask, Event] = {}
        self._catalog_task: QtAsyncTask | None = None
        self._catalog_retry_delay = _CATALOG_RETRY_INITIAL_MS
        self._catalog_retry_timer = QTimer(self)
        self._catalog_retry_timer.setSingleShot(True)
        self._catalog_retry_timer.timeout.connect(self._load_catalog)
        self._animation_task: QtAsyncTask | None = None
        self._preload_task: QtAsyncTask | None = None
        self._binding_snapshot: DesktopPetBinding | None = None
        self._animation_cache: dict[str, LoadedDesktopPetAnimation] = {}
        self._preload_queue: deque[str] = deque()
        self._preload_scope: tuple | None = None
        self._preloading_state = ""
        self._preloading_source: tuple[DesktopPetPack, FrameSource] | None = None
        self._requested_state = "idle"
        self._pending_click_animation: tuple[DesktopPetPack, str] | None = None
        self._auto_rest_active = False
        self._animation_retry_delay = 1500
        self._animation_retry_timer = QTimer(self)
        self._animation_retry_timer.setSingleShot(True)
        self._animation_retry_timer.timeout.connect(self._resume_context)
        self._state_before_drag = "idle"
        self._state_before_travel = "idle"
        self._transient_state = ""
        self._reaction_timer = QTimer(self)
        self._reaction_timer.setSingleShot(True)
        self._reaction_timer.timeout.connect(self._resume_context)
        self._closed = False
        self._manual_pause_until = 0.0
        self._wander_unavailable_action: tuple[str, str] | None = None
        self._random = random.Random()
        self._wander_timer = QTimer(self)
        self._wander_timer.setSingleShot(True)
        self._wander_timer.timeout.connect(self._attempt_wander)
        self._click_through = False
        self._preferred_pack_id = ""
        self._binding_task: QtAsyncTask | None = None
        self._binding_reload_pending = False
        self._settings_lock = Lock()
        self._settings_saving = False
        self._pending_settings_patch: dict[str, object] = {}
        self._style_revision = 0
        self._style_binding: DesktopPetBinding | None = None
        self._scale = 0.5
        self._display_height_px: float | None = None
        self._opacity = 1.0
        self._always_on_top = True
        self._locked = False
        self._bubble_enabled = True
        self._fps_cap = 15
        self._context_menu: QMenu | None = None
        self._muted_until = 0.0
        self._hidden_for_fullscreen = False
        self._fullscreen_timer = QTimer(self)
        self._fullscreen_timer.setSingleShot(True)
        self._fullscreen_timer.timeout.connect(self._reconcile_fullscreen_visibility)
        self._fullscreen_timer.start(1500)
        if initial_binding is None:
            self._load_binding()
        else:
            self._apply_binding(initial_binding)
        if self._owns_speech_events:
            self._speech_events.start()
        self._speech.reconnect()
        self._load_dialogue()
        # Shared streams may already be connected before the roster creates this controller.
        if self._companion.session:
            self._companion_changed({"roleId": persona_id, "session": self._companion.session})
        self._companion.reconnect()

    @property
    def _hide_on_fullscreen(self) -> bool:
        binding = self._binding_snapshot
        return not self._companion_session and (binding is None or binding.hide_on_fullscreen)

    @property
    def visible(self) -> bool:
        return self.window.isVisible()

    def toggle(self) -> None:
        if self.visible:
            self.hide()
        else:
            self.show()

    def show(self) -> None:
        if self._closed or not self._preferred_pack_id:
            return
        self._cancel_binding_read()
        self._hidden_for_fullscreen = False
        self.window.show_on_desktop()
        self._configure_idle_scheduler()
        self._idle_scheduler.note_activity()
        self.visibility_changed.emit(True)
        self._resume_pack()
        self._persist({"enabled": True})
        self._arm_wander()

    def _resume_pack(self) -> None:
        if self._pack is None:
            self._load_catalog()
        else:
            self._resume_context(self._requested_state)
            self._enqueue_animation_preloads()

    def hide(self) -> None:
        if self._closed:
            return
        self._cancel_binding_read()
        self._cancel_pack_reads()
        self._reaction_timer.stop()
        self._transient_state = ""
        self._pending_click_animation = None
        self._hidden_for_fullscreen = False
        self._idle_scheduler.set_active(False)
        self.window.cancel_travel()
        self._wander_timer.stop()
        self.window.hide()
        self.window.stop_animation()
        self.visibility_changed.emit(False)
        self._persist({"enabled": False})

    def set_click_through(self, enabled: bool) -> None:
        self._click_through = bool(enabled)
        self.window.set_click_through(self._click_through)
        self._present_work_bubble()
        self.click_through_changed.emit(self._click_through)
        self._persist({"clickThrough": self._click_through})

    def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        self._cancel_binding_read()
        self._cancel_pack_reads()
        self._events.voice_assistant_presentation.disconnect(self._assistant_changed)
        self._events.role_panel_message.disconnect(self._role_panel_message)
        self._events.work_changed.disconnect(self._work_changed)
        self._events.settings_changed.disconnect(self._desktop_settings_changed)
        self._work_timer.stop()
        self._idle_line_timer.stop()
        self._panel_message_timer.stop()
        self._pending_panel_messages.clear()
        self._reaction_timer.stop()
        self._companion.changed.disconnect(self._companion_changed)
        self._companion.failed.disconnect(self._companion_failed)
        self._events.companion_reaction.disconnect(self._companion_reaction)
        self._events.connection_changed.disconnect(self._event_connection_changed)
        if self._owns_companion:
            self._events.companion_changed.disconnect(self._companion_changed)
            self._companion.close()
        self._speech.close()
        if self._owns_speech_events:
            self._speech_events.stop()
        self._agent_motion.close()
        self._wander_timer.stop()
        self._fullscreen_timer.stop()
        self._idle_scheduler.stop()
        if self._application is not None:
            self._application.screenRemoved.disconnect(self._screen_removed)
        if self._owns_events:
            self._events.stop()
        else:
            self._events.work_ended.disconnect(self._work_ended)
        self._animation_cache.clear()
        self.window.close()

    def _screen_removed(self, _screen: object) -> None:
        self.window.cancel_travel()
        self.window.recover_to_visible_screen()

    def update_persona(self, persona_name: str, binding: DesktopPetBinding) -> None:
        if self._closed:
            return
        self._cancel_binding_read()
        self.persona_name = str(persona_name or self.persona_id)
        self.window.set_persona_name(self.persona_name)
        self._apply_binding(binding)

    def _take_click_feedback(self, pack: DesktopPetPack, state: str) -> bool:
        pending_click = self._pending_click_animation
        if pending_click is None or pending_click[0] is not pack or pending_click[1] != state:
            return False
        self._pending_click_animation = None
        return True

    def _play_animation(self, pack: DesktopPetPack, animation: LoadedDesktopPetAnimation) -> bool:
        first_frame = not self.window.active_state
        click_feedback = self._take_click_feedback(pack, animation.state.name)
        if self.window.play(pack, animation, click_feedback=click_feedback) is False:
            return False
        if first_frame:
            self._restore_animation_placement()
        return True

    def _restore_animation_placement(self) -> None:
        binding = self._binding_snapshot
        if (binding and binding.placement and not self.window.pointer_engaged and not self.window.travelling
                and time.monotonic() >= self._manual_pause_until):
            # The placeholder has a different canvas; its saved-position calculation
            # must be repeated once the first real frame has established the size.
            self.window.restore_placement(binding.placement)

    def set_state(self, state_name: str, *, restart: bool = False) -> None:
        if self._closed:
            return
        self._animation_retry_timer.stop()
        state_name = state_name or "idle"
        pending_click = self._pending_click_animation
        if pending_click is not None and (pending_click[0] is not self._pack or pending_click[1] != state_name):
            self._pending_click_animation = None
        if self._auto_rest_active and state_name != self._sleep_state():
            self._auto_rest_active = False
        if (not restart and self.window.is_playing(self._pack, state_name)
                and self._requested_state == state_name and self.window.animation_running):
            return
        if self.window.travelling and state_name not in {"move", "run", "teleport-out", "teleport-in"}:
            self.window.cancel_travel()
        self._requested_state = state_name or "idle"
        self._present_work_bubble()
        self._idle_scheduler.state_requested(self._requested_state)
        if self._pack is None or not self.visible:
            return
        requested = self._requested_state if self._requested_state in self._pack.states else "idle"
        cached_animation = self._animation_cache.get(requested)
        if cached_animation is not None:
            if self._play_animation(self._pack, cached_animation):
                self._animation_retry_delay = 1500
                self._idle_scheduler.state_started(cached_animation.state.name)
            else:
                self._animation_unavailable()
            return
        requested_pack = self._pack
        source = frame_source(requested_pack.states[requested])
        preloading = self._preloading_source
        if (self._animation_task is not None or
                (preloading is not None and preloading[0] is requested_pack and preloading[1] == source)):
            return
        target = self.window._target_size(requested_pack)

        def completed(task: QtAsyncTask, result: object) -> None:
            if self._animation_task is not task:
                return
            self._animation_task = None
            if self._closed or not self.visible:
                return
            if self._pack is not requested_pack:
                self.set_state(self._requested_state)
            else:
                self._finish_animation_load(requested_pack, requested, result)
            self._start_next_animation_preload()

        state = requested_pack.states[requested]
        stream = (not self.window.active_state and state.kind == "png-sequence"
                  and requested not in MOTION_FRAME_STATES and len(state.asset_urls) > _STARTUP_FRAME_BATCH_SIZE)

        def append_frames(offset: int, frames: DesktopPetFrames) -> None:
            def deliver() -> None:
                if self._animation_task is not task or self._closed or not self.visible or self._pack is not requested_pack:
                    return
                pending = self._requested_state if self._requested_state in requested_pack.states else "idle"
                if pending != requested or frames.target != self.window._target_size(requested_pack):
                    return
                if offset == 0 and not self.window.active_state:
                    self.window.start_buffered_animation(requested_pack, state, frames)
                    if self._take_click_feedback(requested_pack, requested):
                        self.window.play_click_feedback()
                    self._restore_animation_placement()
                else:
                    self.window.append_buffered_frames(requested_pack, state, offset, frames)

            QTimer.singleShot(0, self, deliver)

        task = self._start_read(
            lambda cancel: self._load_frames(
                requested_pack, requested, target, cancel=cancel, append_frames=append_frames if stream else None,
            ),
            completed,
        )
        self._animation_task = task

    def _finish_animation_load(self, pack: DesktopPetPack, requested: str, result: object) -> None:
        pending = self._requested_state if self._requested_state in pack.states else "idle"
        if pending != requested:
            self.window.cancel_buffered_animation()
            if isinstance(result, tuple) and frame_source(pack.states[pending]) == frame_source(pack.states[requested]):
                self._cache_animation(*result)
            self.set_state(pending)
            return
        if not isinstance(result, tuple):
            self.window.cancel_buffered_animation()
            self._animation_unavailable()
            return
        animation, frames = result
        if frames.target != self.window._target_size(pack):
            self.window.cancel_buffered_animation()
            self.set_state(pending)
            return
        if self._cache_animation(animation, frames) and (
            self.window.finish_buffered_animation(pack, animation) or self._play_animation(pack, animation)
        ):
            self._animation_retry_delay = 1500
            self._idle_scheduler.state_started(animation.state.name)
            self._enqueue_animation_preloads()
        else:
            self.window.cancel_buffered_animation()
            self._animation_unavailable()

    def _start_read(self, read: Callable[[Event], object],
                    completed: Callable[[QtAsyncTask, object], None]) -> QtAsyncTask:
        # Each load owns its stop signal. Only the Qt thread manages the task map.
        stop = Event()

        def run() -> object:
            if stop.is_set():
                raise CancelledError()
            return read(stop)

        def finish(task: QtAsyncTask, result: object) -> None:
            if self._read_stops.pop(task, None) is stop:
                completed(task, result)

        task = start_qt_task(run, finish, on_error=lambda error: error)
        self._read_stops[task] = stop
        return task

    def _cancel_read(self, task: QtAsyncTask | None) -> None:
        if task is not None:
            stop = self._read_stops.pop(task, None)
            if stop is not None:
                stop.set()

    def _cancel_binding_read(self) -> None:
        self._cancel_read(self._binding_task)
        self._binding_task = None
        self._binding_reload_pending = False

    def _cancel_pack_reads(self) -> None:
        self._reset_catalog_retry()
        self._animation_retry_timer.stop()
        self._cancel_read(self._catalog_task)
        self._cancel_read(self._animation_task)
        self._cancel_read(self._preload_task)
        self._catalog_task = None
        self._animation_task = None
        self._preload_task = None
        self._preload_queue.clear()
        self._preload_scope = None
        self._preloading_state = ""
        self._preloading_source = None

    def _reset_catalog_retry(self) -> None:
        self._catalog_retry_timer.stop()
        self._catalog_retry_delay = _CATALOG_RETRY_INITIAL_MS

    def _load_catalog(self) -> None:
        if self._closed or not self.visible or not self._preferred_pack_id or self._catalog_task is not None:
            return
        self._catalog_retry_timer.stop()
        self.window.cancel_travel()
        if self._catalog_retry_delay == _CATALOG_RETRY_INITIAL_MS:
            self.window.show_placeholder(f"{self.persona_name}\n正在找动作包")

        def completed(task: QtAsyncTask, result: object) -> None:
            if self._catalog_task is not task:
                return
            self._catalog_task = None
            if self._closed or not self.visible:
                return
            if isinstance(result, Exception):
                retryable = (result.code in {404, 429, 503} if isinstance(result, HTTPError)
                             else isinstance(result, (URLError, OSError)))
                if self._catalog_retry_delay == _CATALOG_RETRY_INITIAL_MS:
                    _LOGGER.warning("Desktop pet catalog read failed for %s: %s", self.persona_id, result)
                if retryable:
                    if self._catalog_retry_delay == _CATALOG_RETRY_INITIAL_MS:
                        self.window.show_placeholder(f"{self.persona_name}\n正在重试动作包目录")
                    self._catalog_retry_timer.start(self._catalog_retry_delay)
                    self._catalog_retry_delay = min(self._catalog_retry_delay * 2, _CATALOG_RETRY_MAX_MS)
                else:
                    self._reset_catalog_retry()
                    self.window.show_placeholder(f"{self.persona_name}\n无法读取动作包目录")
                return
            self._reset_catalog_retry()
            self._pack = next((pack for pack in result if pack.pack_id == self._preferred_pack_id), None)
            if self._pack is None:
                self.window.show_placeholder(f"{self.persona_name}\n已选动作包不可用")
                return
            self._animation_cache.clear()
            self._preload_queue.clear()
            self._preload_scope = None
            self.window.clear_prepared_animations()
            self._idle_behavior_snapshot = None
            self._configure_idle_scheduler()
            self._resume_context(self._requested_state)
            self._agent_motion.drain()

        self._catalog_task = self._start_read(lambda cancel: self._client.packs(cancel=cancel), completed)

    def _animation_unavailable(self) -> None:
        self._reaction_timer.stop()
        self._transient_state = ""
        self._pending_click_animation = None
        scene = self._companion_state()
        if scene and self.visible:
            self._requested_state = scene
            self._animation_retry_timer.start(self._animation_retry_delay)
            self._animation_retry_delay = min(30000, self._animation_retry_delay * 2)
            return
        if self.window.active_state:
            self._requested_state = self.window.active_state
            self._idle_scheduler.state_started(self._requested_state)
            self._show_system_bubble("actionUnavailable")
        else:
            self.window.show_placeholder(f"{self.persona_name}\n素材暂不可用")

    def _passive_action_blocked(self) -> bool:
        return bool(self.window.travelling or self.window.pointer_engaged or self._context_menu
                    or self._transient_state or self._speech_job.get("status") == "playing")

    def _idle_action(self, state: str) -> None:
        group = self._companion_animation_set()
        mode_random = group is not None and state in group.random_states
        if (not self._companion_session or mode_random) and not self._passive_action_blocked():
            self._auto_rest_active = state == self._sleep_state()
            self.set_state(state)
        else:
            self._idle_scheduler.action_deferred(self.window.active_state or "idle")

    def _configured_mode_animation_set(self) -> DesktopPetModeAnimationSet | None:
        if not self._pack or self._companion_session.get("status") != "active":
            return None
        kind = self._companion_session.get("activityKind")
        for key in (self._companion_session.get("presetId"), kind):
            group = self._pack.mode_animation_sets.get(key)
            if group is not None:
                binding = self._binding_snapshot
                interval = binding.random_idle_intervals.get(f"mode:{key}") if binding else None
                if binding and (loops := binding.random_idle_loops.get(f"mode:{key}")):
                    return replace(group, loop_range=loops)
                if interval:
                    return replace(group, random_min_seconds=interval[0], random_max_seconds=interval[1])
                return group
        return None

    def _companion_animation_set(self) -> DesktopPetModeAnimationSet | None:
        group = self._configured_mode_animation_set()
        if group is not None:
            return group
        if not self._pack or self._companion_session.get("status") != "active":
            return None
        kind = self._companion_session.get("activityKind")
        # Legacy packs expose only a looping scene. New authoring uses
        # modeAnimationSets; legacy entries never inherit the ordinary idle pool.
        state = self._pack.companion_states.get(kind, "")
        action = self._pack.states.get(state)
        if action and action.loop:
            return DesktopPetModeAnimationSet(state)
        if kind == "work":
            state = next((candidate for candidate in ("thinking", "idle")
                          if candidate in self._pack.states and self._pack.states[candidate].loop), "")
            if state:
                return DesktopPetModeAnimationSet(state)
        return None

    def _companion_state(self) -> str:
        group = self._companion_animation_set()
        return group.idle_state if group else ""

    def _ordinary_gestures(self, candidates: tuple[str, ...]) -> tuple[str, ...]:
        if not self._pack:
            return ()
        approved = []
        for name in candidates:
            state = self._pack.states.get(name)
            if state and not state.loop and (state.next_state or "idle") == "idle":
                approved.append(name)
        return tuple(approved)

    def _configure_idle_scheduler(self) -> None:
        group = self._companion_animation_set()
        behavior = group.idle_behavior() if group else self._pack.idle_behavior if self._pack else DesktopPetIdleBehavior()
        binding = self._binding_snapshot
        if binding:
            idle = self._pack.states.get(behavior.idle_state) if self._pack else None
            custom_idle = self._ordinary_gestures(binding.idle_animations) if group is None else ()
            behavior = replace(
                behavior,
                random_states=(custom_idle or behavior.random_states) if binding.random_idle_enabled else (),
                random_min_seconds=(behavior.random_min_seconds or 75) if custom_idle else behavior.random_min_seconds,
                random_max_seconds=(behavior.random_max_seconds or 180) if custom_idle else behavior.random_max_seconds,
                sleep_after_seconds=behavior.sleep_after_seconds if binding.auto_sleep_enabled else 0,
                loop_range=behavior.loop_range if group else binding.random_idle_loops.get("daily"),
                rotate_each_loop=bool(group is None and binding.idle_rotation_enabled and idle
                                      and idle.loop and (idle.kind != "png-sequence" or len(idle.asset_urls) > 1)),
            )
            if group is None and (interval := binding.random_idle_intervals.get("daily")):
                behavior = replace(behavior, random_min_seconds=interval[0], random_max_seconds=interval[1])
        if self._idle_behavior_snapshot != behavior:
            self._idle_scheduler.set_active(False)
            self._idle_scheduler.configure(behavior)
            self._idle_behavior_snapshot = behavior
        work_active = bool(self._work_phase and self._work_phase not in WORK_TERMINAL_PHASES)
        idle_active = bool(group and behavior.random_states) if self._companion_session else not work_active
        self._idle_scheduler.set_active(self.visible and idle_active)

    def _sleep_state(self) -> str:
        return self._pack.idle_behavior.sleep_state if self._pack else ""

    def _sleeping(self) -> bool:
        sleep_state = self._sleep_state()
        return bool(sleep_state and self._requested_state == sleep_state)

    def _toggle_sleep(self) -> None:
        sleep_state = self._sleep_state()
        if (not sleep_state or not self.visible or self._companion_session or self.window.pointer_engaged
                or self._speech_job.get("status") == "playing"):
            return
        self.window.cancel_travel()
        self._idle_scheduler.note_activity()
        if self._sleeping():
            self._resume_context()
            return
        self._reaction_timer.stop()
        self._transient_state = ""
        self.set_state(sleep_state)

    def _mode_action_showing(self) -> bool:
        group = self._companion_animation_set()
        return bool(group and self.window.active_state in (group.idle_state, *group.random_states, *group.click_states))

    def _request_reaction(self, state: str, *, duration_ms: int = 30000, restart: bool = False) -> None:
        # Keep only the currently shown reaction. Missed passive events are not queued.
        self._transient_state = state
        self._reaction_timer.start(max(1, duration_ms))
        if restart:
            self.set_state(state, restart=True)
        else:
            self.set_state(state)

    def _allows_work_feedback(self) -> bool:
        session = self._companion_session
        if not session:
            return True
        preset = session.get("presetId")
        return session.get("status") == "active" and (
            preset == "work" or (preset in (None, "", "adaptive") and session.get("activityKind") == "work")
        )

    def _resume_context(self, fallback: str = "idle") -> None:
        self._reaction_timer.stop()
        self._transient_state = ""
        scene = self._companion_state()
        if self._speech_job.get("status") == "playing" and time.monotonic() >= self._muted_until:
            self.set_state(scene or "talking")
        elif work := self._pick_work_animation():
            if self._work_phase in WORK_TERMINAL_PHASES:
                self._work_played_completion = True
            self.set_state(work)
        elif scene:
            self.set_state(scene)
        else:
            mode_idles = {group.idle_state for group in self._pack.mode_animation_sets.values()} if self._pack else set()
            if self._pack and (fallback in self._pack.companion_states.values() or fallback in mode_idles):
                fallback = "idle"
            self.set_state(fallback if fallback not in {"talking", "drag", "lift", "throw", "airborne", "move", "run", "teleport-out", "teleport-in"} else "idle")

    def _animation_looped(self, state: str) -> None:
        if state != self._requested_state or self._passive_action_blocked():
            return
        if not self._sleeping() and (action := self._pick_work_animation(rotate=True)):
            if action != state:
                self.set_state(action)
            return
        self._idle_scheduler.animation_looped(state)

    def _pick_work_animation(self, *, rotate: bool = False) -> str:
        binding = self._binding_snapshot
        if (not self._pack or not binding or not binding.work_animations_enabled or not self._work_phase
                or not self._allows_work_feedback() or time.monotonic() < self._muted_until):
            return ""
        if self._work_phase in WORK_TERMINAL_PHASES and (rotate or self._work_played_completion):
            return ""
        configured = binding.work_animations.get(self._work_phase, ())
        available = tuple(state for state in configured if state in self._pack.states)
        if not available:
            available = tuple(state for state in WORK_PHASE_ACTIONS[self._work_phase] if state in self._pack.states)
        if not available:
            return ""
        if self.window.active_state in available and len(available) > 1:
            return self._random.choice([state for state in available if state != self.window.active_state])
        return available[0]

    def _present_work_bubble(self) -> float:
        binding = self._binding_snapshot
        now = time.monotonic()
        if not binding:
            self.window.set_work_bubble("")
            return 0
        text, key, terminal, deadline = self._work.bubble(
            now, binding.work_bubble_progress, binding.work_bubble_result_seconds, self._dialogue)
        if not (binding.work_bubbles_enabled and self._allows_work_feedback() and not self._sleeping() and now >= self._muted_until):
            text = ""
        self.window.set_work_bubble(text, terminal=terminal,
                                    open_key=key if binding.work_bubble_open_session and not self._click_through else "")
        return deadline

    def _open_work_session(self, key: str) -> None:
        if self._closed or not key or self._opening_work_session or self._click_through:
            return
        self._opening_work_session = True

        def finished(_task, result):
            self._opening_work_session = False
            if self._closed:
                return
            if isinstance(result, DesktopPetWorkBindingMissing):
                self.window.show_bubble(self._dialogue.line("fallbacks", "workBindingMissing"), open_work_settings=True)
            elif isinstance(result, Exception):
                _LOGGER.warning("Desktop pet could not open its work session", exc_info=result)
                self.window.show_bubble(self._dialogue.line("fallbacks", "workSessionUnavailable"))

        start_qt_task(lambda: self._client.open_work_session(key), finished)

    def _open_work_settings(self) -> None:
        if self._closed or self._click_through:
            return
        role_id = quote(self.persona_id, safe="")
        url = f"{self._client.manager_url.rstrip('/')}/#/roles/{role_id}/config?tab=messages"
        if not QDesktopServices.openUrl(QUrl(url)):
            self.window.show_bubble(self._dialogue.line("fallbacks", "workSettingsUnavailable"))

    def _work_changed(self, payload: object) -> None:
        if isinstance(payload, dict) and payload.get("roleId") == self.persona_id:
            if self._work.accept(payload, time.monotonic()):
                self._refresh_work()

    def _refresh_work(self, *, force: bool = False) -> None:
        now = time.monotonic()
        phase, _, deadline = self._work.current(now)
        changed = phase != self._work_phase
        if changed:
            self._work_phase = phase
            self._work_played_completion = False
            self._idle_scheduler.note_activity()
            self._configure_idle_scheduler()
            self._arm_wander()
        self._work_timer.stop()
        deadlines = [value for value in (deadline, self._present_work_bubble()) if value]
        if deadlines:
            self._work_timer.start(max(1, math.ceil((min(deadlines) - now) * 1000)))
        binding = self._binding_snapshot
        wake_for_work = (self._auto_rest_active and phase and phase not in WORK_TERMINAL_PHASES
                         and binding and (binding.work_animations_enabled or binding.work_bubbles_enabled)
                         and now >= self._muted_until)
        if ((changed or force or wake_for_work) and self.visible and self._allows_work_feedback()
                and (not self._sleeping() or wake_for_work) and not self._passive_action_blocked()):
            self._resume_context()

    def _animation_finished(self, next_state: str) -> None:
        if self.window.travelling or not self.window.is_playing(self._pack, self._requested_state):
            return
        if self.window.pointer_engaged:
            if self.window.airborne and self._requested_state == "throw":
                self.set_state("airborne" if self._pack and "airborne" in self._pack.states else "drag")
            elif not self.window.airborne and self._requested_state == "lift":
                self.set_state("drag")
            return
        self._resume_context(next_state or "idle")

    def _assistant_changed(self, payload: object) -> None:
        if self._closed:
            return
        if isinstance(payload, dict) and payload.get("kind") == "desktop-pet-utterance":
            self._show_utterance(payload)
            return
        previous = self._assistant_presentation.input_preview
        job = self._assistant_presentation.accept(payload, self._speech_job)
        if job is not None:
            self._speech_changed(job)
        preview = self._assistant_presentation.input_preview
        if preview is not previous and (self._binding_snapshot is None or self._binding_snapshot.conversation_bubbles_enabled):
            self.window.set_transcript_preview(preview if self.visible and time.monotonic() >= self._muted_until else None)

    def _show_utterance(self, payload: dict) -> None:
        if self._closed or payload.get("personaId") != self.persona_id:
            return
        if not self.visible or time.monotonic() < self._muted_until:
            return
        if self._binding_snapshot is not None and not self._binding_snapshot.conversation_bubbles_enabled:
            return
        self.window.show_speech_bubble(payload["text"], playing=None, key=f"utterance:{payload['id']}")

    def _speech_changed(self, payload: object) -> None:
        job = payload if isinstance(payload, dict) else {}
        was_playing = self._speech_job.get("status") == "playing"
        self._speech_job = job
        if self._owns_companion:
            self._companion.set_playback_active(job.get("status") == "playing")
        if not self.visible or time.monotonic() < self._muted_until:
            if not job or job.get("status") != "playing":
                self.window.finish_speech_bubble()
            return
        playing = job.get("status") == "playing"
        if playing:
            self._wander_timer.stop()
            if self.window.travelling and not self._agent_motion.command:
                self.window.cancel_travel()
            if not was_playing:
                self._idle_scheduler.note_activity()
            if not self.window.travelling and not self.window.pointer_engaged and not self._transient_state and not self._mode_action_showing():
                self.set_state(self._companion_state() or "talking")
        elif was_playing:
            if self._requested_state == "talking":
                self._resume_context()
            elif self._companion_session and self._work_phase and not self._passive_action_blocked():
                self._refresh_work(force=True)
            self._arm_wander()
        if job.get("text") and (self._binding_snapshot is None or self._binding_snapshot.conversation_bubbles_enabled):
            self.window.show_speech_bubble(str(job["text"]), playing=playing, **({"key": job["bubbleKey"]} if job.get("bubbleKey") else {}))
        elif was_playing:
            self.window.finish_speech_bubble()
        if not playing:
            self._show_next_panel_message()

    def _clicked(self) -> None:
        if self.visible:
            self.window.cancel_travel()
            self._manual_pause_until = time.monotonic() + 30
            self._idle_scheduler.note_activity()
            if self._sleeping():
                self.window.play_click_feedback()
                self._resume_context()
                return
            group = self._companion_animation_set()
            if self._configured_mode_animation_set():
                choices = group.click_states
            else:
                binding = self._binding_snapshot
                custom = self._ordinary_gestures(binding.click_animations) if binding else ()
                choices = custom or self._ordinary_gestures(_DEFAULT_CLICK_ANIMATIONS) or ("attention",)
            if choices:
                fresh = [state for state in choices if state != self._last_click_state]
                state = self._random.choice(fresh or list(choices)) if self._last_click_state else choices[0]
                self._last_click_state = state
                if self._pack is not None and state in self._pack.states:
                    self._pending_click_animation = (self._pack, state)
            else:
                state = group.idle_state
            self._request_reaction(state, restart=True)

    def _double_clicked(self) -> None:
        self._open_current_persona()

    def _open_current_persona(self) -> None:
        self._idle_scheduler.note_activity()
        if self._sleeping():
            self._resume_context()
        self._open_persona(self.persona_id)

    def _drag_started(self) -> None:
        if not self.visible:
            return
        self._idle_scheduler.note_activity()
        self.window.cancel_travel()
        self._state_before_drag = "idle" if self._transient_state or self._sleeping() else self._requested_state or "idle"
        self._reaction_timer.stop()
        self._transient_state = "drag"
        self.set_state("lift" if self._pack and "lift" in self._pack.states else "drag")

    def _throw_started(self) -> None:
        if not self.visible or self._pack is None:
            return
        state = next((name for name in ("throw", "airborne", "drag") if name in self._pack.states), "idle")
        self._transient_state = state
        self.set_state(state)

    def _drag_finished(self) -> None:
        if not self.visible:
            return
        next_state = self._state_before_drag if self._state_before_drag != "drag" else "idle"
        self._state_before_drag = "idle"
        self._manual_pause_until = time.monotonic() + 30
        previous = self._pack.states.get(next_state) if self._pack else None
        self._resume_context(next_state if previous and previous.loop else "idle")

    def _load_dialogue(self) -> None:
        if self._closed:
            return
        self._dialogue = DesktopPetDialogue()
        if self._dialogue_task is not None:
            self._dialogue_reload_pending = True
            return
        self._dialogue_reload_pending = False

        def completed(task: QtAsyncTask, result: object) -> None:
            if self._dialogue_task is not task:
                return
            self._dialogue_task = None
            if self._dialogue_reload_pending:
                self._load_dialogue()
                return
            if not self._closed and isinstance(result, DesktopPetDialogue):
                self._dialogue = result
                if self._work_phase:
                    self._present_work_bubble()
                if result.idle and not self._idle_line_timer.isActive():
                    self._arm_idle_line()
                elif not result.idle:
                    self._idle_line_timer.stop()

        self._dialogue_task = start_qt_task(self._client.dialogue, completed, on_error=lambda error: error)

    def _arm_idle_line(self) -> None:
        if self._dialogue.idle and not self._closed:
            self._idle_line_timer.start(self._random.randint(240_000, 360_000))

    def _show_idle_line(self) -> None:
        self._arm_idle_line()
        binding = self._binding_snapshot
        if (not self._dialogue.idle or not binding or not binding.bubble_enabled or not self.visible
                or self._work_phase or self._companion_session or self._sleeping() or self._passive_action_blocked()
                or time.monotonic() < self._muted_until or self.window.has_active_bubbles()):
            return
        available = [line for line in self._dialogue.idle if line != self._last_idle_line]
        self._last_idle_line = self._random.choice(available or self._dialogue.idle)
        self.window.show_bubble(self._last_idle_line)

    def _load_binding(self) -> None:
        if self._closed:
            return
        if self._binding_task is not None:
            self._binding_reload_pending = True
            return

        def completed(task: QtAsyncTask, result: object) -> None:
            if self._binding_task is not task:
                return
            self._binding_task = None
            if self._binding_reload_pending:
                self._binding_reload_pending = False
                self._load_binding()
                return
            if not isinstance(result, DesktopPetBinding):
                return
            self._apply_binding(result)

        self._binding_task = self._start_read(lambda cancel: self._client.binding(cancel=cancel), completed)

    def _apply_binding(self, binding: DesktopPetBinding, *, force: bool = False) -> None:
        """Refresh the Manager-owned binding without changing pointer interaction."""
        if self._closed:
            return
        previous = self._binding_snapshot
        if not force and previous == binding and (binding.enabled and binding.pack_id or not self.visible):
            return
        pack_changed = previous is not None and previous.pack_id != binding.pack_id
        self._binding_snapshot = binding
        if previous and (previous.work_scope_mode != binding.work_scope_mode
                         or binding.work_scope_mode == "custom" and previous.work_scopes != binding.work_scopes):
            self._work.clear()
            self._refresh_work()
        if not binding.conversation_bubbles_enabled and (previous is None or previous.conversation_bubbles_enabled):
            self._pending_panel_messages.clear()
            self._panel_message_timer.stop()
            self.window.set_transcript_preview(None)
            self.window.finish_speech_bubble()
        if pack_changed or not binding.enabled or not binding.pack_id:
            self._cancel_pack_reads()
        if pack_changed:
            self.window.cancel_travel()
            self._pack = None
            self._animation_cache.clear()
            self.window.clear_prepared_animations()
        self._preferred_pack_id = binding.pack_id
        self._click_through = binding.click_through
        self._scale = binding.scale
        self._display_height_px = binding.display_height_px
        self._opacity = binding.opacity
        self._always_on_top = binding.always_on_top
        self._locked = binding.locked
        self._bubble_enabled = binding.bubble_enabled
        self.window.set_bubble_style(binding.bubble_style)
        self._fps_cap = binding.fps_cap
        self.window.set_travel_speeds(binding.walk_speed_percent, binding.run_speed_percent)
        self.window.apply_presentation_settings(
            scale=binding.scale,
            display_height_px=binding.display_height_px,
            opacity=binding.opacity,
            always_on_top=binding.always_on_top,
            locked=binding.locked,
            bubble_enabled=binding.bubble_enabled,
            fps_cap=binding.fps_cap,
        )
        # A larger size may clamp the window away from its saved anchor. Reapply
        # that anchor after every size change, including shrinking back down.
        if binding.placement and (
            previous is None or previous.placement != binding.placement or previous.scale != binding.scale
            or previous.display_height_px != binding.display_height_px
        ):
            self.window.cancel_travel()
            self.window.restore_placement(binding.placement)
        if binding.locked or (not binding.wander_enabled and not self._agent_motion.command):
            self.window.cancel_travel()
        self._arm_wander()
        self.window.set_click_through(binding.click_through)
        self.click_through_changed.emit(binding.click_through)

        if not binding.enabled or not binding.pack_id:
            self._hidden_for_fullscreen = False
            self._pending_click_animation = None
            if self.visible:
                self.window.cancel_travel()
                self._idle_scheduler.set_active(False)
                self.window.stop_animation()
                self.window.hide()
                self.visibility_changed.emit(False)
            return

        if self._hidden_for_fullscreen:
            return

        if not self.visible:
            self.window.show_on_desktop()
            self._configure_idle_scheduler()
            self._idle_scheduler.note_activity()
            self.visibility_changed.emit(True)
            self._load_catalog()
            return

        if pack_changed:
            self._load_catalog()
        elif previous is not None:
            if (previous.random_idle_enabled != binding.random_idle_enabled
                    or previous.random_idle_loops != binding.random_idle_loops
                    or previous.random_idle_intervals != binding.random_idle_intervals
                    or previous.idle_rotation_enabled != binding.idle_rotation_enabled
                    or previous.idle_animations != binding.idle_animations
                    or previous.auto_sleep_enabled != binding.auto_sleep_enabled):
                self._configure_idle_scheduler()
            if (previous.work_animations_enabled != binding.work_animations_enabled
                    or previous.work_bubbles_enabled != binding.work_bubbles_enabled
                    or previous.work_bubble_progress != binding.work_bubble_progress
                    or previous.work_bubble_result_seconds != binding.work_bubble_result_seconds
                    or previous.work_bubble_open_session != binding.work_bubble_open_session
                    or previous.click_through != binding.click_through
                    or previous.work_animations != binding.work_animations):
                self._refresh_work(force=bool(self._work_phase))
            if previous.scale != binding.scale or previous.display_height_px != binding.display_height_px:
                self._enqueue_animation_preloads()

    def _save_placement(self, placement: object) -> None:
        self._persist({"placement": placement})

    def _persist(self, patch: dict[str, object]) -> None:
        if self._closed or not patch:
            return
        with self._settings_lock:
            if "bubbleStyle" in patch:
                self._style_revision += 1
                self._style_binding = self._binding_snapshot
            if self._settings_saving:
                self._pending_settings_patch.update(patch)
                return
            self._settings_saving = True
            revision = self._style_revision
        outgoing = dict(patch)
        start_qt_task(lambda: self._flush_settings(outgoing, revision), self._settings_finished)

    def _flush_settings(self, outgoing: dict[str, object], revision: int) -> tuple[int, object] | None:
        # Drain accepted edits on one worker even if Qt has stopped delivering callbacks.
        style_receipt = None
        while True:
            try:
                result = self._client.update_binding(outgoing)
            except Exception as error:
                # A failed reply does not tell us whether the server already applied the patch.
                result = error
            if "bubbleStyle" in outgoing:
                style_receipt = (revision, result)
            with self._settings_lock:
                if not self._pending_settings_patch:
                    self._settings_saving = False
                    return style_receipt
                outgoing = self._pending_settings_patch
                self._pending_settings_patch = {}
                revision = self._style_revision

    def _settings_finished(self, _task: QtAsyncTask, receipt: object) -> None:
        if self._closed or not isinstance(receipt, tuple):
            return
        revision, result = receipt
        if revision != self._style_revision:
            return
        original = self._style_binding
        self._style_binding = None
        if original is None or self._binding_snapshot is not original:
            return
        if isinstance(result, DesktopPetBinding):
            self._binding_snapshot = replace(original, bubble_style=result.bubble_style)
            self.window.set_bubble_style(result.bubble_style)
            if self.visible:
                self._show_system_bubble("bubbleStyleSaved")
        elif self.visible:
            self._show_system_bubble("bubbleStyleFailed")

    def _role_panel_message(self, payload: object) -> None:
        if self._closed or not isinstance(payload, dict) or payload.get("roleId") != self.persona_id:
            return
        message_id = payload.get("messageId")
        text = payload.get("text")
        if not isinstance(message_id, str) or not message_id or not isinstance(text, str) or not text.strip():
            return
        if message_id in self._seen_panel_messages:
            return
        self._seen_panel_messages.append(message_id)
        if (not self._bubble_enabled or not self.visible or time.monotonic() < self._muted_until
                or (self._binding_snapshot is not None and not self._binding_snapshot.conversation_bubbles_enabled)):
            return
        self._pending_panel_messages.append(text)
        self._show_next_panel_message()

    def _show_next_panel_message(self) -> None:
        if self._closed or not self._bubble_enabled or not self.visible or time.monotonic() < self._muted_until:
            self._pending_panel_messages.clear()
            return
        if self._speech_job.get("status") == "playing" or self._panel_message_timer.isActive():
            return
        if self._pending_panel_messages:
            self.window.show_bubble(self._pending_panel_messages.popleft())
            self._panel_message_timer.start(self.window._bubble_timer.interval())

    def _work_ended(self, payload: object) -> None:
        event = payload if isinstance(payload, dict) else {}
        if str(event.get("personaId") or "") != self.persona_id:
            return
        if self._binding_snapshot and self._binding_snapshot.work_scope_mode == "custom":
            return
        if not self._allows_work_feedback() or self._work_phase:
            return
        if not self.visible or time.monotonic() < self._muted_until:
            return
        self._idle_scheduler.note_activity()
        if self._passive_action_blocked():
            return
        status = str(event.get("status") or "")
        binding = self._binding_snapshot
        if not binding or binding.work_animations_enabled:
            self._request_reaction("success" if status == "completed" else "concerned")
        summary = str(event.get("summary") or "").strip()
        seconds = binding.work_bubble_result_seconds if binding else 10
        if summary and seconds and (not binding or binding.work_bubbles_enabled):
            self.window.show_bubble(summary, duration_ms=seconds * 1000)

    def _companion_changed(self, payload: object) -> None:
        event = payload if isinstance(payload, dict) else {}
        if event.get("roleId") != self.persona_id:
            return
        session = event.get("session") or {}
        if self._companion_session.get("id") == session.get("id") and int(session.get("revision") or 0) < int(self._companion_session.get("revision") or 0):
            return
        previous = self._companion_session
        if previous.get("id") == session.get("id") and int(session.get("version") or 0) < int(previous.get("version") or 0):
            return
        self._companion_session = session if session.get("status") in ("active", "paused") else {}
        self._present_work_bubble()
        if self._owns_companion:
            self._companion.accept(session)
        if previous and not self._companion_session:
            self._idle_scheduler.note_activity()
        self._configure_idle_scheduler()
        if self._companion_session:
            self._wander_timer.stop()
        context_changed = any(previous.get(key) != session.get(key) for key in ("id", "status", "presetId", "activityKind"))
        if context_changed and not self.window.travelling and not self.window.pointer_engaged and not self._context_menu:
            self._resume_context()
        if not self._companion_session and self.visible:
            self._arm_wander()
        kind = session.get("activityKind")
        notice = self._companion_failure_notice.update(
            session, can_notify=self.visible and time.monotonic() >= self._muted_until)
        if self.visible and time.monotonic() >= self._muted_until:
            if kind != previous.get("activityKind") and kind in ("watch", "play", "work"):
                self._show_companion_bubble(self._dialogue.line("openers", kind))
            if notice:
                self._show_companion_bubble(self._dialogue.line("fallbacks", notice))

    def _companion_reaction(self, payload: object) -> None:
        event = payload if isinstance(payload, dict) else {}
        session = self._companion_session
        if (event.get("roleId") != self.persona_id or not session
                or event.get("sessionId") != session.get("id")
                or event.get("revision") != session.get("revision")
                or float(event.get("expiresAt") or 0) < time.time() * 1000
                or not self.visible or time.monotonic() < self._muted_until):
            return
        if self._passive_action_blocked():
            return
        remaining_ms = min(30000, round(float(event["expiresAt"]) - time.time() * 1000))
        if not self._companion_state():
            self._request_reaction(str(event.get("state") or "attention"), duration_ms=remaining_ms)
        if event.get("text"):
            self._show_companion_bubble(str(event["text"])[:1000])

    def _show_companion_bubble(self, text: str) -> None:
        if self._binding_snapshot is None or self._binding_snapshot.companion_bubbles_enabled:
            self.window.show_bubble(text)

    def _companion_failed(self, _message: str) -> None:
        if self.visible:
            self._show_companion_bubble(self._dialogue.line("fallbacks", "companionFailed"))

    def _show_system_bubble(self, notice: str) -> None:
        if self._binding_snapshot is None or self._binding_snapshot.system_bubbles_enabled:
            self.window.show_bubble(self._dialogue.line("fallbacks", notice))

    def _event_connection_changed(self, connected: bool) -> None:
        if self._closed:
            return
        if connected:
            if self._owns_companion:
                self._companion.reconnect()
            # The manager already refreshes every binding on a shared stream.
            if self._owns_events:
                self._load_binding()
            self._load_dialogue()
            if self.visible and self._requested_state == "concerned":
                self.set_state("idle")
            return
        self._work.clear()
        self._assistant_presentation.input_preview = None
        self.window.set_transcript_preview(None)
        self._refresh_work()
        self._companion_session = {}
        if self._owns_companion:
            self._companion.disconnect()
        if self.visible:
            self._arm_wander()
        self._configure_idle_scheduler()
        if self.visible and time.monotonic() >= self._muted_until:
            if not self._passive_action_blocked():
                self._request_reaction("concerned")
            self._show_system_bubble("managerInterrupted")

    def _desktop_settings_changed(self, payload: object) -> None:
        event = payload if isinstance(payload, dict) else {}
        event_persona_id = str(event.get("personaId") or "")
        if event_persona_id and event_persona_id != self.persona_id:
            return
        if event.get("scope") == "desktop-pet-dialogue":
            self._load_dialogue()
        elif self._owns_events:
            self._load_binding()
            self._load_dialogue()

    def _reconcile_fullscreen_visibility(self) -> None:
        self._fullscreen_timer.start(1500)
        if self.window.pointer_engaged:
            return
        fullscreen = self._hide_on_fullscreen and is_foreground_fullscreen(int(self.window.winId()))
        if fullscreen and self.visible:
            self._cancel_pack_reads()
            self._hidden_for_fullscreen = True
            self._pending_click_animation = None
            self._idle_scheduler.set_active(False)
            self.window.cancel_travel()
            self.window.hide_bubble()
            self.window.hide()
            self.window.stop_animation()
            return
        if not fullscreen and self._hidden_for_fullscreen:
            self._hidden_for_fullscreen = False
            binding = self._binding_snapshot
            if not binding or not binding.enabled or not binding.pack_id:
                return
            self.window.show_on_desktop()
            self._configure_idle_scheduler()
            self._resume_pack()

    def _arm_wander(self) -> None:
        binding = self._binding_snapshot
        if self._closed or self._companion_session or self._work_phase or self._speech_job.get("status") == "playing" or not binding or not binding.enabled or not binding.wander_enabled:
            self._wander_timer.stop()
            return
        seconds = self._random.uniform(binding.wander_wait_min_seconds, binding.wander_wait_max_seconds)
        self._wander_timer.start(round(seconds * 1000))

    def _attempt_wander(self) -> None:
        self._arm_wander()
        binding = self._binding_snapshot
        if (not binding or not binding.wander_enabled or binding.locked or not self.visible
                or self.window.pointer_engaged or self.window.travelling or self._context_menu is not None
                or time.monotonic() < max(self._manual_pause_until, self._muted_until)
                or self._requested_state != "idle" or self._pack is None):
            return
        origin_screen = QApplication.screenAt(self.window.frameGeometry().center()) or QApplication.primaryScreen()
        if origin_screen is None:
            return
        screen = origin_screen
        if binding.wander_to_active_window:
            native = foreground_window()
            if native is None or not binding.wander_corners:
                return
            screen = next((candidate for candidate in QApplication.screens()
                           if candidate.name() == native.screen_name or matches_monitor(
                               native.monitor_bounds, candidate.geometry().getRect(), candidate.devicePixelRatio())), None)
            if screen is None:
                return
            geometry, area = screen.geometry(), screen.availableGeometry()
            bounds = logical_bounds(native, (geometry.x(), geometry.y(), geometry.width(), geometry.height()))
            targets = corner_positions(bounds, (area.x(), area.y(), area.width(), area.height()),
                                       (self.window.width(), self.window.height()), binding.wander_corners)
            candidates = [point for point in targets.values() if math.dist((self.window.x(), self.window.y()), point) >= 24]
            if not candidates:
                return
            destination = self._random.choice(candidates)
        else:
            area = screen.availableGeometry()
            destination = (self._random.randint(area.left(), area.left() + max(0, area.width() - self.window.width())),
                           self._random.randint(area.top(), area.top() + max(0, area.height() - self.window.height())))
        kind = travel_kind((self.window.x(), self.window.y()), destination, origin_screen.availableGeometry().width())
        # A walking action must be ready before the character starts travelling.
        if kind in {"move", "run"} and not self._is_action_ready(kind):
            diagnostic = (self._pack.pack_id, kind)
            self._queue_action_preloads((kind,))
            if self._wander_unavailable_action != diagnostic:
                _LOGGER.warning("Desktop pet wander is waiting for action %s (pack=%s)", kind, self._pack.pack_id)
                self._wander_unavailable_action = diagnostic
            return
        self._wander_unavailable_action = None
        self._state_before_travel = self._requested_state
        self.window.travel_to(QPoint(*destination), kind)

    def _travel_phase_changed(self, state: str) -> None:
        if self._transient_state and self._state_before_travel == self._transient_state:
            self._state_before_travel = "idle"
        self._reaction_timer.stop()
        self._transient_state = ""
        self.set_state(state if self._pack and state in self._pack.states else "idle")

    def _travel_finished(self, completed: bool) -> None:
        self._resume_context(self._state_before_travel)
        if completed:
            self._face_current_window()
        self._arm_wander()

    def _face_current_window(self) -> None:
        native = foreground_window()
        if native is None:
            return
        screen = next((s for s in QApplication.screens() if s.name() == native.screen_name or matches_monitor(
            native.monitor_bounds, s.geometry().getRect(), s.devicePixelRatio())), None)
        if screen is None:
            return
        left, top, right, bottom = logical_bounds(native, screen.geometry().getRect())
        self.window.face_toward(QPoint(round((left + right) / 2), round((top + bottom) / 2)))

    def _show_context_menu(self, position: object) -> None:
        self.window.cancel_travel()
        self._manual_pause_until = time.monotonic() + 30
        self._idle_scheduler.note_activity()
        point = position if isinstance(position, QPoint) else self.window.mapToGlobal(self.window.rect().center())
        menu = QMenu(self.window)
        if self._sleep_state():
            rest = menu.addAction("唤醒" if self._sleeping() else "现在休息", self._toggle_sleep)
            rest.setEnabled(not self._companion_session and self._speech_job.get("status") != "playing")
        companion = menu.addAction("陪伴模式", self._companion.toggle)
        companion.setCheckable(True)
        companion.setChecked(bool(self._companion_session))
        companion_available = not self._companion.control_busy
        companion.setEnabled(companion_available)
        modes = QMenu("陪伴方式", menu)
        menu.addMenu(modes)
        if not self._companion.presets:
            modes.addAction("正在加载陪伴方式…").setEnabled(False)
        for preset in self._companion.presets:
            action = modes.addAction(str(preset.get("label") or preset["id"]))
            action.setCheckable(True)
            action.setChecked(bool(self._companion_session)
                              and self._companion_session.get("presetId") == preset["id"])
            action.setEnabled(companion_available)
            action.triggered.connect(
                lambda _checked=False, preset_id=preset["id"]: self._companion.select_mode(preset_id))
        if self._companion_session:
            session = self._companion_session
            review = session.get("review") or {}
            if session.get("status") == "paused":
                label = "等待画面恢复" if session.get("pauseReason") == "capture_lost" else "陪伴已暂停"
            elif review.get("status") == "failed":
                label = "正在恢复陪伴连接"
            else:
                label = {"watch": "正在陪你看视频", "play": "正在陪你玩游戏", "work": "正在陪你工作",
                         "other": "安静陪着"}.get(session.get("activityKind"), "正在识别当前画面")
            menu.addAction(label).setEnabled(False)
        menu.addAction(f"打开 {self.persona_name} 角色面板", self._open_current_persona)
        menu.addAction("安静一小时", self._mute_for_one_hour)
        menu.addSeparator()
        click_through = menu.addAction("鼠标点透")
        click_through.setCheckable(True)
        click_through.setChecked(self._click_through)
        click_through.toggled.connect(self.set_click_through)
        locked = menu.addAction("锁定位置")
        locked.setCheckable(True)
        locked.setChecked(self._locked)
        locked.toggled.connect(self._set_locked)
        always_on_top = menu.addAction("总在最前")
        always_on_top.setCheckable(True)
        always_on_top.setChecked(self._always_on_top)
        always_on_top.toggled.connect(self._set_always_on_top)
        bubble = menu.addAction("显示气泡")
        bubble.setCheckable(True)
        bubble.setChecked(self._bubble_enabled)
        bubble.toggled.connect(self._set_bubble_enabled)
        self._add_speech_default(menu)
        menu.addAction("气泡样式…", self._edit_bubble_style)
        self._add_scale_control(menu)
        action_menu = menu.addMenu("播放动作")
        menu._desktop_pet_action_menu = action_menu
        if self._pack is None:
            action_menu.addAction("动作正在加载…").setEnabled(False)
        else:
            for state_name in self._pack.states:
                action = action_menu.addAction(desktop_pet_state_label(state_name))
                action.setCheckable(True)
                action.setChecked(state_name == self._requested_state)
                action.triggered.connect(
                    lambda _checked=False, value=state_name: self._play_manual_action(value)
                )
        if self._pack is not None:
            menu.addSeparator()
            menu.addAction(f"当前动作包：{self._pack.name}").setEnabled(False)
        menu.addSeparator()
        menu.addAction("隐藏桌宠", self.hide)
        # A native Windows menu mixes the system color scheme with this app's
        # palette; painting it from the same theme keeps labels readable.
        apply_menu_theme_for_application(menu, *menu.findChildren(QMenu))
        self._context_menu = menu
        menu.aboutToHide.connect(lambda: setattr(self, "_context_menu", None))
        menu.popup(point)

    def _apply_presentation(self) -> None:
        self.window.apply_presentation_settings(
            scale=self._scale,
            display_height_px=self._display_height_px,
            opacity=self._opacity,
            always_on_top=self._always_on_top,
            locked=self._locked,
            bubble_enabled=self._bubble_enabled,
            fps_cap=self._fps_cap,
        )

    def _set_locked(self, enabled: bool) -> None:
        self._locked = bool(enabled)
        if self._locked:
            self.window.cancel_travel()
        self._apply_presentation()
        self._persist({"locked": self._locked})

    def _set_always_on_top(self, enabled: bool) -> None:
        self._always_on_top = bool(enabled)
        self._apply_presentation()
        self._persist({"alwaysOnTop": self._always_on_top})

    def _set_bubble_enabled(self, enabled: bool) -> None:
        self._bubble_enabled = bool(enabled)
        self._apply_presentation()
        if not self._bubble_enabled:
            self.window.hide_bubble()
        self._persist({"bubbleEnabled": self._bubble_enabled})

    def _edit_bubble_style(self) -> None:
        self._wander_timer.stop()
        self._manual_pause_until = time.monotonic() + 60
        dialog = DesktopPetBubbleSettings(self._binding_snapshot.bubble_style if self._binding_snapshot else {}, self.window)
        if dialog.exec() == dialog.DialogCode.Accepted:
            self._persist({"bubbleStyle": dialog.style})
        dialog.deleteLater()
        self._arm_wander()

    def _add_speech_default(self, menu: QMenu) -> None:
        action = menu.addAction("默认语音播报")
        action.setCheckable(True)
        action.setEnabled(False)

        def loaded(_task, result):
            if self._context_menu is not menu:
                return
            if isinstance(result, bool):
                action.setChecked(result)
                action.setEnabled(True)

        def save(checked: bool) -> None:
            action.setEnabled(False)

            def saved(_task, result):
                if self._closed:
                    return
                if not isinstance(result, bool):
                    self._show_system_bubble("speechDefaultFailed")
                loaded(_task, result)

            start_qt_task(lambda: self._client.utterance_speech_default(checked), saved)

        action.triggered.connect(save)
        start_qt_task(self._client.utterance_speech_default, loaded)

    def _current_height_px(self) -> float:
        if self._display_height_px is not None:
            return self._display_height_px
        canvas_height = self._pack.canvas_height if self._pack else DESKTOP_PET_BASE_HEIGHT_PX
        return max(1, min(1024, int(canvas_height * self._scale)))

    def _add_scale_control(self, menu: QMenu) -> QMenu:
        height_px = self._current_height_px()
        percent = round(height_px * 100 / DESKTOP_PET_BASE_HEIGHT_PX)
        scale_menu = menu.addMenu(f"大小：{percent}%")
        panel = QWidget(scale_menu)
        layout = QVBoxLayout(panel)
        label = QLabel(f"当前大小：{percent}%", panel)
        slider = QSlider(Qt.Orientation.Horizontal, panel)
        slider.setRange(10, 200)
        slider.setSingleStep(1)
        slider.setPageStep(10)
        slider.setValue(percent)
        slider.setMinimumWidth(220)
        slider.setAccessibleName("桌宠大小（10%–200%）")
        layout.addWidget(label)
        layout.addWidget(slider)
        layout.addWidget(QLabel(f"100% = {DESKTOP_PET_BASE_HEIGHT_PX} px 高", panel))
        action = QWidgetAction(scale_menu)
        action.setDefaultWidget(panel)
        scale_menu.addAction(action)
        timer = QTimer(self)
        timer.setSingleShot(True)
        pending_height_px = height_px
        edited = False

        def apply() -> None:
            timer.deleteLater()
            if not self._closed:
                self._set_display_height(pending_height_px)

        timer.timeout.connect(apply)

        def changed(value: int) -> None:
            nonlocal pending_height_px, edited
            edited = True
            pending_height_px = height_px if value == percent else value * DESKTOP_PET_BASE_HEIGHT_PX / 100
            label.setText(f"当前大小：{value}%")
            scale_menu.setTitle(f"大小：{value}%")
            self.window.set_height_preview(pending_height_px)

        def commit() -> None:
            # Let the entire popup disappear before decoding at the final size.
            if edited:
                timer.start(0)
            else:
                timer.deleteLater()

        slider.valueChanged.connect(changed)
        menu.aboutToHide.connect(commit)
        return scale_menu

    def _set_display_height(self, height_px: float) -> None:
        if abs(self._current_height_px() - height_px) < 0.0001:
            self.window.set_height_preview(None)
            return
        self._display_height_px = height_px
        self._apply_presentation()
        self._enqueue_animation_preloads()
        patch = {"displayHeightPx": height_px}
        placement = self.window.placement()
        if placement is not None:
            patch["placement"] = placement
        self._persist(patch)

    def _play_manual_action(self, state_name: str) -> None:
        self.window.cancel_travel()
        self._manual_pause_until = time.monotonic() + 30
        if self._pack is None or state_name not in self._pack.states:
            return
        self._idle_scheduler.note_activity()
        if state_name == self._sleep_state():
            self._auto_rest_active = False
            self._reaction_timer.stop()
            self._transient_state = ""
            self.set_state(state_name)
        else:
            self._request_reaction(state_name)

    def _is_action_ready(self, state_name: str) -> bool:
        if self._pack is None:
            return False
        animation = self._animation_cache.get(state_name)
        return animation is not None and self.window.is_animation_prepared(self._pack, animation)

    def _load_frames(self, pack: DesktopPetPack, state_name: str, target: QSize,
                     cached: LoadedDesktopPetAnimation | None = None, *,
                     cancel: Event | None = None,
                     append_frames: Callable[[int, DesktopPetFrames], None] | None = None
                     ) -> tuple[LoadedDesktopPetAnimation, DesktopPetFrames]:
        if append_frames is None:
            animation = cached or self._client.load_animation(pack, state_name, max_concurrency=4, cancel=cancel)
            if cancel is not None and cancel.is_set():
                raise CancelledError()
            return animation, prepare_desktop_pet_frames(pack, animation, target)

        state = pack.states[state_name]
        batch: list[bytes] = []
        images = []
        bounds = QRect()

        def receive_frame(payload: bytes) -> None:
            nonlocal bounds
            batch.append(payload)
            if len(batch) < _STARTUP_FRAME_BATCH_SIZE and len(images) + len(batch) < len(state.asset_urls):
                return
            decoded = decode_desktop_pet_frames(LoadedDesktopPetAnimation(state, tuple(batch)), target)
            if not decoded.images:
                raise ValueError(f"Could not decode desktop pet action {state.name}.")
            if cancel is not None and cancel.is_set():
                raise CancelledError()
            append_frames(len(images), decoded)
            images.extend(decoded.images)
            bounds = bounds.united(decoded.bounds)
            batch.clear()

        animation = self._client.load_animation(pack, state_name, max_concurrency=4, asset_ready=receive_frame, cancel=cancel)
        return animation, DesktopPetFrames(target, tuple(images), (), bounds)

    def _cache_animation(self, animation: LoadedDesktopPetAnimation, frames: DesktopPetFrames | None = None) -> bool:
        if self._pack is None or animation.state.name not in self._pack.states:
            return False
        if not self.window.prepare_animation(self._pack, animation, frames):
            return False
        self._animation_cache[animation.state.name] = animation
        source = frame_source(animation.state)
        for state in self._pack.states.values():
            if state.name != animation.state.name and frame_source(state) == source:
                self._animation_cache[state.name] = LoadedDesktopPetAnimation(state, animation.assets)
        for state, previous in tuple(self._animation_cache.items()):
            if not self.window.has_decoded_frames(self._pack, previous):
                self._animation_cache.pop(state)
        return True

    def _enqueue_animation_preloads(self) -> None:
        if self._pack is None or not self.visible:
            return
        group = self._companion_animation_set()
        scope = (self._pack.pack_id, self.window._target_size(self._pack).toTuple(), group)
        if self._preload_scope == scope:
            return
        self._preload_scope = scope
        interaction_states = [
            state_name
            for state_name in ("attention", "lift", "drag", "throw", "airborne", "move", "run", "teleport-out", "teleport-in")
            if state_name in self._pack.states
        ]
        one_shot_states = [
            state_name
            for state_name, state in self._pack.states.items()
            if state_name != "idle" and state_name not in interaction_states and not state.loop
        ]
        looping_states = [
            state_name
            for state_name, state in self._pack.states.items()
            if state_name != "idle" and state_name not in interaction_states and state.loop
        ]
        mode_states = [group.idle_state, *group.click_states, *group.random_states] if group else []
        states = mode_states + interaction_states
        if len(self._pack.states) <= 20:
            states += one_shot_states + looping_states
        self._queue_action_preloads(states)

    def _queue_action_preloads(self, states: Iterable[str]) -> None:
        if self._pack is None or not self.visible:
            return
        queued = set(self._preload_queue)
        queued.add(self._preloading_state)
        for state_name in states:
            if state_name in self._pack.states and state_name not in queued and not self._is_action_ready(state_name):
                self._preload_queue.append(state_name)
                queued.add(state_name)
        self._start_next_animation_preload()

    def _start_next_animation_preload(self) -> None:
        if self._preload_task is not None or self._animation_task is not None or self._pack is None or not self.visible:
            return
        while self._preload_queue:
            state_name = self._preload_queue.popleft()
            if self._is_action_ready(state_name):
                continue
            cached_animation = self._animation_cache.get(state_name)
            pack = self._pack
            target = self.window._target_size(pack)

            def completed(task: QtAsyncTask, result: object, *, requested_state=state_name, requested_pack=pack) -> None:
                if self._preload_task is not task:
                    return
                self._preload_task = None
                self._preloading_state = ""
                self._preloading_source = None
                if self._pack is requested_pack and not self._closed and self.visible:
                    if isinstance(result, tuple):
                        animation, frames = result
                        if animation.state.name == requested_state:
                            self._cache_animation(animation, frames)
                    pending = requested_pack.states.get(self._requested_state) or requested_pack.states["idle"]
                    if frame_source(pending) == frame_source(requested_pack.states[requested_state]):
                        self.set_state(self._requested_state)
                self._start_next_animation_preload()

            self._preloading_state = state_name
            self._preloading_source = (pack, frame_source(pack.states[state_name]))
            self._preload_task = self._start_read(
                lambda cancel: self._load_frames(pack, state_name, target, cached_animation, cancel=cancel),
                completed,
            )
            return

    def _mute_for_one_hour(self) -> None:
        self._reaction_timer.stop()
        self._transient_state = ""
        self._companion.pause()
        self._muted_until = time.monotonic() + 60 * 60
        self.window.hide_bubble()
        self.set_state("sleep")
