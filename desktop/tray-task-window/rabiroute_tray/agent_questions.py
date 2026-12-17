"""Local questions. Providers own request identity and the original reply protocol."""
from __future__ import annotations

from dataclasses import dataclass
import hashlib
from http.client import HTTPConnection
import json
import os
import re
from pathlib import Path
import sqlite3
from threading import Lock
import time
from contextlib import suppress
from typing import Protocol
from urllib.parse import quote, urlencode
from uuid import uuid4, uuid5, NAMESPACE_URL


@dataclass(frozen=True)
class Question:
    title: str
    options: tuple[str, ...]
    multiple: bool = False
    custom: bool = True
    descriptions: tuple[str, ...] = ()


@dataclass(frozen=True)
class Request:
    provider: str
    thread: str
    label: str
    request_id: str
    questions: tuple[Question, ...]
    cwd: str = ""

    @property
    def key(self):
        return self.provider, self.thread, self.request_id


class Provider(Protocol):
    def pending(self) -> list[Request]: ...
    def reply(self, request: Request, answers: list[list[str]], delivery_id: str) -> str: ...


OPEN = "<send_user_message_question_reply>"
CLOSE = "</send_user_message_question_reply>"


def codex_prompt(request, answers):
    # Desktop resolves async prompts by call ID + original zero-based question index.
    items = [dict(questionItemId=request.request_id, question=request.questions[0].title, answer=answers[0][0])]
    body = json.dumps(items, ensure_ascii=False).replace("<", r"\u003c").replace(">", r"\u003e")
    return f"## My request:\n{OPEN}\n{body}\n{CLOSE}"


class Rollout:
    """Read only appended, complete records. Never interpret quoted tool output as a question."""
    def __init__(self):
        self.offset = 0
        self.offers = {}
        self.active = {}

    def apply(self, item, cutoff):
        p = item["payload"]
        if item["type"] == "event_msg" and p.get("type") == "turn_aborted":
            self.offers.clear()
            self.active.clear()
        if item["type"] != "response_item":
            return
        call = p.get("call_id")
        if p.get("type") == "function_call" and p.get("name") == "request_user_input_async" and call:
            if item["timestamp"] < cutoff:
                return
            fields = json.loads(p["arguments"])["questions"]
            self.offers[call] = {json.dumps(["request_user_input_async", call, i], separators=(",", ":")):
                                 Question(q["title"], tuple(q.get("options") or ()))
                                 for i, q in enumerate(fields) if isinstance(q.get("title"), str)
                                 and isinstance(q.get("options") or [], list)
                                 and all(isinstance(x, str) for x in q.get("options") or [])}
        elif p.get("type") == "function_call_output" and call in self.offers:
            questions = self.offers.pop(call)
            if json.loads(p["output"]).get("accepted") is True:
                self.active.update(questions)
        elif self.active and p.get("type") == "message" and p.get("role") == "user":
            text = "".join(x.get("text", "") for x in p["content"]).strip().split("\n## My request:\n")[-1]
            text = text.removeprefix("## My request:\n").strip()
            # The Desktop adapter may append its transport marker after the reply.
            text = re.sub(r"\n\n\[投递编号\]\ndeliveryId: [0-9a-fA-F-]{36}\Z", "", text)
            if text.startswith(OPEN) and text.endswith(CLOSE):
                result = json.loads(text[len(OPEN):-len(CLOSE)])
                for answer in result if isinstance(result, list) else [result]:
                    self.active.pop(answer["questionItemId"], None)

    def update(self, path, cutoff):
        with path.open("rb") as f:
            size = os.fstat(f.fileno()).st_size
            if size < self.offset:
                self.__init__()
            if size == self.offset:
                return
            if not self.offset and size > 4_194_304:
                f.seek(-4_194_304, 2)
                f.readline()
            else:
                f.seek(self.offset)
            while f.tell() < size:
                line = f.readline()
                if not line.endswith(b"\n"):
                    break
                self.offset = f.tell()
                if not self.offers and not self.active and b'request_user_input_async' not in line:
                    continue
                try:
                    self.apply(json.loads(line), cutoff)
                except (TypeError, AttributeError, ValueError, KeyError):
                    continue


class CodexQuestions:
    def __init__(self, manager, home=None):
        self.manager = manager
        self.home = Path(home or os.environ.get("CODEX_HOME") or Path.home() / ".codex").resolve()
        self.files = {}
        self._scan = Lock()
        self.since = int(time.time()) - 3600
        self.cutoff = time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(self.since))

    def pending(self):
        # Polling continues while a reply is in flight. Only serialize the local reader.
        with self._scan:
            return self._pending()

    def _pending(self):
        database = self.home / "state_5.sqlite"
        if not database.exists():
            return []
        db = sqlite3.connect(database.as_uri() + "?mode=ro", uri=True, timeout=.4)
        try:
            rows = db.execute("""SELECT id,rollout_path,coalesce(nullif(name,''),title),cwd
                FROM threads WHERE archived=0 AND originator='Codex Desktop' AND source='vscode'
                AND updated_at>=? ORDER BY updated_at DESC""", (max(self.since, int(time.time())-86400),)).fetchall()
        finally:
            db.close()
        live = {}
        result = []
        for thread, filename, title, cwd in rows:
            try:
                path = Path(filename).resolve()
                if not path.is_relative_to(self.home / "sessions") or not path.name.endswith(f"-{thread}.jsonl"):
                    continue
                reader = self.files.get(path) or Rollout()
                reader.update(path, self.cutoff)
                live[path] = reader
                label = " ".join((title or thread).split())[:90]
                result.extend(Request("codex", thread, label, key, (question,), cwd)
                              for key, question in reader.active.items())
            except (OSError, ValueError):
                continue
        self.files = live
        return result

    def reply(self, request, answers, delivery_id):
        target = dict(provider="codex", threadId=request.thread, cwd=request.cwd)
        receipt = self.manager.send_thread_message(target, codex_prompt(request, answers), (), delivery_id,
                                                   prepare_desktop=False)
        if receipt.queued is True:
            return "queued"
        if receipt.ok or receipt.uncertain or receipt.queued:
            return "waiting"
        return "failed"

    def status(self, request, delivery_id):
        receipt = self.manager.read_thread_delivery(dict(provider="codex", threadId=request.thread), delivery_id)
        if receipt is None:
            return "waiting"
        if receipt.ok:
            return "sent"
        if receipt.not_sent is True:
            return "retry"
        if receipt.queued:
            return "queued"
        return "waiting" if receipt.uncertain else "failed"


class ServerQuestions:
    """OpenCode-compatible native server. Explicit loopback port only, no redirects or proxy."""
    def __init__(self, provider, port, directory=""):
        self.provider, self.port, self.directory = provider, port, directory

    def _call(self, path, body=None):
        conn = HTTPConnection("127.0.0.1", self.port, timeout=2)
        try:
            if self.directory:
                path += "?" + urlencode({"directory": self.directory})
            conn.request("GET" if body is None else "POST", path,
                         None if body is None else json.dumps(body), {"Content-Type": "application/json"})
            response = conn.getresponse()
            if response.status != 200:
                raise OSError("Local question service unavailable")
            return json.loads(response.read(1024 * 1024))
        finally:
            conn.close()

    def pending(self):
        result = []
        for row in self._call("/question"):
            try:
                fields = tuple(Question(q["question"], tuple(x["label"] for x in q["options"]),
                                        q.get("multiple") is True, q.get("custom") is not False,
                                        tuple(x.get("description", "") for x in q["options"]))
                               for q in row["questions"])
                if (fields and all(isinstance(x, str) and x for x in (row["id"], row["sessionID"]))
                        and all(isinstance(f.title, str) and (f.custom or f.options)
                                and all(isinstance(v, str) for v in (*f.options, *f.descriptions)) for f in fields)):
                    result.append(Request(self.provider, row["sessionID"], row["sessionID"], row["id"], fields))
            except (TypeError, AttributeError, KeyError):
                continue
        return result

    def reply(self, request, answers, delivery_id):
        path = "/question/" + quote(request.request_id, safe="") + "/reply"
        return "sent" if self._call(path, {"answers": answers}) is True else "waiting"


def providers(manager):
    result = {"codex": CodexQuestions(manager)}
    for key, prefix in (("opencode", "OPENCODE"), ("kilo-code", "KILO")):
        port = os.getenv(f"RABIROUTE_{prefix}_QUESTION_PORT", "")
        if len(port) <= 5 and port.isdecimal() and 0 < int(port) <= 65535:
            result[key] = ServerQuestions(key, int(port), os.getenv(f"RABIROUTE_{prefix}_QUESTION_DIRECTORY", ""))
    return result


class Inbox:
    def __init__(self, directory, sources):
        self.directory = directory / "question-receipts"
        self.sources = sources
        if self.directory.exists():
            for path in self.directory.glob("?" * 64):
                with suppress(OSError):
                    if path.stat().st_mtime < time.time()-7*86400 and all(c in "0123456789abcdef" for c in path.name):
                        path.unlink()

    def receipt(self, request):
        digest = hashlib.sha256(json.dumps(request.key).encode()).hexdigest()
        return self.directory / digest

    def skip(self, request):
        # Local dismissal never resolves, rejects or sends anything to the Agent.
        self.directory.mkdir(parents=True, exist_ok=True)
        self.receipt(request).with_suffix(".skip").touch()

    def visible(self, source):
        return [item for item in source.pending() if not self.receipt(item).with_suffix(".skip").exists()]

    def check(self, request):
        path = self.receipt(request)
        token = path.read_text(encoding="ascii")
        # Empty reservations from older trays used a deterministic caller ID.
        delivery_id = token or str(uuid5(NAMESPACE_URL, path.name))
        state = self.sources[request.provider].status(request, delivery_id)
        if state in ("failed", "sent") and path.read_text(encoding="ascii") == token:
            if state == "failed":
                path.unlink()
            else:
                self.skip(request)
            return state
        return state if state in ("queued", "retry") else "waiting"

    def submit(self, request, answers, *, retry=False):
        source = self.sources[request.provider]
        if not request.questions or len(request.questions) != len(answers):
            return "failed"
        for field, values in zip(request.questions, answers):
            if not values or (not field.multiple and len(values) > 1):
                return "failed"
            if any(not x.strip() or (not field.custom and x not in field.options) for x in values):
                return "failed"
        current = next((r for r in source.pending() if r.key == request.key), None)
        if self.receipt(request).with_suffix(".skip").exists():
            return "expired"
        if not current or current.questions != request.questions or current.cwd != request.cwd:
            return "expired"
        path = self.receipt(request)
        path.parent.mkdir(parents=True, exist_ok=True)
        if retry:
            # Only a user click may resume an unstarted reservation. Manager checks
            # the original target and payload. Keep the token even on a conflict.
            token = path.read_text(encoding="ascii")
            state = self.check(request)
            if state != "retry":
                return state
            if path.read_text(encoding="ascii") != token:
                return "waiting"
            delivery_id = token or str(uuid5(NAMESPACE_URL, path.name))
            state = source.reply(request, answers, delivery_id)
            return "retry" if state == "failed" else state
        try:
            delivery_id = str(uuid4())
            with path.open("x", encoding="ascii") as marker:
                marker.write(delivery_id)
        except FileExistsError:
            return "waiting"
        try:
            state = source.reply(request, answers, delivery_id)
        except Exception:
            return "waiting"
        if state == "failed":
            path.unlink(missing_ok=True)
        return state
