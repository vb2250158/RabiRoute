"""Trusted tray widget factories. Manager owns preferences, the tray owns live resources."""
from __future__ import annotations

import logging
from collections.abc import Callable
from contextlib import ExitStack
from pathlib import Path
from typing import Any

from PySide6.QtCore import QTimer


WidgetFactory = Callable[[ExitStack, Path, Any, Any], None]


def start_agent_overlay(resources: ExitStack, directory: Path, manager, events) -> None:
    from .agent_overlay import AgentOverlay

    view = AgentOverlay(directory, manager)
    resources.callback(view.deleteLater)
    resources.callback(view.stop)
    for signal, slot in ((events.agent_directory_changed, view.invalidate),
                         (events.connection_changed, view.connection_changed)):
        signal.connect(slot)
        resources.callback(signal.disconnect, slot)
    view.connection_changed(events.connected)


def start_questions(resources, directory, manager, events):
    from .question_widget import start_agent_questions
    start_agent_questions(resources, directory, manager, events)


BUILTIN_WIDGETS: dict[str, WidgetFactory] = {"agent-overlay": start_agent_overlay, "agent-questions": start_questions}


class DesktopWidgets:
    def __init__(self, directory: Path, manager, events, factories=None):
        self.directory = directory
        self.manager = manager
        self.events = events
        self.factories = dict(BUILTIN_WIDGETS if factories is None else factories)
        self.running: dict[str, ExitStack] = {}
        self.failed: set[str] = set()
        self.timer = QTimer()
        self.timer.timeout.connect(self.refresh)
        self.closed = False

    def set_available(self, available: bool) -> None:
        if self.closed or available == self.timer.isActive():
            return
        if available:
            self.timer.start(1000)
            self.refresh()
        else:
            self.timer.stop()
            for key in self.factories:
                self._stop(key)

    def refresh(self) -> None:
        if not self.timer.isActive():
            return
        for key, factory in self.factories.items():
            try:
                if (self.directory / f"{key}.disabled").exists():
                    self._stop(key)
                elif key not in self.running and key not in self.failed:
                    with ExitStack() as resources:
                        factory(resources, self.directory, self.manager, self.events)
                        self.running[key] = resources.pop_all()
            except Exception:
                if key not in self.failed:
                    logging.exception("Desktop widget %s could not start", key)
                self.failed.add(key)

    def _stop(self, key: str) -> None:
        self.failed.discard(key)
        resources = self.running.pop(key, None)
        if resources is not None:
            try:
                resources.close()
            except Exception:
                logging.exception("Desktop widget %s cleanup failed", key)

    def stop(self) -> None:
        self.set_available(False)
        self.closed = True
