"""Projection of the authorized thread directory. Only an observed turn can finish."""
from __future__ import annotations

import json
from dataclasses import asdict, dataclass, replace
from pathlib import Path
import time
from urllib.error import URLError
from urllib.parse import urlencode


@dataclass(frozen=True)
class Session:
    source: str
    thread: str
    device: str
    provider: str
    label: str
    title: str
    state: str = "running"
    reason: str = ""
    checked: int | None = None

    @property
    def key(self):
        return self.source, self.thread


def snapshot(request, watched):
    """List only cached metadata. Never use /read, which can call the original device."""
    rows, sources = {}, {}
    pending = {row.key: row for row in watched}
    offset, partial = 0, False
    while True:
        # The directory ranks running turns first. Most updates need just the first page.
        page = request(f"/api/agent/thread-directory?limit=200&offset={offset}")["data"]
        partial |= not (page["ready"] and page["peerReady"])
        sources.update((s["sourceId"], s) for s in page["sources"])
        for item in page["threads"]:
            key = item.get("sourceId"), item.get("id")
            if not all(key):
                continue
            state = item.get("state")
            source = sources.get(key[0], {})
            if state == "running":
                rows[key] = Session(*key, item.get("computer") or "未知设备", item["provider"],
                                    source.get("label") or item["provider"], item.get("title") or key[1],
                                    reason="" if source.get("state") == "ready" else "来源未同步")
            elif key in pending and source.get("state") == "ready":
                old = pending[key]
                if state in ("idle", "waiting"):
                    rows[key] = replace(old, state="done" if state == "idle" else state, reason="")
                else:
                    rows[key] = replace(old, reason="本次未收到会话状态")
            if key in rows:
                pending.pop(key, None)
        after = page["nextOffset"]
        more_running = not page["threads"] or page["threads"][-1].get("state") == "running"
        if after is None or not more_running:
            break
        if after <= offset:
            raise ValueError("Invalid thread directory offset")
        offset = after

    reasons = {"stale": "上次同步已过期", "offline": "设备离线", "unavailable": "来源暂时不可用"}
    for key, old in pending.items():
        source = sources.get(old.source, {})
        state = source.get("state")
        reason = reasons.get(state, "等待来源同步")
        if state == "ready":
            if old.checked and old.checked == source.get("observedAt"):
                rows[key] = old
                continue
            # q searches the in-memory directory only. A miss cannot launch a remote read.
            query = urlencode(dict(q=old.thread, provider=old.provider))
            try:
                result = request("/api/agent/thread-directory?" + query)["data"]
                found = next((item for item in result["threads"]
                              if (item["sourceId"], item["id"]) == key), None)
                if found and found.get("sourceState") == "ready" and found.get("state") in ("idle", "waiting", "running"):
                    rows[key] = replace(old, state="done" if found["state"] == "idle" else found["state"], reason="")
                    continue
                reason = "未收到会话状态"
            except (OSError, URLError, ValueError, KeyError, TypeError):
                reason = "目录同步中"
        rows[key] = replace(old, reason=reason, checked=source.get("observedAt") if reason == "未收到会话状态" else None)
    partial |= any(r.reason for r in rows.values())
    partial |= any(s.get("state") in ("offline", "unavailable", "stale")
                   or s.get("activityComplete") is False and s.get("threadCount") for s in sources.values())
    return rows, partial


class Activity:
    def __init__(self, file: Path):
        self.file = file
        self.rows = {}
        self.position = None
        self.last_read = 0.
        self.partial = True
        self.error = False
        self.save_error = False
        if file.exists():
            try:
                saved = json.loads(file.read_text(encoding="utf-8"))
                pos = saved.get("position")
                if isinstance(pos, list) and len(pos) == 2 and all(type(v) is int for v in pos):
                    self.position = pos
                for fields in saved["rows"]:
                    try:
                        row = Session(**fields)
                        if row.state in ("running", "waiting", "done") and all(isinstance(v, str) for k, v in fields.items() if k != "checked"):
                            self.rows[row.key] = row
                            self.error |= row.state != "done"
                    except TypeError:
                        continue
            except (OSError, ValueError, AttributeError, KeyError, TypeError):
                self.save_error = True

    def pending(self):
        return tuple(r for r in self.rows.values() if r.state != "done")

    def apply(self, result):
        before = self.rows.copy()
        self.error = isinstance(result, Exception)
        if self.error:
            self.partial = True
            return set()
        self.last_read = time.time()
        changes, self.partial = result
        self.rows.update(changes)
        if self.rows != before or self.save_error:
            self.save()
        return {key for key, r in changes.items()
                if r.state == "done" and key in before and before[key].state != "done"}

    def clear_done(self):
        self.rows = {r.key: r for r in self.pending()}
        self.save()

    def save(self):
        try:
            self.file.parent.mkdir(parents=True, exist_ok=True)
            temp = self.file.with_suffix(".tmp")
            temp.write_text(json.dumps(dict(position=self.position, rows=[asdict(r) for r in self.rows.values()]),
                                       ensure_ascii=False), encoding="utf-8")
            temp.replace(self.file)
            self.save_error = False
        except OSError:
            self.save_error = True
