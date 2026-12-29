"""Cancellation must wake only the current GET, even before its headers arrive."""
from __future__ import annotations

import os
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
from PySide6.QtWidgets import QApplication

from rabiroute_tray.desktop_pet_events import DesktopPetEventStream


class EventStreamStopTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.app = QApplication.instance() or QApplication([])

    def setUp(self) -> None:
        self.requests = []
        self.peer_closed = []
        self.no_headers = False
        self.disconnect_first = False
        owner = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def do_GET(self):
                self.close_connection = True
                owner.requests.append((self.path, self.headers.get("accept"),
                                       self.headers.get("x-rabiroute-desktop-presentation")))
                index = len(owner.requests)
                if not owner.no_headers:
                    self.send_response(200)
                    self.send_header("Content-Type", "text/event-stream")
                    self.send_header("Transfer-Encoding", "chunked")
                    self.end_headers()
                    event = "playback_changed" if self.path == "/api/speech/events" else "role_panel_message"
                    data = f'event: {event}\ndata: {{"sequence":{index}}}\n\n'.encode()
                    self.wfile.write(f"{len(data):x}\r\n".encode() + data + b"\r\n")
                    if owner.disconnect_first and index == 1:
                        self.wfile.write(b"0\r\n\r\n")
                        return
                # No idle bytes. Only client cancellation should end this read.
                self.connection.settimeout(6)
                try:
                    if not self.connection.recv(1):
                        owner.peer_closed.append(index)
                except ConnectionResetError:
                    owner.peer_closed.append(index)
                except TimeoutError:
                    pass

            def log_message(self, *args):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server_thread = threading.Thread(target=self.server.serve_forever, args=(0.05,))
        self.server_thread.start()
        self.addCleanup(self.close_server)

    def close_server(self):
        self.server.shutdown()
        self.server.server_close()
        self.server_thread.join(2)
        self.assertFalse(self.server_thread.is_alive())

    def stream(self, path="/api/events"):
        client = DesktopPetEventStream(f"http://127.0.0.1:{self.server.server_port}", path=path)
        self.addCleanup(client.stop)
        return client

    def until(self, predicate, timeout=3.0):
        deadline = time.monotonic() + timeout
        while not predicate() and time.monotonic() < deadline:
            self.app.processEvents()
            time.sleep(0.01)
        self.assertTrue(predicate(), (self.requests, self.peer_closed))

    def assert_stops(self, stream, index):
        worker = stream._thread
        self.assertIsNotNone(worker)
        start = time.monotonic()
        stream.stop()
        self.assertLess(time.monotonic() - start, 1.5)
        self.assertFalse(worker.is_alive())
        self.assertFalse(stream.connected)
        self.until(lambda: index in self.peer_closed)
        stream.stop()

    def test_cancel_while_waiting_for_response_headers(self):
        self.no_headers = True
        stream = self.stream()
        stream.start()
        self.until(lambda: len(self.requests) == 1)
        self.assert_stops(stream, 1)

    def test_idle_streams_cancel_independently_and_restart_cleanly(self):
        messages, playback = [], []
        desktop = self.stream()
        speech = self.stream("/api/speech/events")
        desktop.role_panel_message.connect(messages.append)
        speech.playback_changed.connect(playback.append)
        desktop.start()
        desktop.start()
        self.until(lambda: len(messages) == 1)
        speech.start()
        self.until(lambda: len(playback) == 1)
        self.assert_stops(desktop, 1)
        self.assertTrue(speech.connected)
        self.assertNotIn(2, self.peer_closed)
        desktop.start()
        self.until(lambda: len(messages) == 2)
        self.assert_stops(speech, 2)
        self.assert_stops(desktop, 3)
        self.assertEqual(messages, [{"sequence": 1}, {"sequence": 3}])
        self.assertEqual(playback, [{"sequence": 2}])
        self.assertEqual(self.requests, [
            ("/api/events", "text/event-stream", "1"),
            ("/api/speech/events", "text/event-stream", None),
            ("/api/events", "text/event-stream", "1"),
        ])

    def test_clean_peer_disconnect_reconnects_and_delivers_each_message_once(self):
        self.disconnect_first = True
        messages, connectivity = [], []
        stream = self.stream()
        stream.role_panel_message.connect(messages.append)
        stream.connection_changed.connect(connectivity.append)
        stream.start()
        self.until(lambda: len(messages) == 2, timeout=8.0)
        self.assert_stops(stream, 2)
        self.assertEqual(messages, [{"sequence": 1}, {"sequence": 2}])
        self.assertEqual(connectivity, [True, False, True])
        self.assertEqual(len(self.requests), 2)
