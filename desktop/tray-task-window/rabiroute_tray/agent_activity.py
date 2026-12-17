"""Projection of the authorized thread directory. Only an observed turn can finish."""
from __future__ import annotations

import json
from dataclasses import asdict, dataclass, field, replace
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
    completed_at: float | None = field(default=None, compare=False)

    cwd: str = ""
    agent_id: str = ""
    instance_id: str = ""
    device_id: str = ""
    owner: str = ""

    @property
    def key(self):
        return self.source, self.thread


def _unreported(old, source, page, reason):
    # A complete activity set can exclude a task even when the metadata page
    # is partial (archived or outside the index window). Retire its display
    # only. Completion requires an explicit idle state.
    if (old.state == "running" and source.get("state") == "ready"
            and source.get("activityComplete") is True and page.get("ready") is True
            and (not source.get("deviceId") or page.get("peerReady") is True)):
        return None
    return replace(old, reason=reason, checked=source.get("observedAt"))


@dataclass(frozen=True)
class Coverage:
    loading: bool
    affected: int
    offline: int
    unavailable: int
    incomplete: int

    def __bool__(self):
        # The persistent warning is about visible tasks. Other adapters and
        # offline peers remain discoverable in the device count tooltip.
        return self.loading or self.affected > 0


def snapshot(request, watched):
    """List only cached metadata. Never use /read, which can call the original device."""
    rows, sources = {}, {}
    pending = {row.key: row for row in watched}
    reasons = {"stale": "上次同步已过期", "offline": "设备离线", "unavailable": "来源暂时不可用"}
    offset, loading = 0, False
    while True:
        # The directory ranks running turns first. Most updates need just the first page.
        page = request(f"/api/agent/thread-directory?limit=200&offset={offset}")["data"]
        loading |= not (page["ready"] and page["peerReady"])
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
                                    reason="" if source.get("state") == "ready" else reasons.get(source.get("state"), "来源未同步"),
                                    cwd=item.get("cwd") or "", agent_id=source.get("agentId") or "",
                                    instance_id=source.get("instanceId") or "", device_id=source.get("deviceId") or "",
                                    owner="host" if source.get("host") else "instance")
            elif key in pending and source.get("state") == "ready":
                old = pending[key]
                if state in ("idle", "waiting"):
                    rows[key] = replace(old, state="done" if state == "idle" else state, reason="")
                else:
                    rows[key] = _unreported(old, source, page, "本次未收到会话状态")
            if key in rows:
                pending.pop(key, None)
        after = page["nextOffset"]
        more_running = not page["threads"] or page["threads"][-1].get("state") == "running"
        if after is None or not more_running:
            break
        if after <= offset:
            raise ValueError("Invalid thread directory offset")
        offset = after

    for key, old in pending.items():
        source = sources.get(old.source, {})
        state = source.get("state")
        reason = reasons.get(state, "等待来源同步")
        if state == "ready":
            if old.checked and old.checked == source.get("observedAt") and not source.get("activityComplete"):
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
                exact_source = next((s for s in result.get("sources", ()) if s.get("sourceId") == old.source), {})
                if (found and found.get("sourceState") == "ready" and not found.get("state")
                        or not found and result.get("nextOffset") is None):
                    rows[key] = _unreported(old, exact_source, result, "未收到会话状态")
                    continue
                reason = "未收到会话状态"
            except (OSError, URLError, ValueError, KeyError, TypeError):
                reason = "目录同步中"
        rows[key] = replace(old, reason=reason, checked=source.get("observedAt") if reason == "未收到会话状态" else None)
    return rows, Coverage(
        loading=loading,
        affected=sum(1 for row in rows.values() if row is not None and row.reason and row.state != "done"),
        offline=sum(s.get("state") == "offline" for s in sources.values()),
        unavailable=sum(s.get("state") in ("unavailable", "stale") for s in sources.values()),
        incomplete=sum(1 for s in sources.values() if s.get("state") == "ready"
                       and s.get("activityComplete") is False and s.get("threadCount")),
    )


class Activity:
    def __init__(self, file: Path):
        self.file = file
        self.rows = {}
        self.position = None
        self.width = 350
        self.row_limit = 8
        self.last_read = 0.
        self.coverage = None
        self.partial = True
        self.error = False
        self.save_error = False
        if file.exists():
            try:
                saved = json.loads(file.read_text(encoding="utf-8"))
                pos = saved.get("position")
                if isinstance(pos, list) and len(pos) == 2 and all(type(v) is int for v in pos):
                    self.position = pos
                for name in ("width", "row_limit"):
                    value = saved.get(name)
                    if type(value) is int and value > 0:
                        setattr(self, name, value)
                # Older records have no completion time. Give them one full interval
                # from upgrade and persist it once so restarting cannot extend it.
                migrated = False
                for fields in saved["rows"]:
                    try:
                        row = Session(**fields)
                        if row.state in ("running", "waiting", "done") and all(isinstance(v, str) for k, v in fields.items() if k not in ("checked", "completed_at")):
                            if row.state == "done" and not (type(row.completed_at) in (float, int) and 0 < row.completed_at < float("inf")):
                                row = replace(row, completed_at=time.time())
                                migrated = True
                            self.rows[row.key] = row
                            self.error |= row.state != "done"
                    except TypeError:
                        continue
                if migrated:
                    self.save()
            except (OSError, ValueError, AttributeError, KeyError, TypeError):
                self.save_error = True

    def pending(self):
        return tuple(r for r in self.rows.values() if r.state != "done")

    def display_state(self, row):
        # Keep the last observed turn intact for rechecks and completion detection.
        if row.state != "done" and (self.error or row.reason):
            return "history"
        return row.state

    def apply(self, result):
        before = self.rows.copy()
        self.error = isinstance(result, Exception)
        if self.error:
            self.partial = True
            return set()
        self.last_read = time.time()
        changes, coverage = result
        self.coverage = coverage if isinstance(coverage, Coverage) else None
        self.partial = bool(coverage)
        # Keep the directory's order within a new batch. Existing sessions
        # retain their slots across status changes and saved snapshots.
        arrivals = {}
        for key, row in changes.items():
            if row is None:
                self.rows.pop(key, None)
                continue
            prior = before.get(key)
            completed = None
            if row.state == "done":
                completed = prior.completed_at if prior and prior.state == "done" else self.last_read
            target = arrivals if prior is None else self.rows
            target[key] = replace(row, completed_at=completed) if row.completed_at != completed else row
        if arrivals:
            self.rows = arrivals | self.rows
        if self.rows != before or self.save_error:
            self.save()
        return {key for key, r in changes.items()
                if r is not None and r.state == "done" and key in before and before[key].state != "done"}

    def clear_done(self, seconds=None):
        """Manual erasure has no cutoff. Zero disables automatic removal."""
        if seconds == 0:
            return set()
        cutoff = time.time() - seconds if seconds is not None else None
        removed = {r.key for r in self.rows.values() if r.state == "done" and
                   (cutoff is None or r.completed_at is not None and r.completed_at <= cutoff)}
        if removed:
            for key in removed:
                del self.rows[key]
            self.save()
        return removed

    def save(self):
        try:
            self.file.parent.mkdir(parents=True, exist_ok=True)
            temp = self.file.with_suffix(".tmp")
            data = dict(position=self.position, width=self.width, row_limit=self.row_limit,
                        rows=[asdict(r) for r in self.rows.values()])
            temp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
            temp.replace(self.file)
            self.save_error = False
        except OSError:
            self.save_error = True
