from __future__ import annotations

from .timeout_settings import get_timeout_seconds

import json
import socket
import threading
from collections.abc import Iterator
from http.client import HTTPConnection, HTTPException, HTTPResponse
from typing import BinaryIO
from urllib.request import HTTPHandler, Request, build_opener

from PySide6.QtCore import QObject, Signal


def iter_sse_events(stream: BinaryIO) -> Iterator[tuple[str, object]]:
    event_name = "message"
    data_lines: list[str] = []
    while True:
        raw_line = stream.readline()
        if not raw_line:
            return
        line = raw_line.decode("utf-8", errors="replace").rstrip("\r\n")
        if not line:
            if data_lines:
                raw_data = "\n".join(data_lines)
                try:
                    data: object = json.loads(raw_data)
                except json.JSONDecodeError:
                    data = raw_data
                yield event_name, data
            event_name = "message"
            data_lines = []
        elif line.startswith("event:"):
            event_name = line[6:].strip() or "message"
        elif line.startswith("data:"):
            data_lines.append(line[5:].lstrip())


class DesktopPetEventStream(QObject):
    """Reconnectable Manager SSE adapter; it never owns work-event policy."""

    work_ended = Signal(object)
    work_changed = Signal(object)
    role_panel_message = Signal(object)
    persona_chat_history_changed = Signal(object)
    settings_changed = Signal(object)
    catalog_changed = Signal(object)
    plugins_changed = Signal()
    agent_directory_changed = Signal()
    motion_requested = Signal(object)
    companion_changed = Signal(object)
    companion_reaction = Signal(object)
    playback_changed = Signal(object)
    voice_assistant_presentation = Signal(object)
    voice_assistant_playback = Signal(object)
    connection_changed = Signal(bool)

    def __init__(self, manager_url: str, *, path: str = "/api/events") -> None:
        super().__init__()
        self._url = f"{manager_url.rstrip('/')}{path}"
        self._headers = {"accept": "text/event-stream"}
        if path == "/api/events":
            self._headers["x-rabiroute-desktop-presentation"] = "1"
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._reader: socket.socket | None = None
        self._reader_lock = threading.Lock()
        self._connected = False

    @property
    def connected(self) -> bool:
        return self._connected

    def start(self) -> None:
        if self._thread is not None and self._thread.is_alive():
            return
        self._stop.clear()
        self._thread = threading.Thread(target=self._run, name="rabi-desktop-pet-events", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        # Closing HTTPResponse here waits for the reader's buffered I/O lock.
        # Wake only this subscription and let the worker close its own response.
        with self._reader_lock:
            if self._reader is not None:
                try:
                    self._reader.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass  # The peer already closed this subscription.
        thread = self._thread
        if thread is not None and thread is not threading.current_thread() and thread.is_alive():
            thread.join(timeout=get_timeout_seconds("desktop.pet.eventsStop", 2))
        if thread is None or not thread.is_alive():
            self._thread = None

    def _watch_socket(self, connection: socket.socket) -> None:
        with self._reader_lock:
            if self._stop.is_set():
                raise InterruptedError("Subscription stopped during connect")
            if self._reader is not None:
                self._reader.close()
            # urllib relinquishes its socket when it hands off the response.
            self._reader = connection.dup()

    def _open_subscription(self) -> HTTPResponse:
        watch = self._watch_socket

        class SubscriptionConnection(HTTPConnection):
            def connect(self) -> None:
                super().connect()
                watch(self.sock)  # Arm cancellation before waiting for headers.

        class SubscriptionHandler(HTTPHandler):
            def http_open(self, request: Request) -> HTTPResponse:
                return self.do_open(SubscriptionConnection, request)

        request = Request(self._url, method="GET", headers=self._headers)
        return build_opener(SubscriptionHandler()).open(
            request, timeout=get_timeout_seconds("desktop.pet.eventsIdle", 65)
        )

    def _run(self) -> None:
        while not self._stop.is_set():
            try:
                with self._open_subscription() as response:
                    if self._stop.is_set():
                        return
                    if not self._connected:
                        self._connected = True
                        self.connection_changed.emit(True)
                    for event_name, payload in iter_sse_events(response):
                        if self._stop.is_set():
                            return
                        if event_name == "work_ended" and isinstance(payload, dict):
                            self.work_ended.emit(payload)
                        elif event_name == "desktop_pet_work" and isinstance(payload, dict):
                            self.work_changed.emit(payload)
                        elif event_name == "role_panel_message" and isinstance(payload, dict):
                            self.role_panel_message.emit(payload)
                        elif event_name == "persona_chat_history_changed" and isinstance(payload, dict):
                            self.persona_chat_history_changed.emit(payload)
                        elif event_name == "desktop_pet_motion_requested" and isinstance(payload, dict):
                            self.motion_requested.emit(payload)
                        elif event_name == "desktop_settings_changed" and isinstance(payload, dict):
                            self.settings_changed.emit(payload)
                        elif event_name == "route_catalog_startup_changed" and isinstance(payload, dict):
                            self.catalog_changed.emit(payload)
                        elif event_name == "agent_thread_directory_changed":
                            self.agent_directory_changed.emit()
                        elif event_name == "plugin_catalog_changed":
                            self.plugins_changed.emit()
                        elif event_name == "companion_changed" and isinstance(payload, dict):
                            self.companion_changed.emit(payload)
                        elif event_name == "companion_reaction" and isinstance(payload, dict):
                            self.companion_reaction.emit(payload)
                        elif event_name == "voice_assistant_presentation" and isinstance(payload, dict):
                            self.voice_assistant_presentation.emit(payload)
                        elif event_name == "voice_assistant_companion_playback" and isinstance(payload, dict):
                            self.voice_assistant_playback.emit(payload)
                        elif event_name == "playback_changed" and isinstance(payload, dict):
                            self.playback_changed.emit(payload)
            except (OSError, HTTPException, ValueError):
                pass
            finally:
                with self._reader_lock:
                    if self._reader is not None:
                        self._reader.close()
                        self._reader = None
                if self._connected:
                    self._connected = False
                    if not self._stop.is_set():
                        self.connection_changed.emit(False)
            self._stop.wait(3.0)
