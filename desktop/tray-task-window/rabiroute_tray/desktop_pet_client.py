from __future__ import annotations

from .timeout_settings import get_timeout_seconds

import json
import hashlib
import time
from collections.abc import Callable
from concurrent.futures import CancelledError, Future, ThreadPoolExecutor
from functools import partial
from dataclasses import dataclass, field
from math import isfinite
from threading import Event
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urljoin
from urllib.request import Request, urlopen

from .desktop_pet_dialogue import DesktopPetDialogue, parse_desktop_pet_dialogue


@dataclass(frozen=True)
class DesktopPetState:
    name: str
    kind: str
    asset_urls: tuple[str, ...]
    fps: int
    loop: bool
    next_state: str = ""


@dataclass(frozen=True)
class DesktopPetIdleBehavior:
    random_min_seconds: float = 0.0
    random_max_seconds: float = 0.0
    random_states: tuple[str, ...] = ()
    sleep_after_seconds: float = 0.0
    sleep_state: str = ""
    idle_state: str = "idle"
    rotate_each_loop: bool = False
    loop_range: tuple[int, int] | None = None


@dataclass(frozen=True)
class DesktopPetModeAnimationSet:
    idle_state: str
    random_min_seconds: float = 0.0
    random_max_seconds: float = 0.0
    random_states: tuple[str, ...] = ()
    click_states: tuple[str, ...] = ()

    loop_range: tuple[int, int] | None = None

    def idle_behavior(self) -> DesktopPetIdleBehavior:
        return DesktopPetIdleBehavior(self.random_min_seconds, self.random_max_seconds,
                                      self.random_states, idle_state=self.idle_state, loop_range=self.loop_range)


@dataclass(frozen=True)
class DesktopPetPack:
    pack_id: str
    name: str
    persona_id: str
    canvas_width: int
    canvas_height: int
    scale: float
    states: dict[str, DesktopPetState]
    idle_behavior: DesktopPetIdleBehavior = DesktopPetIdleBehavior()
    source_facing: str = "right"
    companion_states: dict[str, str] = field(default_factory=dict)
    mode_animation_sets: dict[str, DesktopPetModeAnimationSet] = field(default_factory=dict)


@dataclass(frozen=True)
class LoadedDesktopPetAnimation:
    state: DesktopPetState
    assets: tuple[bytes, ...]


DESKTOP_PET_BASE_HEIGHT_PX = 512


@dataclass(frozen=True)
class DesktopPetBinding:
    enabled: bool = False
    pack_id: str = ""
    placement: dict[str, object] | None = None
    scale: float = 0.5
    opacity: float = 1.0
    always_on_top: bool = True
    click_through: bool = False
    locked: bool = False
    hide_on_fullscreen: bool = True
    bubble_enabled: bool = True
    conversation_bubbles_enabled: bool = True
    companion_bubbles_enabled: bool = True
    system_bubbles_enabled: bool = True
    bubble_style: dict[str, object] = field(default_factory=dict)
    fps_cap: int = 15
    walk_speed_percent: float = 100.0
    run_speed_percent: float = 100.0
    wander_enabled: bool = False
    wander_to_active_window: bool = False
    wander_corners: tuple[str, ...] = ("bottom-right", "bottom-left")
    wander_wait_min_seconds: float = 45.0
    wander_wait_max_seconds: float = 90.0
    random_idle_enabled: bool = True
    random_idle_intervals: dict[str, tuple[float, float]] = field(default_factory=dict)
    auto_sleep_enabled: bool = True
    idle_rotation_enabled: bool = True
    random_idle_loops: dict[str, tuple[int, int]] = field(default_factory=dict)
    idle_animations: tuple[str, ...] = ()
    click_animations: tuple[str, ...] = ()
    work_animations_enabled: bool = True
    work_scope_mode: str = "bound"
    work_scopes: tuple[tuple[str, str, str], ...] = ()
    work_bubbles_enabled: bool = True
    work_bubble_progress: str = "step"
    work_bubble_result_seconds: int = 10
    work_bubble_open_session: bool = True
    work_animations: dict[str, tuple[str, ...]] = field(default_factory=dict)
    display_height_px: float | None = None


@dataclass(frozen=True)
class DesktopPetPersona:
    persona_id: str
    name: str
    binding: DesktopPetBinding


def _bounded_number(value: object, fallback: float, minimum: float, maximum: float) -> float:
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return fallback
    return max(minimum, min(maximum, parsed))


def parse_desktop_pet_binding(value: object) -> DesktopPetBinding:
    row = value if isinstance(value, dict) else {}
    pack_id = str(row.get("packId") or "").strip()
    raw_work_animations = row.get("workAnimations")
    raw_intervals = row.get("randomIdleIntervals")
    raw_height_px = row.get("displayHeightPx")
    def animation_ids(value: object, limit: int = 128) -> tuple[str, ...]:
        return tuple(state for state in value[:limit] if isinstance(state, str)) if isinstance(value, list) else ()
    return DesktopPetBinding(
        enabled=row.get("enabled") is True and bool(pack_id),
        pack_id=pack_id,
        placement=row.get("placement") if isinstance(row.get("placement"), dict) else None,
        scale=_bounded_number(row.get("scale"), 0.5, 0.1, 2),
        display_height_px=(
            _bounded_number(raw_height_px, DESKTOP_PET_BASE_HEIGHT_PX / 2,
                            1, DESKTOP_PET_BASE_HEIGHT_PX * 2)
            if type(raw_height_px) in (int, float) and isfinite(raw_height_px)
            else None
        ),
        opacity=_bounded_number(row.get("opacity"), 1, 0.2, 1),
        always_on_top=row.get("alwaysOnTop") is not False,
        click_through=row.get("clickThrough") is True,
        locked=row.get("locked") is True,
        hide_on_fullscreen=row.get("hideOnFullscreen") is not False,
        bubble_enabled=row.get("bubbleEnabled") is not False,
        conversation_bubbles_enabled=row.get("conversationBubblesEnabled") is not False,
        companion_bubbles_enabled=row.get("companionBubblesEnabled") is not False,
        system_bubbles_enabled=row.get("systemBubblesEnabled") is not False,
        bubble_style=dict(row["bubbleStyle"]) if isinstance(row.get("bubbleStyle"), dict) else {},
        fps_cap=int(_bounded_number(row.get("fpsCap"), 15, 6, 24)),
        walk_speed_percent=_bounded_number(row.get("walkSpeedPercent"), 100, 25, 400),
        run_speed_percent=_bounded_number(row.get("runSpeedPercent"), 100, 25, 400),
        wander_enabled=row.get("wanderEnabled") is True,
        wander_to_active_window=row.get("wanderToActiveWindow") is True,
        wander_corners=tuple(corner for corner in ("bottom-right", "bottom-left", "top-right", "top-left")
                             if corner in row.get("wanderCorners", ["bottom-right", "bottom-left"]))
        if isinstance(row.get("wanderCorners", []), list) else (),
        wander_wait_min_seconds=_bounded_number(row.get("wanderWaitMinSeconds"), 45, 5, 3600),
        wander_wait_max_seconds=_bounded_number(row.get("wanderWaitMaxSeconds"), 90,
                                               _bounded_number(row.get("wanderWaitMinSeconds"), 45, 5, 3600), 3600),
        random_idle_enabled=row.get("randomIdleEnabled") is not False,
        random_idle_intervals={
            scene: (interval["min"], interval["max"])
            for scene, interval in raw_intervals.items()
            if isinstance(interval, dict) and all(type(interval.get(bound)) in (int, float) for bound in ("min", "max"))
            and interval.get("unit") != "loops" and 5 <= interval["min"] <= interval["max"] <= 3600
        } if isinstance(raw_intervals, dict) else {},
        auto_sleep_enabled=row.get("autoSleepEnabled") is not False,
        idle_rotation_enabled=row.get("idleRotationEnabled") is not False and not (
            isinstance(raw_intervals, dict) and isinstance(raw_intervals.get("daily"), dict)
            and raw_intervals["daily"].get("unit") in ("loops", "seconds")),
        random_idle_loops={
            scene: (interval["min"], interval["max"]) for scene, interval in raw_intervals.items()
            if isinstance(interval, dict) and interval.get("unit") == "loops"
            and all(type(interval.get(bound)) is int for bound in ("min", "max"))
            and 1 <= interval["min"] <= interval["max"] <= 3600
        } if isinstance(raw_intervals, dict) else {},
        idle_animations=animation_ids(row.get("idleAnimations")),
        click_animations=animation_ids(row.get("clickAnimations")),
        work_animations_enabled=row.get("workAnimationsEnabled") is not False,
        work_scope_mode=row["workScopeMode"] if row.get("workScopeMode") in ("custom", "all") else "bound",
        work_scopes=tuple(
            (str(scope.get("cwd") or ""), str(scope.get("agentType") or ""), str(scope.get("model") or ""))
            for scope in row["workScopes"][:32] if isinstance(scope, dict)
        ) if isinstance(row.get("workScopes"), list) else (),
        work_bubbles_enabled=row.get("workBubblesEnabled") is not False,
        work_bubble_progress=row["workBubbleProgress"] if row.get("workBubbleProgress") in ("phase", "hidden") else "step",
        work_bubble_result_seconds=int(_bounded_number(row.get("workBubbleResultSeconds"), 10, 0, 60)),
        work_bubble_open_session=row.get("workBubbleOpenSession") is not False,
        work_animations={
            phase: animation_ids(states, 32)
            for phase, states in raw_work_animations.items() if isinstance(states, list)
        } if isinstance(raw_work_animations, dict) else {},
    )


class DesktopPetRosterClient:
    """Reads the Manager-owned persona roster and its per-persona pet bindings."""

    def __init__(self, manager_url: str, timeout_seconds: float = 10.0) -> None:
        self.manager_url = manager_url.rstrip("/")
        self.timeout_seconds = timeout_seconds

    def roster(self) -> tuple[DesktopPetPersona, ...]:
        settings_payload = self._get_json("/api/desktop/settings")
        personas_payload = self._get_json("/api/personas")
        settings = (
            settings_payload.get("data")
            if isinstance(settings_payload, dict) and isinstance(settings_payload.get("data"), dict)
            else {}
        )
        pets = settings.get("pets") if isinstance(settings.get("pets"), dict) else {}
        persona_rows = (
            personas_payload.get("personas")
            if isinstance(personas_payload, dict) and isinstance(personas_payload.get("personas"), list)
            else []
        )
        names: dict[str, str] = {}
        for row in persona_rows:
            if not isinstance(row, dict):
                continue
            persona_id = str(row.get("personaId") or "").strip()
            if persona_id:
                names[persona_id] = str(row.get("name") or persona_id).strip() or persona_id

        roster: list[DesktopPetPersona] = []
        for persona_id, raw_binding in pets.items():
            if not isinstance(persona_id, str) or persona_id not in names:
                continue
            binding = parse_desktop_pet_binding(raw_binding)
            if not binding.enabled or not binding.pack_id:
                continue
            roster.append(DesktopPetPersona(persona_id, names[persona_id], binding))
        return tuple(sorted(roster, key=lambda item: (item.name, item.persona_id)))

    def _get_json(self, path: str) -> object:
        url = urljoin(f"{self.manager_url}/", path.lstrip("/"))
        request = Request(url, method="GET", headers={"accept": "application/json"})
        with urlopen(request, timeout=get_timeout_seconds("desktop.pet.request", self.timeout_seconds)) as response:
            return json.loads(response.read().decode("utf-8"))


def parse_desktop_pet_catalog(payload: object, persona_id: str) -> tuple[DesktopPetPack, ...]:
    root = payload if isinstance(payload, dict) else {}
    data = root.get("data") if isinstance(root.get("data"), dict) else {}
    if data.get("personaId") != persona_id:
        raise ValueError("Manager desktop pet catalog returned a different persona.")
    rows = data.get("packs") if isinstance(data.get("packs"), list) else []
    packs: list[DesktopPetPack] = []
    for row in rows:
        if not isinstance(row, dict) or row.get("personaId") != persona_id:
            continue
        pack_id = str(row.get("id") or "").strip()
        if not pack_id:
            continue
        canvas = row.get("canvas") if isinstance(row.get("canvas"), dict) else {}
        raw_states = row.get("states") if isinstance(row.get("states"), dict) else {}
        states: dict[str, DesktopPetState] = {}
        for name, raw_state in raw_states.items():
            if not isinstance(name, str) or not isinstance(raw_state, dict):
                continue
            kind = str(raw_state.get("type") or "")
            urls = raw_state.get("assets") if isinstance(raw_state.get("assets"), list) else []
            asset_urls = tuple(str(url) for url in urls if isinstance(url, str) and url.startswith("/"))
            if kind not in {"gif", "webp", "png-sequence"} or not asset_urls:
                continue
            states[name] = DesktopPetState(
                name=name,
                kind=kind,
                asset_urls=asset_urls,
                fps=int(_bounded_number(raw_state.get("fps"), 12, 1, 24)),
                loop=raw_state.get("loop") is not False,
                next_state=str(raw_state.get("next") or ""),
            )
        if "idle" not in states:
            continue
        raw_idle_behavior = row.get("idleBehavior") if isinstance(row.get("idleBehavior"), dict) else {}
        random_states = tuple(
            name
            for name in raw_idle_behavior.get("randomStates", [])
            if isinstance(name, str)
            and name != "idle"
            and name in states
            and not states[name].loop
            and states[name].next_state == "idle"
        ) if isinstance(raw_idle_behavior.get("randomStates"), list) else ()
        sleep_state = str(raw_idle_behavior.get("sleepState") or "")
        if sleep_state not in states or not states[sleep_state].loop or sleep_state == "idle":
            sleep_state = ""
        random_min_seconds = _bounded_number(raw_idle_behavior.get("randomMinSeconds"), 0, 0, 3600)
        random_max_seconds = _bounded_number(
            raw_idle_behavior.get("randomMaxSeconds"),
            random_min_seconds,
            random_min_seconds,
            3600,
        )
        idle_behavior = DesktopPetIdleBehavior(
            random_min_seconds=random_min_seconds if random_states else 0,
            random_max_seconds=random_max_seconds if random_states else 0,
            random_states=random_states,
            sleep_after_seconds=(
                _bounded_number(raw_idle_behavior.get("sleepAfterSeconds"), 0, 0, 86400)
                if sleep_state
                else 0
            ),
            sleep_state=sleep_state,
        )
        mode_sets: dict[str, DesktopPetModeAnimationSet] = {}
        raw_mode_sets = row.get("modeAnimationSets")
        for mode_id, group in (raw_mode_sets.items() if isinstance(raw_mode_sets, dict) else ()):
            if not isinstance(mode_id, str) or not isinstance(group, dict):
                continue
            idle_state = str(group.get("idleState") or "")
            if idle_state not in states or not states[idle_state].loop:
                continue

            def action_pool(field: str) -> tuple[str, ...]:
                values = group.get(field)
                return tuple(dict.fromkeys(name for name in values
                    if isinstance(name, str) and name in states and not states[name].loop
                    and states[name].next_state == idle_state)) if isinstance(values, list) else ()

            minimum = _bounded_number(group.get("randomMinSeconds"), 90, 0, 3600)
            mode_sets[mode_id] = DesktopPetModeAnimationSet(idle_state, minimum,
                _bounded_number(group.get("randomMaxSeconds"), max(240, minimum), minimum, 3600),
                action_pool("randomStates"), action_pool("clickStates"))
        packs.append(
            DesktopPetPack(
                pack_id=pack_id,
                name=str(row.get("name") or pack_id),
                persona_id=persona_id,
                canvas_width=int(_bounded_number(canvas.get("width"), 512, 1, 2048)),
                canvas_height=int(_bounded_number(canvas.get("height"), 512, 1, 2048)),
                scale=_bounded_number(row.get("scale"), 0.5, 0.1, 2),
                states=states,
                idle_behavior=idle_behavior,
                source_facing="left" if row.get("sourceFacing") == "left" else "right",
                companion_states={kind: state for kind, state in row.get("companionStates", {}).items()
                                  if isinstance(kind, str) and isinstance(state, str)
                                  and state in states and states[state].loop}
                if isinstance(row.get("companionStates"), dict) else {},
                mode_animation_sets=mode_sets,
            )
        )
    return tuple(packs)


class DesktopPetWorkBindingMissing(LookupError):
    """The Manager has no current local binding matching the work bubble."""


def _check_cancelled(cancel: Event | None) -> None:
    if cancel is not None and cancel.is_set():
        raise CancelledError()


def _wait_for_read(delay: float, cancel: Event | None) -> None:
    if cancel is None:
        time.sleep(delay)
    elif cancel.wait(delay):
        raise CancelledError()


class DesktopPetClient:
    """Thin HTTP adapter. Manager remains the only owner of persona pack files."""

    def __init__(
        self,
        manager_url: str,
        persona_id: str,
        timeout_seconds: float = 10.0,
        asset_interval_seconds: float = 0.1,
    ) -> None:
        self.manager_url = manager_url.rstrip("/")
        self.persona_id = persona_id
        self.timeout_seconds = timeout_seconds
        self.asset_interval_seconds = max(0.0, asset_interval_seconds)

    def dialogue(self) -> DesktopPetDialogue:
        role_id = quote(self.persona_id, safe="")
        request = Request(f"{self.manager_url}/api/desktop-pet/roles/{role_id}/dialogue")
        with urlopen(request, timeout=get_timeout_seconds("desktop.pet.dialogue", 5)) as response:
            payload = json.loads(response.read().decode("utf-8"))
        return parse_desktop_pet_dialogue(payload, self.persona_id)

    def record_speech(self, job: dict) -> None:
        if job.get("voice") != self.persona_id:
            raise ValueError("Desktop pet speech belongs to a different persona.")
        body = dict(personaId=self.persona_id, voice=self.persona_id, kind="tts", id=job.get("id"),
                    text=job.get("text"), time=job.get("started_at", job.get("startedAt")))
        role_id = quote(self.persona_id, safe="")
        request = Request(f"{self.manager_url}/api/desktop-pet/roles/{role_id}/transcripts", method="POST",
                          data=json.dumps(body).encode("utf-8"), headers={"content-type": "application/json"})
        with urlopen(request, timeout=get_timeout_seconds("desktop.pet.dialogue", 5)) as response:
            payload = json.loads(response.read().decode("utf-8"))
        if payload.get("code") != 0 or payload.get("data", {}).get("personaId") != self.persona_id:
            raise ValueError("Manager did not confirm the desktop pet transcript.")

    def packs(self, *, cancel: Event | None = None) -> tuple[DesktopPetPack, ...]:
        role_id = quote(self.persona_id, safe="")
        payload = json.loads(
            self._get(f"/api/desktop-pet/roles/{role_id}/packs?scope=runtime", cancel=cancel).decode("utf-8")
        )
        return parse_desktop_pet_catalog(payload, self.persona_id)

    def binding(self, *, cancel: Event | None = None) -> DesktopPetBinding:
        role_id = quote(self.persona_id, safe="")
        payload = json.loads(self._get(f"/api/desktop-pet/roles/{role_id}", cancel=cancel).decode("utf-8"))
        return self._confirmed_binding(payload)

    def update_binding(self, patch: dict[str, object]) -> DesktopPetBinding:
        role_id = quote(self.persona_id, safe="")
        url = urljoin(f"{self.manager_url}/", f"api/desktop-pet/roles/{role_id}")
        body = json.dumps({"personaId": self.persona_id, **patch}, ensure_ascii=False).encode("utf-8")
        request = Request(url, data=body, method="PATCH", headers={"content-type": "application/json; charset=utf-8"})
        with urlopen(request, timeout=get_timeout_seconds("desktop.pet.request", self.timeout_seconds)) as response:
            payload = json.loads(response.read().decode("utf-8"))
        return self._confirmed_binding(payload)

    def _confirmed_binding(self, payload: object) -> DesktopPetBinding:
        if not isinstance(payload, dict) or payload.get("code", 0) != 0:
            raise ValueError("Manager did not confirm the desktop pet binding.")
        data = payload.get("data")
        if not isinstance(data, dict) or data.get("personaId") != self.persona_id:
            raise ValueError("Manager desktop pet binding returned a different persona.")
        if not isinstance(data.get("binding"), dict):
            raise ValueError("Manager did not return the desktop pet binding.")
        return parse_desktop_pet_binding(data["binding"])

    def utterance_speech_default(self, tts: bool | None = None) -> bool:
        role_id = quote(self.persona_id, safe="")
        url = f"{self.manager_url}/api/desktop-pet/roles/{role_id}/speech-settings"
        request = Request(url) if tts is None else Request(
            url, method="PATCH", data=json.dumps({"tts": tts}).encode("utf-8"),
            headers={"content-type": "application/json"})
        with urlopen(request, timeout=get_timeout_seconds("desktop.pet.request", self.timeout_seconds)) as response:
            payload = json.load(response)
        data = payload.get("data") or {}
        if payload.get("code") != 0 or data.get("personaId") != self.persona_id or not isinstance(data.get("tts"), bool):
            raise ValueError("Manager did not confirm the pet's default speech setting.")
        return data["tts"]

    def open_work_session(self, open_key: str) -> None:
        payload = json.loads(self._get("/api/codex-hook/sessions").decode("utf-8"))
        for binding in payload["data"]["sessions"]:
            session_id = binding.get("sessionId")
            if (binding.get("roleId") != self.persona_id or binding.get("sourceInstance")
                    or not isinstance(session_id, str) or not session_id):
                continue
            stored_provider = binding.get("agentType")
            # Older local bindings omit the provider. The cue hashes the original provider and exact session ID.
            providers = (stored_provider,) if stored_provider else ("codex", "dsh")
            provider = next((kind for kind in providers if kind in ("codex", "dsh")
                             and hashlib.sha256(json.dumps([kind, session_id], ensure_ascii=False,
                                                           separators=(",", ":")).encode("utf-8")).hexdigest() == open_key), None)
            if provider is None:
                continue
            target = dict(action="open", agentAdapter=provider, agentTargetId=f"local:{provider}", threadId=session_id)
            if binding.get("cwd"):
                target["cwd"] = binding["cwd"]
            request = Request(f"{self.manager_url}/api/agent/threads", method="POST",
                              headers={"content-type": "application/json"}, data=json.dumps(target).encode())
            with urlopen(request, timeout=get_timeout_seconds("desktop.pet.request", self.timeout_seconds)) as response:
                if json.load(response).get("code") != 0:
                    raise ValueError("Manager could not open the work session.")
            return
        raise DesktopPetWorkBindingMissing("The original work session is no longer bound to this persona.")

    def load_animation(
        self,
        pack: DesktopPetPack,
        state_name: str,
        *,
        max_concurrency: int = 1,
        asset_ready: Callable[[bytes], None] | None = None,
        cancel: Event | None = None,
    ) -> LoadedDesktopPetAnimation:
        """Use one cancellation event per action so a failed frame can stop its siblings."""
        _check_cancelled(cancel)
        if pack.persona_id != self.persona_id:
            raise ValueError("Desktop pet pack belongs to a different persona.")
        state = pack.states.get(state_name) or pack.states.get("idle")
        if state is None:
            raise ValueError("Desktop pet pack has no idle state.")
        workers = max(1, min(4, int(max_concurrency), len(state.asset_urls)))

        def report(payload: bytes) -> bytes:
            _check_cancelled(cancel)
            if asset_ready:
                asset_ready(payload)
            return payload

        loaded_assets: list[bytes] = []
        if workers > 1:
            # Keep one running and one queued batch ahead of the next frame.
            # A slow early frame must not start downloads for the entire action.
            urls = state.asset_urls
            cancel = cancel if cancel is not None else Event()
            download = partial(self._get, cancel=cancel)
            cursor = 0
            pending: dict[str, Future[bytes]] = {}
            resolved: dict[str, bytes] = {}
            with ThreadPoolExecutor(max_workers=workers, thread_name_prefix="desktop-pet-assets") as executor:
                try:
                    for index, url in enumerate(urls):
                        while cursor < min(index + 2 * workers, len(urls)):
                            candidate = urls[cursor]
                            cursor += 1
                            if candidate not in pending and candidate not in resolved:
                                _check_cancelled(cancel)
                                pending[candidate] = executor.submit(download, candidate)
                        if url not in resolved:
                            resolved[url] = pending.pop(url).result()
                        loaded_assets.append(report(resolved[url]))
                finally:
                    # Wake running retries before the executor joins them.
                    if pending:
                        cancel.set()
                    for task in pending.values():
                        task.cancel()
        else:
            for index, url in enumerate(state.asset_urls):
                loaded_assets.append(report(self._get(url, cancel=cancel)))
                if index + 1 < len(state.asset_urls) and self.asset_interval_seconds:
                    _wait_for_read(self.asset_interval_seconds, cancel)
        return LoadedDesktopPetAnimation(state=state, assets=tuple(loaded_assets))

    def _get(self, path_or_url: str, *, cancel: Event | None = None) -> bytes:
        url = urljoin(f"{self.manager_url}/", path_or_url.lstrip("/"))
        request = Request(url, method="GET", headers={"accept": "application/json, image/gif, image/png, image/webp"})
        for attempt in range(6):
            _check_cancelled(cancel)
            try:
                with urlopen(request, timeout=get_timeout_seconds("desktop.pet.request", self.timeout_seconds)) as response:
                    _check_cancelled(cancel)
                    payload = response.read()
                _check_cancelled(cancel)
                return payload
            except HTTPError as error:
                if error.code not in {429, 503} or attempt >= 5:
                    raise
                error.close()
            except (URLError, OSError):
                if attempt >= 5:
                    raise
            _wait_for_read(min(0.25 * (2**attempt), 4.0), cancel)

        raise RuntimeError("desktop pet request retry loop exited unexpectedly")
