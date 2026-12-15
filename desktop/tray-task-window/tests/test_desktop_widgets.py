import os
import tempfile
import unittest
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import Mock, patch

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
from PySide6.QtCore import QObject, Signal
from PySide6.QtWidgets import QApplication

from rabiroute_tray.desktop_widgets import DesktopWidgets, SessionFeed


class Events(QObject):
    agent_directory_changed = Signal()
    connection_changed = Signal(bool)
    connected = True


class WidgetTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = QApplication.instance() or QApplication([])

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.directory = Path(temp.name)
        self.events = Events()

    def test_preferences_unload_and_reenable(self):
        disabled = self.directory / "agent-overlay.disabled"
        disabled.touch()
        (self.directory / "agent-completion.disabled").touch()
        (self.directory / "agent-questions.disabled").touch()
        widgets = DesktopWidgets(self.directory, Mock(), self.events)
        self.addCleanup(widgets.stop)
        with patch("rabiroute_tray.agent_overlay.AgentOverlay") as factory:
            widgets.set_available(True)
            factory.assert_not_called()
            disabled.unlink()
            widgets.refresh()
            widgets.refresh()
            factory.assert_called_once()
            first = factory.return_value
            self.assertIn("agent-overlay", widgets.running)
            disabled.touch()
            widgets.refresh()
            self.events.agent_directory_changed.emit()
            self.assertNotIn("agent-overlay", widgets.running)
            first.stop.assert_called_once()
            first.deleteLater.assert_called_once()
            disabled.unlink()
            factory.return_value = Mock()
            widgets.refresh()
            self.assertEqual(factory.call_count, 2)
            widgets.set_available(False)
            factory.return_value.stop.assert_called_once()
            widgets.set_available(True)
            widgets.stop()
            widgets.set_available(True)
            self.assertFalse(widgets.timer.isActive())
            self.assertFalse(widgets.running)

    def test_session_feed_coalesces_events_and_tracks_last_subscription(self):
        feed = SessionFeed(Mock(), self.events)
        first, second = Mock(), Mock()
        with patch("rabiroute_tray.desktop_widgets.start_qt_task", side_effect=[object(), object(), object()]) as start, ExitStack() as right:
            with ExitStack() as left:
                feed.subscribe(left, lambda: (), first)
                feed.subscribe(right, lambda: (), second)
                feed.tick()
                self.events.agent_directory_changed.emit()
                self.events.agent_directory_changed.emit()
                feed.tick()
                self.assertEqual(start.call_count, 1)
                feed.received(feed.flight, ({}, False))
                first.assert_called_once()
                second.assert_called_once()
            feed.tick()
            self.assertEqual(start.call_count, 2)
            feed.received(feed.flight, ({}, False))
            feed.tick()
            self.assertIsNone(feed.flight)
            self.assertEqual(second.call_count, 2)
            first.assert_called_once()
            self.events.connection_changed.emit(True)
            feed.tick()
            late = feed.flight
        feed.received(late, ({}, False))
        self.assertEqual(second.call_count, 2)
        self.assertFalse(feed.retry.isActive() or feed.wake.isActive())

    def test_partial_start_is_cleaned_and_sibling_keeps_running(self):
        cleaned = []
        def start(resources, *_):
            resources.callback(cleaned.append, "good")
        def broken(resources, *_):
            resources.callback(cleaned.append, "bad")
            raise RuntimeError("failed setup")

        widgets = DesktopWidgets(self.directory, None, self.events, {"bad": broken, "good": start})
        self.addCleanup(widgets.stop)
        with self.assertLogs(level="ERROR"):
            widgets.set_available(True)
        widgets.refresh()
        self.assertEqual(cleaned, ["bad"])
        self.assertEqual(list(widgets.running), ["good"])
        (self.directory / "bad.disabled").touch()
        widgets.refresh()
        (self.directory / "bad.disabled").unlink()
        widgets.factories["bad"] = start
        widgets.refresh()
        self.assertEqual(set(widgets.running), {"good", "bad"})
        widgets.stop()
        widgets.stop()
        self.assertEqual(cleaned, ["bad", "good", "good"])
