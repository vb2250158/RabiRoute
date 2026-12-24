"""Project fresh Agent-to-Agent receipts from the Manager's existing history stream."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
import logging
import time
from urllib.parse import quote, urlencode

from PySide6.QtCore import QObject, QTimer, Slot

from .agent_activity import Session
from .qt_async import start_qt_task


@dataclass(frozen=True)
class DeliveryItem:
    key: str
    source: Session
    target: Session
    text: str


def _text(value):
    return value.strip() if isinstance(value, str) else ""


def _segment(value):
    if not value or value in (".", ".."):
        raise ValueError("Invalid history identifier")
    return quote(value, safe="")


def _provider(value):
    return "codex" if value == "codex-desktop" else value


def _matches(source, owner):
    if not owner:
        return True
    if _provider(owner.get("provider")) != source.get("provider"):
        return False
    if owner.get("kind") == "local":
        return (source.get("host") and not source.get("deviceId")
                and (not owner.get("agentId") or owner["agentId"] == source.get("agentId")))
    node = owner.get("nodeId")
    return (owner.get("kind") == "instance" and node
            and node in (source.get("instanceId"), source.get("deviceId")))


class _Directory:
    """One cached overview per burst. Resolve missing titles or owners by exact thread ID."""

    def __init__(self, request, computer):
        self.request = request
        self.computer = computer
        self.sources = {}
        self.threads = {}
        self.queried = set()
        self._read({"limit": 50})

    def _read(self, query):
        try:
            page = self.request("/api/agent/thread-directory?" + urlencode(query))["data"]
            for source in page["sources"]:
                self.sources[source["sourceId"]] = source
            for row in page["threads"]:
                self.threads[row["sourceId"], row["id"]] = row
        except (OSError, ValueError, TypeError, KeyError):
            # Recorded owner/title information can still be shown without a jump target.
            logging.warning("Agent delivery directory snapshot unavailable")

    def session(self, thread, owner, title):
        owner = owner if isinstance(owner, dict) else {}
        title = _text(title)
        if title in ("未知", thread):
            title = ""
        if (not owner or not title) and thread not in self.queried:
            self.queried.add(thread)
            self._read({"q": thread})
        candidates = [s for s in self.sources.values() if _matches(s, owner)]
        exact = [s for s in candidates if (s["sourceId"], thread) in self.threads]
        if exact or not owner:
            candidates = exact
        if len(candidates) > 1 and owner.get("agentId"):
            candidates = [s for s in candidates if s.get("agentId") == owner["agentId"]]
        source = candidates[0] if len(candidates) == 1 else {}
        source_id = source.get("sourceId", "")
        row = self.threads.get((source_id, thread), {})
        provider = source.get("provider") or _provider(_text(owner.get("provider")))
        device = (source.get("computer") or _text(owner.get("nodeName"))
                  or (self.computer if owner.get("kind") == "local" else "") or "未知设备")
        current = _text(row.get("title"))
        return Session(source_id, thread, device, provider, source.get("label") or provider,
                       (current if current not in ("未知", thread) else "") or title or "未命名任务",
                       agent_id=source.get("agentId") or "", device_id=source.get("deviceId") or "",
                       instance_id=source.get("instanceId") or "", cwd=row.get("cwd") or "",
                       owner="host" if source.get("host") else "instance")


class _Reader:
    """Single worker owner. No startup history scan or persistent copy of message bodies."""

    def __init__(self, manager):
        self.manager = manager
        # Manager history timestamps have millisecond precision. Keep the first
        # timestamp in the subscription's millisecond even on coarse Windows clocks.
        self.started = int(time.time() * 1000) / 1000
        self.seen = {}
        self.pending = {}
        self.cursors = {}

    def _history(self, role, since):
        path = "/api/roles/" + _segment(role) + "/chat-history"
        params = {"category": "agent", "summary": "true", "metadata": "recorded", "limit": 32}
        if role in self.cursors:
            params.update(direction="newer", cursor=self.cursors[role])
        while True:
            page = self.manager._get_json(path + "?" + urlencode(params))["data"]
            yield from self._entries(page["entries"], since)
            after = page.get("newerCursor")
            if not after or after <= self.cursors.get(role, 0):
                latest = max((row.get("historyEndCursor", 0) for row in page["entries"]
                              if isinstance(row, dict)), default=0)
                if latest:
                    self.cursors[role] = latest
                return
            params.update(direction="newer", cursor=after)
            self.cursors[role] = after

    def _entries(self, entries, since):
        for row in reversed(entries):
            if not isinstance(row, dict) or row.get("kind") != "agent_delivery":
                continue
            key = _text(row.get("deliveryId"))
            if (not key or key in self.seen or not _text(row.get("sessionId"))
                    or not _text(row.get("targetSessionId")) or not _text(row.get("text"))):
                continue
            try:
                stamp = datetime.fromisoformat(_text(row.get("receivedAt")).replace("Z", "+00:00"))
            except ValueError:
                continue
            if stamp.tzinfo and since <= stamp.timestamp() <= time.time():
                yield key, row

    def _receipt(self, key, row):
        # Unconfirmed history is append-only. Read its original evidence, never resend.
        record = self.manager._get_json("/api/agent/deliveries/" + _segment(key))["data"]
        if record["deliveryId"] == key and record["target"]["sessionId"] == row["targetSessionId"]:
            return record["state"]
        return None

    def read(self, roles):
        meta = self.manager._get_json("/meta")
        health = meta.get("health", {})
        if (self.manager._identity_error(meta) or not health.get("live")
                or health.get("state") not in ("healthy", "degraded")):
            raise ValueError("Agent delivery Manager unavailable")
        now = time.time()
        # Both timestamps originate on this computer. A late reconnect must not play a backlog.
        since = max(self.started, now - 90)
        self.seen = {key: stamp for key, stamp in self.seen.items() if stamp >= since}
        failed = set()
        for role in roles:
            try:
                for key, row in self._history(role, since):
                    if row.get("deliveryStatus") == "delivered":
                        self.pending[key] = (row, now, 0)
                    elif row.get("deliveryStatus") == "unconfirmed":
                        self.pending.setdefault(key, (row, now, 0))
            except (OSError, ValueError, KeyError, TypeError):
                failed.add(role)
        directory = None
        items = []
        delays = (2, 8, 20, 40)
        for key, (row, due, attempt) in sorted(self.pending.items(), key=lambda item: item[1][0]["receivedAt"]):
            if due > now:
                continue
            del self.pending[key]
            if row["deliveryStatus"] == "unconfirmed":
                try:
                    state = self._receipt(key, row)
                except (OSError, ValueError, KeyError, TypeError):
                    state = None
                if state != "received":
                    if state not in ("cancelled", "failed", "blocked") and attempt < len(delays):
                        self.pending[key] = (row, now + delays[attempt], attempt + 1)
                    else:
                        self.seen[key] = now
                    continue
            if directory is None:
                directory = _Directory(self.manager._get_json, _text(meta.get("computerName")))
            source = directory.session(row["sessionId"], row.get("sourceTaskOwner"), row.get("sessionTitle"))
            self.seen[key] = now
            # A connection ID can substitute for the sender when there is no actual task.
            if (not source.source and not row.get("sourceTaskOwner")
                    and row["sessionId"] in (row.get("deliveryAliases") or ())
                    and _text(row.get("sessionTitle")) in ("", "未知")):
                continue
            target = directory.session(row["targetSessionId"], row.get("targetTaskOwner"), row.get("targetSessionTitle"))
            items.append(DeliveryItem(key, source, target, row["text"]))
        next_due = min((due for _, due, _ in self.pending.values()), default=None)
        return items, failed, next_due


class _Feed(QObject):
    def __init__(self, manager, events, enqueue):
        super().__init__()
        self.reader = _Reader(manager)
        self.events = events
        self.enqueue = enqueue
        self.roles = set()
        self.observed = set()
        self.flight = None
        self.retries = 0
        self.wake = QTimer(self)
        self.wake.setSingleShot(True)
        self.wake.timeout.connect(self.tick)
        events.persona_chat_history_changed.connect(self.changed)
        events.connection_changed.connect(self.connection_changed)

    def stop(self):
        self.enqueue = None
        self.wake.stop()
        self.events.persona_chat_history_changed.disconnect(self.changed)
        self.events.connection_changed.disconnect(self.connection_changed)
        self.deleteLater()

    @Slot(bool)
    def connection_changed(self, connected):
        # Ready events have no durable cursor. Only refresh roles observed in this subscription.
        if connected and self.enqueue:
            for role in self.observed:
                self.changed({"roleId": role})

    @Slot(object)
    def changed(self, data):
        role = _text(data.get("roleId")) if isinstance(data, dict) else ""
        if role and self.enqueue:
            self.observed.add(role)
            self.roles.add(role)
            if not self.flight and (not self.wake.isActive() or self.wake.remainingTime() > 75):
                self.wake.start(75)

    @Slot()
    def tick(self):
        if not self.enqueue or self.flight:
            return
        roles, self.roles = self.roles, set()
        self.flight = start_qt_task(lambda: self.reader.read(roles),
                                    lambda task, result: self.done(task, result, roles))

    def done(self, task, result, roles):
        if task is not self.flight or not self.enqueue:
            return
        self.flight = None
        immediate = bool(self.roles)
        items, failed, due = ([], roles, None) if isinstance(result, Exception) else result
        if (failed or isinstance(result, Exception)) and self.retries < 2:
            self.roles.update(failed)
            self.retries += 1
            self.wake.start(1000 * self.retries)
        else:
            self.retries = 0
            if due is not None:
                self.wake.start(max(100, round((due - time.time()) * 1000)))
        if immediate:
            self.wake.start(75)
        for item in items:
            if self.enqueue:
                self.enqueue(item)


def start_delivery_feed(resources, manager, events, enqueue):
    feed = _Feed(manager, events, enqueue)
    resources.callback(feed.stop)
