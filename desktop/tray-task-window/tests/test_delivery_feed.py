import os
import threading
import time
import unittest
from contextlib import ExitStack
from datetime import datetime, timezone
from urllib.parse import parse_qs, urlsplit
from unittest.mock import patch

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
from PySide6.QtCore import QObject, Signal
from PySide6.QtTest import QTest
from PySide6.QtWidgets import QApplication

from rabiroute_tray.delivery_feed import _Reader, start_delivery_feed
from rabiroute_tray.qt_async import wait_for_qt_tasks


class Events(QObject):
    persona_chat_history_changed = Signal(object)
    connection_changed = Signal(bool)


def message(key="delivery", **kwargs):
    now = datetime.now(timezone.utc).isoformat()
    return {**dict(kind="agent_delivery", deliveryId=key, deliveryStatus="delivered", receivedAt=now,
                   sessionId="a", targetSessionId="b", text="A short message",
                   sourceTaskOwner=dict(kind="local", provider="codex", agentId="local:codex"),
                   targetTaskOwner=dict(kind="instance", provider="codex-desktop", nodeId="remote"),
                   sessionTitle="Sender", targetSessionTitle="Recipient"), **kwargs}


class Manager:
    def __init__(self):
        self.calls = []
        self.entries = []
        self.receipt = dict(state="awaiting_confirmation", deliveryId="delivery", target=dict(sessionId="b"))
        self.sources = [
            dict(sourceId="host", provider="codex", agentId="local:codex", host=True,
                 instanceId="main", computer="Local"),
            dict(sourceId="node", provider="codex", agentId="remote:codex", host=False,
                 instanceId="remote", computer="Other"),
        ]
        self.threads = [dict(sourceId="host", id="b", title="Wrong owner"),
                        dict(sourceId="node", id="b", title="Current recipient")]

    def _identity_error(self, meta):
        return ""

    def _get_json(self, path):
        self.calls.append(path)
        if path == "/meta":
            return {"health": {"live": True, "state": "degraded"}, "computerName": "Local"}
        url = urlsplit(path)
        if url.path.startswith("/api/roles/"):
            self.last_history = parse_qs(url.query)
            return {"data": {"entries": self.entries}}
        if url.path == "/api/agent/thread-directory":
            return {"data": {"sources": self.sources, "threads": self.threads}}
        if url.path.startswith("/api/agent/deliveries/"):
            return {"data": self.receipt}
        raise AssertionError(path)


class ReaderTests(unittest.TestCase):
    def setUp(self):
        self.manager = Manager()
        self.reader = _Reader(self.manager)

    def test_first_notification_uses_manager_millisecond_precision(self):
        with patch("rabiroute_tray.delivery_feed.time.time", return_value=1700000000.123876):
            reader = _Reader(self.manager)
            self.manager.entries = [
                message("first", receivedAt="2023-11-14T22:13:20.123Z"),
                message("before", receivedAt="2023-11-14T22:13:20.122Z"),
            ]
            self.assertEqual([item.key for item in reader.read(["sample"])[0]], ["first"])

    def test_startup_same_receipt_in_two_roles_and_reconnect(self):
        self.manager.entries = [
            message("second", historyEndCursor=999), message("first", historyEndCursor=500),
            message("old", receivedAt="2000-01-01T00:00:00Z"),
            message("manual", kind="user_delivery"), message("reply", kind="final_reply"),
            message("missing-status", deliveryStatus=None), message("bad", receivedAt="bad"), None,
        ]
        # The API returns newest first.
        self.manager.entries[0]["receivedAt"] = datetime.now(timezone.utc).isoformat()
        items, failed, due = self.reader.read({"role/1", "role2"})
        self.assertFalse(failed)
        self.assertIsNone(due)
        self.assertEqual([item.key for item in items], ["first", "second"])
        self.assertEqual((items[0].source.device, items[0].source.title), ("Local", "Sender"))
        self.assertEqual((items[0].target.device, items[0].target.title), ("Other", "Current recipient"))
        self.assertEqual(items[0].target.key, ("node", "b"))
        self.assertEqual(items[0].text, "A short message")
        self.assertTrue(any("/role%2F1/" in path for path in self.manager.calls))
        self.assertEqual(self.manager.last_history["metadata"], ["recorded"])
        self.assertEqual(self.manager.last_history["category"], ["agent"])
        self.assertEqual(self.reader.read({"role2"})[0], [])
        self.assertEqual(self.manager.last_history["cursor"], ["999"])
        self.assertEqual(self.manager.last_history["direction"], ["newer"])
        self.assertEqual(sum("thread-directory" in path for path in self.manager.calls), 1)

    def test_unconfirmed_only_original_read_can_release_receipt(self):
        self.manager.entries = [message(deliveryStatus="unconfirmed")]
        with patch("rabiroute_tray.delivery_feed.time.time", return_value=time.time()+1) as clock:
            items, _, due = self.reader.read(["role"])
            self.assertEqual(items, [])
            clock.return_value = due
            self.manager.receipt["state"] = "received"
            self.manager.receipt["target"]["sessionId"] = "unrelated"
            items, _, due = self.reader.read([])
            self.assertEqual(items, [])
            clock.return_value = due
            self.manager.receipt["target"]["sessionId"] = "b"
            self.assertEqual([item.key for item in self.reader.read([])[0]], ["delivery"])
            self.assertEqual(self.reader.read(["role"])[0], [])
        self.assertEqual(self.manager.calls.count("/api/agent/deliveries/delivery"), 3)

    def test_exact_thread_when_source_omitted_never_guess_on_collision(self):
        self.manager.threads.append(dict(sourceId="node", id="a", title="Remote sender"))
        self.manager.entries = [message(sourceTaskOwner=None, sessionTitle="未知", targetTaskOwner=None)]
        item = self.reader.read(["role"])[0][0]
        self.assertEqual(item.source.key, ("node", "a"))
        self.assertEqual((item.source.title, item.source.device), ("Remote sender", "Other"))
        self.assertFalse(item.target.source)
        self.assertEqual(item.target.device, "未知设备")
        self.assertEqual(item.target.title, "Recipient")
        self.assertIn("/api/agent/thread-directory?q=a", self.manager.calls)

    def test_remote_host_is_not_local_and_stale_fallback_is_display_only(self):
        self.manager.sources[1].update(host=True, deviceId="remote-device", agentId="local:codex")
        self.manager.entries = [message(), message("offline", targetTaskOwner=dict(
            kind="instance", provider="codex", nodeId="old", nodeName="Recorded computer"))]
        by_id = {item.key: item for item in self.reader.read(["role"])[0]}
        first, second = by_id["delivery"], by_id["offline"]
        self.assertEqual(first.target.device_id, "remote-device")
        self.assertEqual(first.source.source, "host")
        self.assertEqual(second.target.device, "Recorded computer")
        self.assertFalse(second.target.source)

    def test_connection_without_source_task_is_not_an_agent(self):
        self.manager.entries = [
            message("unknown", sessionId="connection", sourceTaskOwner=None, sessionTitle="未知",
                    deliveryAliases=["connection"]),
            message("known", sessionId="a", sourceTaskOwner=None, sessionTitle="未知", deliveryAliases=["a"]),
        ]
        self.manager.threads.append(dict(sourceId="host", id="a", title="From directory"))
        items = self.reader.read(["role"])[0]
        self.assertEqual([(item.key, item.source.title) for item in items], [("known", "From directory")])

    def test_unrelated_update_has_no_directory_read_and_wrong_identity_no_history(self):
        self.manager.entries = [message(kind="final_reply")]
        self.assertEqual(self.reader.read(["role"])[0], [])
        self.assertEqual(len(self.manager.calls), 2)
        self.manager._identity_error = lambda meta: "wrong manager"
        with self.assertRaises(ValueError):
            self.reader.read(["role"])
        self.assertEqual(len(self.manager.calls), 3)


class FeedTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = QApplication.instance() or QApplication([])

    def wait(self, condition):
        deadline = time.monotonic() + 3
        while not condition() and time.monotonic() < deadline:
            QTest.qWait(10)
        self.assertTrue(condition())

    def test_async_coalescing_and_release_while_reading(self):
        events, manager, results = Events(), Manager(), []
        ui = threading.get_ident()
        running, release = threading.Event(), threading.Event()
        get = manager._get_json

        def blocked(path):
            if path == "/meta" and results:
                running.set()
                release.wait(timeout=3)
            return get(path)

        manager._get_json = blocked
        with ExitStack() as resources:
            start_delivery_feed(resources, manager, events, lambda item: results.append((threading.get_ident(), item)))
            events.connection_changed.emit(True)
            QTest.qWait(90)
            self.assertFalse(manager.calls)
            manager.entries = [message()]
            for _ in range(4):
                events.persona_chat_history_changed.emit({"roleId": "role"})
            self.wait(lambda: len(results) == 1)
            self.assertEqual(results[0][0], ui)
            self.assertEqual(manager.calls.count("/meta"), 1)
            manager.entries = [message("late")]
            events.connection_changed.emit(False)
            events.connection_changed.emit(True)
            self.wait(running.is_set)
        release.set()
        self.assertTrue(wait_for_qt_tasks())
        events.persona_chat_history_changed.emit({"roleId": "role"})
        QTest.qWait(125)
        self.assertEqual(len(results), 1)
        self.assertEqual(manager.calls.count("/meta"), 2)
