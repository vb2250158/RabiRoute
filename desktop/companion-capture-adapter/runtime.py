"""Private stdio protocol for one CompanionActivity capture lease."""
import argparse
import hmac
import json
import math
from pathlib import Path
import re
import secrets
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))

from capture import Capture, Tools, Window
from capture_primitives import PUBLICATION_FILE
from store import Store

ACTIVITY = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,95}\Z")
VERSION = 1
MAX_MESSAGE = 64 * 1024
ASR_STATES = {"pending", "processing", "transcribed", "empty", "deferred", "unavailable"}


class ProtocolError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def integer(value, minimum, maximum, field):
    if type(value) is not int or not minimum <= value <= maximum:
        raise ProtocolError("invalid_request", f"Invalid {field}")
    return value


def number(value, minimum, maximum, field):
    if type(value) not in (int, float) or not math.isfinite(value) or not minimum <= value <= maximum:
        raise ProtocolError("invalid_request", f"Invalid {field}")
    return value


def options(value):
    if not isinstance(value, dict) or (set(value) - {"fps", "width", "frames", "segmentSeconds",
                                                      "retentionSeconds", "foregroundOnly"}):
        raise ProtocolError("invalid_request", "Invalid capture policy")
    foreground_only = value.get("foregroundOnly", False)
    if type(foreground_only) is not bool:
        raise ProtocolError("invalid_request", "Invalid foregroundOnly")
    segment = number(value.get("segmentSeconds", 3), 1, 12, "segmentSeconds")
    return dict(segmentSeconds=segment, foregroundOnly=foreground_only,
                retentionSeconds=integer(value.get("retentionSeconds", 60), math.ceil(segment * 2), 300, "retentionSeconds"),
                fps=integer(value.get("fps", 24), 8, 60, "fps"),
                width=integer(value.get("width", 960), 320, 1920, "width"),
                frames=integer(value.get("frames", 6), 2, 16, "frames"))


class Runtime:
    def __init__(self, private_root, tools, window_factory=Window, capture_factory=Capture):
        self.private_root = private_root
        self.tools = tools
        self.window_factory = window_factory
        self.capture_factory = capture_factory
        self.capture = None

    def start(self, message):
        activity = message.get("activityId")
        if not isinstance(activity, str) or not ACTIVITY.fullmatch(activity):
            raise ProtocolError("invalid_request", "Invalid activityId")
        revision = integer(message.get("revision"), 0, 2**53-1, "revision")
        target = message.get("window")
        if not isinstance(target, dict) or set(target) != {"hwnd", "pid"}:
            raise ProtocolError("invalid_request", "Expected window hwnd and pid")
        hwnd = integer(target["hwnd"], 1, 2**53-1, "hwnd")
        pid = integer(target["pid"], 1, 2**32-1, "pid")
        policy = options(message.get("options", {}))
        signature = (activity, revision, hwnd, pid, policy)
        if self.capture:
            if signature != self.signature:
                raise ProtocolError("lease_active", "This worker is already bound to another capture")
            return self.binding()
        window = self.window_factory(hwnd, pid)
        if not window.valid():
            raise ProtocolError("window_invalid", "Window is absent, minimized, or does not belong to PID")
        if policy["foregroundOnly"] and not window.foreground():
            raise ProtocolError("window_not_foreground", "The requested HWND is not the foreground window")
        capture_id = secrets.token_hex(12)
        root = self.private_root / capture_id
        root.mkdir(exist_ok=False)
        self.store = Store(root / "segments.sqlite")
        self.capture = self.capture_factory(root, window, policy, self.tools, self.store)
        self.root = root
        self.signature = signature
        self.lease = dict(activityId=activity, revision=revision, token=secrets.token_urlsafe(32))
        self.capture.start()
        return self.binding()

    def binding(self):
        return dict(lease=self.lease, captureRoot=str(self.root), publicationFile=PUBLICATION_FILE,
                    window={"hwnd": self.signature[2], "pid": self.signature[3]},
                    capture=self.capture.status())

    def authorize(self, message):
        claimed = message.get("lease")
        token = claimed.get("token") if isinstance(claimed, dict) else None
        if (not self.capture or not isinstance(token, str)
                or claimed.get("activityId") != self.lease["activityId"]
                or type(claimed.get("revision")) is not int
                or claimed["revision"] != self.lease["revision"]
                or not hmac.compare_digest(token.encode("utf-8"), self.lease["token"].encode("utf-8"))):
            raise ProtocolError("stale_lease", "The capture lease does not match this activity and revision")

    def handle(self, message):
        if not isinstance(message, dict):
            raise ProtocolError("invalid_request", "Expected a JSON object")
        op = message.get("op")
        if op == "hello":
            return dict(version=VERSION, capabilities=["start", "status", "stop", "read", "ack", "review", "asrState"])
        if op == "start":
            return self.start(message)
        self.authorize(message)
        if op == "status":
            return dict(capture=self.capture.status())
        if op == "stop":
            self.capture.stop()
            return dict(accepted=True, capture=self.capture.status())
        if op == "ack":
            through = integer(message.get("through"), 0, 2**53-1, "through")
            try:
                cursor = self.store.acknowledge(through)
            except ValueError as error:
                raise ProtocolError("invalid_cursor", str(error)) from error
            return dict(cursor=cursor)
        if op == "read":
            limit = integer(message.get("limit", 1), 1, 32, "limit")
            return dict(self.store.read(limit), capture=self.capture.status())
        if op == "review":
            limit = integer(message.get("limit", 16), 1, 64, "limit")
            start = number(message.get("startS"), 0, 10**8, "startS")
            end = number(message.get("endS"), 0, 10**8, "endS")
            if start >= end:
                raise ProtocolError("invalid_request", "Expected startS < endS")
            return dict(self.store.read(limit, (start, end)), capture=self.capture.status())
        if op == "asrState":
            seq = integer(message.get("sequence"), 1, 2**53-1, "sequence")
            value = message.get("state")
            reason = message.get("reason")
            if (not isinstance(value, str) or value not in ASR_STATES
                    or (reason is not None and (not isinstance(reason, str) or len(reason) > 256))):
                raise ProtocolError("invalid_request", "Invalid ASR state")
            updated = self.store.update_stage(seq, "asr", dict(state=value, owner="manager", reason=reason))
            return dict(updated=updated, retained=updated)
        raise ProtocolError("unknown_operation", "Unknown capture operation")

    def close(self):
        if self.capture:
            self.capture.close()


def managed_path(value, file=False):
    path = Path(value)
    if not path.is_absolute() or not (path.is_file() if file else path.is_dir()):
        raise argparse.ArgumentTypeError("Expected an existing absolute managed path")
    return path.resolve()


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--private-root", required=True, type=managed_path)
    cli.add_argument("--ffmpeg", required=True, type=lambda value: managed_path(value, file=True))
    cli.add_argument("--loopback", required=True, type=lambda value: managed_path(value, file=True))
    config = cli.parse_args()
    owner = Runtime(config.private_root, Tools(config.ffmpeg, config.loopback))
    try:
        while raw := sys.stdin.buffer.readline(MAX_MESSAGE + 1):
            request_id = None
            try:
                if len(raw) > MAX_MESSAGE:
                    raise ProtocolError("invalid_request", "Capture request exceeds the size limit")
                message = json.loads(raw)
                if isinstance(message, dict):
                    request_id = message.get("id")
                data = owner.handle(message)
                response = dict(id=request_id, ok=True, data=data)
            except ProtocolError as error:
                response = dict(id=request_id, ok=False, error=dict(code=error.code, message=str(error)))
            except (ValueError, TypeError, OSError, RuntimeError) as error:
                response = dict(id=request_id, ok=False,
                                error=dict(code="capture_error", message=str(error)[:400]))
            print(json.dumps(response, ensure_ascii=True), flush=True)
            if len(raw) > MAX_MESSAGE:
                break
    finally:
        owner.close()


if __name__ == "__main__":
    main()
