"""Read the Manager's data-only widget projection. Never import code from a pack."""
from __future__ import annotations

import json
import logging
import re

from .qt_async import start_qt_task

BUILTINS = ("agent-overlay", "agent-questions", "agent-completion", "agent-delivery")
TEMPLATES = ("clock", "note", "countdown", "photo")


def bounded(value, low, high):
    return type(value) is int and low <= value <= high


def valid_widget(item):
    if not isinstance(item, dict) or not isinstance(item.get("id"), str):
        return False
    key = item["id"]
    if (not bounded(item.get("anchor"), -1, 8) or not bounded(item.get("placement"), 0, 2**53 - 1)
            or type(item.get("enabled")) is not bool):
        return False
    pack = item.get("pack")
    if not isinstance(pack, dict) or pack.get("type") != "rabiroute-widget-v1":
        return False
    name, kind = pack.get("name"), pack.get("kind")
    style, content = pack.get("style"), pack.get("content")
    if (not isinstance(name, str) or len(name) > 40 or not isinstance(style, dict)
            or not isinstance(content, dict) or not bounded(style.get("opacity"), 50, 100)
            or not bounded(style.get("radius"), 0, 32) or style.get("theme") not in ("follow", "accent", "custom")
            or any(not re.fullmatch(r"#[0-9a-fA-F]{6}", str(style.get(k))) for k in ("background", "accent"))):
        return False
    if key in BUILTINS:
        return kind == key and (kind not in ("agent-completion", "agent-delivery")
                                or bounded(content.get("hold"), 1, 60))
    if (not re.fullmatch(r"widget-[a-f0-9-]{36}", key) or kind not in TEMPLATES
            or not bounded(content.get("width"), 168, 460) or not bounded(content.get("size"), 12, 48)
            or content.get("align") not in ("left", "center", "right")):
        return False
    if kind == "clock":
        return type(content.get("clock12")) is bool and type(content.get("seconds")) is bool
    if kind == "note":
        return isinstance(content.get("text"), str) and len(content["text"]) <= 600
    if kind == "photo":
        return isinstance(content.get("photo"), str) and len(content["photo"]) <= 400000
    if kind == "countdown":
        from datetime import date
        try:
            date.fromisoformat(content.get("date"))
        except (ValueError, TypeError):
            return False
    return True


def read_widgets(path):
    with path.open("rb") as file:
        raw = file.read(8388609)
    if len(raw) > 8388608:
        raise ValueError("Oversize widget library")
    doc = json.loads(raw)
    if (doc.get("schemaVersion") != 1 or not isinstance(doc.get("widgets"), list)
            or len(doc["widgets"]) > 256):
        raise ValueError("Invalid widget library")
    return {item["id"]: item for item in doc["widgets"] if valid_widget(item)}


class WidgetLibrary:
    """Only stat once per tick. Decode changed files off the GUI thread."""
    def __init__(self, directory):
        self.path = directory / "widget-library.json"
        self.stamp = None
        self.flight = None
        self.items = {}

    def refresh(self):
        if self.flight:
            return
        try:
            stat = self.path.stat()
        except FileNotFoundError:
            self.stamp, self.items = None, {}
            return
        except OSError:
            return
        stamp = stat.st_mtime_ns, stat.st_size, stat.st_ino
        if stamp != self.stamp:
            self.flight = start_qt_task(lambda: read_widgets(self.path),
                                        lambda task, data: self.received(task, stamp, data))

    def received(self, task, stamp, data):
        if task is not self.flight:
            return
        self.flight, self.stamp = None, stamp
        if isinstance(data, Exception):
            logging.warning("Widget settings unavailable, keeping previous designs")
        else:
            self.items = data
