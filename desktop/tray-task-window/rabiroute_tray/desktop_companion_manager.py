from __future__ import annotations

import json
from urllib.request import Request, urlopen

from PySide6.QtCore import QObject

from .desktop_pet_companion import DesktopPetCompanion
from .desktop_pet_events import DesktopPetEventStream
from .qt_async import start_qt_task
from .timeout_settings import get_timeout_seconds


class DesktopCompanionManager(QObject):
    """Owns companion capture for the desktop host, independent of avatar renderers."""

    def __init__(self, manager_url: str, parent: QObject) -> None:
        super().__init__(parent)
        self._manager_url = manager_url.rstrip("/")
        self.events = DesktopPetEventStream(manager_url)
        self.speech_events = DesktopPetEventStream(manager_url, path="/api/speech/events")
        self._roles: dict[str, DesktopPetCompanion] = {}
        self._connection = 0
        self._connected = False
        self._closed = False
        self._playback_revision = 0
        self._assistant_revision = 0
        self._playing_voice = None
        self._assistant_voice = None
        self.events.connection_changed.connect(self._connection_changed)
        self.events.plugins_changed.connect(self._reconcile)
        self.events.companion_changed.connect(self._activity_changed)
        self.events.voice_assistant_playback.connect(self._assistant_playback_changed)
        self.speech_events.playback_changed.connect(self._playback_changed)
        self.speech_events.connection_changed.connect(self._speech_connection_changed)
        self.events.start()
        self.speech_events.start()

    def for_role(self, role_id: str) -> DesktopPetCompanion:
        companion = self._roles.get(role_id)
        if companion is None:
            companion = DesktopPetCompanion(self._manager_url, role_id, self)
            companion.set_playback_active(role_id in (self._playing_voice, self._assistant_voice))
            self._roles[role_id] = companion
        return companion

    def _read(self, path: str) -> dict:
        request = Request(self._manager_url + path, headers={"accept": "application/json"})
        with urlopen(request, timeout=get_timeout_seconds("desktop.pet.companion", 12)) as response:
            payload = json.load(response)
        return payload.get("data", payload)

    def _connection_changed(self, connected: bool) -> None:
        if self._closed:
            return
        self._connected = connected
        self._connection += 1
        if not connected:
            self._assistant_voice = None
            self._suppress_playback()
            for companion in self._roles.values():
                companion.disconnect()
            return
        self._reconcile()

    def _reconcile(self) -> None:
        if self._closed or not self._connected:
            return
        connection = self._connection
        assistant_revision = self._assistant_revision
        def completed(_task, result) -> None:
            if self._closed or connection != self._connection:
                return
            if isinstance(result, dict):
                if assistant_revision == self._assistant_revision:
                    self._assistant_voice = result.get("playbackRoleId")
                    self._suppress_playback()
                for role_id in result.get("roleIds", []):
                    if isinstance(role_id, str) and role_id:
                        self.for_role(role_id)
            for companion in self._roles.values():
                companion.reconnect()
        start_qt_task(lambda: self._read("/api/companion/desktop"), completed)

    def _activity_changed(self, event: dict) -> None:
        if self._closed:
            return
        role_id, session = event.get("roleId"), event.get("session") or {}
        if not isinstance(role_id, str) or not isinstance(session, dict):
            return
        companion = self._roles.get(role_id)
        if companion is None and session.get("observationOwner") == "desktop" and session.get("status") == "active":
            companion = self.for_role(role_id)
        if companion is not None:
            companion.receive(session)

    def _playback_changed(self, payload: object) -> None:
        if not isinstance(payload, dict) or self._closed:
            return
        self._playback_revision += 1
        job = next((item for item in payload.get("jobs", []) if isinstance(item, dict)
                    and item.get("id") == payload.get("current") and item.get("status") == "playing"), None)
        self._playing_voice = job.get("voice") if job else None
        self._suppress_playback()

    def _assistant_playback_changed(self, event: dict) -> None:
        if self._closed:
            return
        self._assistant_revision += 1
        role_id = event.get("roleId")
        if event.get("playing") is True:
            self._assistant_voice = role_id
        elif role_id == self._assistant_voice:
            self._assistant_voice = None
        self._suppress_playback()

    def _suppress_playback(self) -> None:
        for role_id, companion in self._roles.items():
            companion.set_playback_active(role_id in (self._playing_voice, self._assistant_voice))

    def _speech_connection_changed(self, connected: bool) -> None:
        if self._closed:
            return
        if not connected:
            self._playback_changed({})
            return
        revision = self._playback_revision
        def completed(_task, result) -> None:
            if revision == self._playback_revision:
                self._playback_changed(result)
        start_qt_task(lambda: self._read("/api/speech/playback/status"), completed)

    def close(self) -> None:
        self._closed = True
        for companion in self._roles.values():
            companion.close()
        self.events.stop()
        self.speech_events.stop()
