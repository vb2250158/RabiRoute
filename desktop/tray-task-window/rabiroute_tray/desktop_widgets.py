"""Trusted tray widget factories. Manager owns preferences, the tray owns live resources."""
from __future__ import annotations

import logging
from collections.abc import Callable
from contextlib import ExitStack
from functools import partial
from pathlib import Path
from typing import Any

from PySide6.QtCore import QTimer

from .qt_async import start_qt_task
from .widget_library import WidgetLibrary, BUILTINS


WidgetFactory = Callable[[ExitStack, Path, Any, Any], Any]


class SessionFeed:
    """One directory read for all subscribed widgets, even when only notifications run."""
    def __init__(self, manager, events):
        self.manager = manager
        self.events = events
        self.listeners = {}
        self.flight = None
        self.dirty = False
        self.wake = QTimer()
        self.wake.setSingleShot(True)
        self.wake.timeout.connect(self.tick)
        self.retry = QTimer()
        self.retry.timeout.connect(self.tick)

    def subscribe(self, resources, pending, received):
        self.listeners[received] = pending
        resources.callback(self.unsubscribe, received)
        if len(self.listeners) == 1:
            self.events.agent_directory_changed.connect(self.invalidate)
            self.events.connection_changed.connect(self.invalidate)
            self.retry.start(1000)
        self.invalidate()

    def unsubscribe(self, received):
        self.listeners.pop(received)
        if not self.listeners:
            self.events.agent_directory_changed.disconnect(self.invalidate)
            self.events.connection_changed.disconnect(self.invalidate)
            self.wake.stop()
            self.retry.stop()
            self.flight = None

    def invalidate(self, *_):
        self.dirty = True
        if not self.wake.isActive():
            self.wake.start(50)

    def tick(self):
        if self.flight is not None or not self.dirty or not self.listeners:
            return
        self.dirty = False
        rows = {row.key: row for pending in self.listeners.values() for row in pending()}
        watched = tuple(rows.values())
        self.flight = start_qt_task(lambda: self.manager.running_sessions(watched), self.received)

    def received(self, task, result):
        if task is not self.flight:
            return
        self.flight = None
        if self.dirty:
            self.invalidate()
        elif not self.events.connected or isinstance(result, Exception):
            self.dirty = True
        for listener in tuple(self.listeners):
            try:
                listener(result)
            except Exception:
                logging.exception("Desktop session update failed")


def start_agent_overlay(resources, directory, manager, events, *, feed, activate):
    from .agent_overlay import AgentOverlay

    view = AgentOverlay(directory, activate)
    resources.callback(view.deleteLater)
    resources.callback(view.stop)
    feed.subscribe(resources, view.activity.pending, view.received)
    return view


class NotificationLane:
    """Let the first busy notification finish before the other queue starts."""
    def __init__(self):
        self.views = []
        self.current = None

    def attach(self, resources, view):
        self.views.append(view)
        view.paused = self.current is not None
        changed = partial(self._busy, view)
        view.busy_changed.connect(changed)
        resources.callback(self._remove, view, changed)

    def _busy(self, view, busy):
        if busy and self.current is None:
            self.current = view
        elif not busy and self.current is view:
            self.current = next((other for other in self.views if other.busy), None)
        for other in self.views:
            paused = self.current is not None and self.current is not other
            if other.paused != paused:
                other.paused = paused

    def _remove(self, view, changed):
        view.busy_changed.disconnect(changed)
        self.views.remove(view)
        self._busy(view, False)


def start_completion(resources, directory, manager, events, *, feed, activate, lane):
    from .completion_widget import CompletionWidget

    view = CompletionWidget(directory, activate)
    resources.callback(view.deleteLater)
    resources.callback(view.stop)
    lane.attach(resources, view)
    feed.subscribe(resources, view.pending, view.received)
    return view


def start_delivery(resources, directory, manager, events, *, activate, lane):
    from .delivery_feed import start_delivery_feed
    from .delivery_widget import DeliveryWidget

    view = DeliveryWidget(directory, activate)
    resources.callback(view.deleteLater)
    resources.callback(view.stop)
    lane.attach(resources, view)
    start_delivery_feed(resources, manager, events, view.enqueue)
    return view


def start_questions(resources, directory, manager, events):
    from .question_widget import start_agent_questions
    return start_agent_questions(resources, directory, manager, events)


def start_personal(resources, directory, manager, events, *, key):
    from .personal_widget import PersonalWidget
    view = PersonalWidget(directory, key)
    resources.callback(view.deleteLater)
    resources.callback(view.stop)
    return view


def builtin_widgets(manager, events, activate) -> dict[str, WidgetFactory]:
    feed = SessionFeed(manager, events)
    lane = NotificationLane()
    return {
        "agent-overlay": partial(start_agent_overlay, feed=feed, activate=activate),
        "agent-questions": start_questions,
        "agent-completion": partial(start_completion, feed=feed, activate=activate, lane=lane),
        "agent-delivery": partial(start_delivery, activate=activate, lane=lane),
    }


# Session widgets are explicitly launched and disposed by their session owner.
# Do not start them when restoring the user's always-on tray preferences.
def create_session_widget(key, factory, directory, config):
    if key != "remote-control":
        raise KeyError(key)
    from .widget_style import DesktopSurface
    if not issubclass(factory, DesktopSurface):
        raise TypeError("Expected a desktop surface")
    view = factory(config)
    view.configure_position(directory, key)
    return view


class DesktopWidgets:
    def __init__(self, directory: Path, manager, events, factories=None, *, activate=None):
        self.directory = directory
        self.manager = manager
        self.events = events
        self.factories = builtin_widgets(manager, events, activate) if factories is None else dict(factories)
        self.library = WidgetLibrary(directory) if factories is None else None
        self.views = {}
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
        records = {}
        if self.library:
            self.library.refresh()
            if self.library.flight and not self.running:
                return
            records = self.library.items
            custom = {k for k, v in records.items() if k not in BUILTINS and v["enabled"]}
            for key in self.factories.keys() - set(BUILTINS) - custom:
                self._stop(key)
                del self.factories[key]
            for key in custom - self.factories.keys():
                self.factories[key] = partial(start_personal, key=key)
        for key, factory in self.factories.items():
            try:
                if (self.directory / f"{key}.disabled").exists():
                    self._stop(key)
                elif key not in self.running and key not in self.failed:
                    with ExitStack() as resources:
                        view = factory(resources, self.directory, self.manager, self.events)
                        if self.library and view is not None:
                            view.apply_record(records.get(key))
                            self.views[key] = view
                        self.running[key] = resources.pop_all()
                elif key in self.views:
                    self.views[key].apply_record(records.get(key))
            except Exception:
                if key not in self.failed:
                    logging.exception("Desktop widget %s could not start", key)
                self.failed.add(key)

    def _stop(self, key: str) -> None:
        self.failed.discard(key)
        self.views.pop(key, None)
        resources = self.running.pop(key, None)
        if resources is not None:
            try:
                resources.close()
            except Exception:
                logging.exception("Desktop widget %s cleanup failed", key)

    def stop(self) -> None:
        self.set_available(False)
        self.closed = True
