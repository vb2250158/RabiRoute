from __future__ import annotations

import os
import json
import sys
import time
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")

TRAY_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(TRAY_ROOT))

from PySide6.QtCore import QObject, QThread, Qt
from PySide6.QtNetwork import QLocalServer
from PySide6.QtWidgets import QApplication, QMenu, QSystemTrayIcon

from rabiroute_tray.desktop_refresh import DesktopRefreshService
from rabiroute_tray.manager_client import ManagerSnapshot, ManualTriggerResult, PlanFeedbackSubmitResult
from rabiroute_tray.tray_app import (
    MAX_DIRECT_PERSONAS,
    _SnapshotRefreshGate,
    _connect_host_lifecycle,
    _persona_menu_signature,
    _panel_is_active,
    _panel_needs_render,
    _panel_manager_signature,
    _present_panel_immediately,
    _prewarm_panel,
    _run_when_menu_idle,
    _show_panel_for_user_action,
    _send_plan_feedback,
    _start_desktop_refresh,
    _rebuild_persona_menu,
    _retain_last_gateway_snapshot,
    _start_manager_snapshot,
    _start_application_quit,
    _start_manual_trigger,
    _start_plan_feedback_send,
    _status_text,
    _tooltip,
    _show_tray_context_menu,
    _warm_menu_layout,
    _wait_for_background_tasks,
)


class _FeedbackPanel:
    def __init__(self, current=True):
        self.completions = []
        self.current = current

    def begin_plan_feedback(self, gateway_id, role_id, plan_id, step_id, feedback_id):
        def complete(*args, **kwargs):
            on_current = kwargs.pop("on_current", None)
            self.completions.append(((plan_id, *args), kwargs))
            if self.current and on_current is not None:
                on_current()
            return self.current
        return complete


class _SlowManager:
    def snapshot(self) -> ManagerSnapshot:
        time.sleep(0.15)
        return ManagerSnapshot(True, "http://127.0.0.1:8790", {}, [])

    def submit_plan_feedback(
        self,
        role_id: str,
        plan_id: str,
        gateway_id: str,
        step_id: str,
        feedback_id: str,
        text: str,
    ) -> PlanFeedbackSubmitResult:
        time.sleep(0.3)
        return PlanFeedbackSubmitResult(ok=True, delivery_status="delivered")

    def manual_trigger(
        self,
        gateway_id: str,
        trigger_id: str,
        trigger_name: str,
        message: str,
        route_kind: str,
        rule_id: str,
    ) -> ManualTriggerResult:
        time.sleep(0.3)
        return ManualTriggerResult(ok=True)


class _SlowLifecycle:
    def request_exit(self) -> bool:
        time.sleep(0.3)
        return True


class _FailingManager:
    manager_url = "http://127.0.0.1:8790"

    def snapshot(self) -> ManagerSnapshot:
        raise RuntimeError("snapshot exploded")


class TrayAppAsyncSendTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.app = QApplication.instance() or QApplication([])

    def test_tooltip_displays_current_manager_snapshot_without_events(self) -> None:
        tray = QSystemTrayIcon()
        for count, label in ((5, "5 个任务会话进行中"), (0, "0 个任务会话进行中"), (None, "任务会话状态暂不可用")):
            manager = ManagerSnapshot(True, "http://127.0.0.1:8790", {}, [], active_session_count=count)
            tray.setToolTip(_tooltip(manager, "Rabi"))
            self.assertEqual(tray.toolTip(), f"RabiRoute / Rabi\nManager：已连接\n{label}")

    def test_manager_snapshot_returns_without_blocking_qt_thread(self) -> None:
        results: list[ManagerSnapshot] = []
        callback_threads: list[QThread] = []
        started_at = time.perf_counter()
        _start_manager_snapshot(
            _SlowManager(),  # type: ignore[arg-type]
            lambda _task, snapshot: (callback_threads.append(QThread.currentThread()), results.append(snapshot)),
        )
        elapsed = time.perf_counter() - started_at
        self.assertLess(elapsed, 0.08)
        deadline = time.perf_counter() + 1.0
        while not results and time.perf_counter() < deadline:
            self.app.processEvents()
            time.sleep(0.01)
        self.assertEqual(results, [ManagerSnapshot(True, "http://127.0.0.1:8790", {}, [])])
        self.assertEqual(callback_threads, [self.app.thread()])

    def test_plan_feedback_send_returns_without_blocking_qt_thread(self) -> None:
        results: list[PlanFeedbackSubmitResult] = []
        started_at = time.perf_counter()
        _start_plan_feedback_send(
            _SlowManager(),  # type: ignore[arg-type]
            "Rabi",
            "plan-1",
            "route-1",
            "verify",
            "feedback-1",
            "建议补充回归范围。",
            lambda _task, result: results.append(result),
        )
        elapsed = time.perf_counter() - started_at
        self.assertLess(elapsed, 0.15)
        deadline = time.perf_counter() + 1.0
        while not results and time.perf_counter() < deadline:
            self.app.processEvents()
            time.sleep(0.01)
        self.assertEqual(results, [PlanFeedbackSubmitResult(ok=True, delivery_status="delivered")])

    def test_previous_editor_success_or_conflict_does_not_refresh_the_new_editor(self) -> None:
        for result in (PlanFeedbackSubmitResult(ok=True, delivery_status="delivered"),
                       PlanFeedbackSubmitResult(ok=False, revision_conflict=True)):
            panel = _FeedbackPanel(current=False)
            refreshes = []

            def complete(*args):
                args[-2](object(), result)

            with patch("rabiroute_tray.tray_app._start_plan_feedback_send", side_effect=complete):
                _send_plan_feedback(
                    object(), "route-1", "sample", "plan-1", "verify", "old", "建议", panel,
                    object(), False, lambda: refreshes.append(True), set(),
                )
            self.assertEqual(len(panel.completions), 1)
            self.assertEqual(refreshes, [])

    def test_panel_refresh_compares_the_rendered_snapshot_and_binding(self) -> None:
        from types import SimpleNamespace

        gateway = {"id": "route-1", "agentRoleId": "sample"}
        manager = ManagerSnapshot(True, "http://127.0.0.1:1", {}, [gateway])
        panel = SimpleNamespace(manager=manager, selected_gateway=gateway, plans="previous", context="memory")
        self.assertTrue(_panel_needs_render(panel, manager, gateway, "updated", "memory"))
        panel.plans = "updated"
        self.assertFalse(_panel_needs_render(panel, manager, gateway, "updated", "memory"))
        self.assertTrue(_panel_needs_render(panel, manager, {**gateway, "agentRoleId": "other"}, "updated", "memory"))

    def test_revision_conflict_retires_the_stale_operation_before_reload(self) -> None:
        panel = _FeedbackPanel()
        refreshes: list[bool] = []

        def complete_immediately(*args) -> None:
            callback = args[-2]
            callback(object(), PlanFeedbackSubmitResult(ok=False, revision_conflict=True, message="changed"))

        with patch("rabiroute_tray.tray_app._start_plan_feedback_send", side_effect=complete_immediately):
            _send_plan_feedback(
                object(),
                "route-1",
                "YeYu",
                "plan-1",
                "verify",
                "feedback-1",
                "批准。",
                panel,  # type: ignore[arg-type]
                object(),  # type: ignore[arg-type]
                False,
                lambda: refreshes.append(True),
                set(),
            )

        self.assertEqual(panel.completions[-1][1], {"retire": True})
        self.assertEqual(refreshes, [True])

    def test_uncertain_commit_keeps_the_same_operation_for_retry(self) -> None:
        panel = _FeedbackPanel()

        def complete_immediately(*args) -> None:
            callback = args[-2]
            callback(object(), PlanFeedbackSubmitResult(ok=False, uncertain=True, message="timeout"))

        with patch("rabiroute_tray.tray_app._start_plan_feedback_send", side_effect=complete_immediately):
            _send_plan_feedback(
                object(),
                "route-1",
                "YeYu",
                "plan-1",
                "verify",
                "feedback-1",
                "批准。",
                panel,  # type: ignore[arg-type]
                object(),  # type: ignore[arg-type]
                False,
                lambda: None,
                set(),
            )

        self.assertEqual(panel.completions[-1][1], {})
        self.assertIn("保留同一提交标识", panel.completions[-1][0][2])

    def test_committed_feedback_with_failed_delivery_retires_the_operation(self) -> None:
        panel = _FeedbackPanel()

        def complete_immediately(*args) -> None:
            callback = args[-2]
            callback(
                object(),
                PlanFeedbackSubmitResult(ok=False, delivery_status="failed", message="notify failed"),
            )

        with patch("rabiroute_tray.tray_app._start_plan_feedback_send", side_effect=complete_immediately):
            _send_plan_feedback(
                object(),
                "route-1",
                "YeYu",
                "plan-1",
                "verify",
                "feedback-1",
                "批准。",
                panel,  # type: ignore[arg-type]
                object(),  # type: ignore[arg-type]
                False,
                lambda: None,
                set(),
            )

        self.assertEqual(panel.completions[-1][1], {"retire": True})
        self.assertIn("已记录", panel.completions[-1][0][2])

    def test_manual_trigger_returns_without_blocking_qt_thread(self) -> None:
        results: list[ManualTriggerResult] = []
        started_at = time.perf_counter()

        _start_manual_trigger(
            _SlowManager(),  # type: ignore[arg-type]
            "route-1",
            "trigger-1",
            "Trigger 1",
            "message",
            "manual_trigger",
            lambda _task, result: results.append(result),
        )

        self.assertLess(time.perf_counter() - started_at, 0.1)
        deadline = time.perf_counter() + 1.0
        while not results and time.perf_counter() < deadline:
            self.app.processEvents()
            time.sleep(0.01)
        self.assertEqual(results, [ManualTriggerResult(ok=True)])

    def test_application_quit_returns_without_blocking_qt_thread(self) -> None:
        results: list[bool] = []
        started_at = time.perf_counter()

        _start_application_quit(
            _SlowLifecycle(),  # type: ignore[arg-type]
            lambda _task, result: results.append(result),
        )

        self.assertLess(time.perf_counter() - started_at, 0.1)
        deadline = time.perf_counter() + 1.0
        while not results and time.perf_counter() < deadline:
            self.app.processEvents()
            time.sleep(0.01)
        self.assertEqual(results, [True])

    def test_application_quit_is_not_queued_behind_slow_background_jobs(self) -> None:
        from threading import Event
        from PySide6.QtCore import QThreadPool

        occupied, release, requested = Event(), Event(), Event()
        busy = QThreadPool()
        busy.setMaxThreadCount(1)
        results = []

        def slow_read():
            occupied.set()
            release.wait()

        class Lifecycle:
            def request_exit(self):
                requested.set()
                return True

        busy.start(slow_read)
        try:
            self.assertTrue(occupied.wait(1))
            with patch("rabiroute_tray.qt_async.QThreadPool") as shared:
                shared.globalInstance.return_value = busy
                _start_application_quit(Lifecycle(), lambda _task, result: results.append(result))
                self.assertTrue(requested.wait(1), "exit queued behind a busy worker")
        finally:
            release.set()
            self.assertTrue(busy.waitForDone(5000))
            self.assertTrue(_wait_for_background_tasks())
            self.app.processEvents()
        self.assertEqual(results, [True])

    def test_background_shutdown_shares_one_timeout_between_both_pools(self) -> None:
        from unittest.mock import Mock
        from rabiroute_tray.qt_async import wait_for_qt_tasks

        extra = Mock()
        extra.waitForDone.return_value = True
        with (
            patch("rabiroute_tray.qt_async.get_timeout_ms", return_value=5000),
            patch("rabiroute_tray.qt_async.monotonic", side_effect=[3.0, 4.25]),
            patch("rabiroute_tray.qt_async.QThreadPool") as shared,
        ):
            shared.globalInstance.return_value.waitForDone.return_value = True
            self.assertTrue(wait_for_qt_tasks(extra_pool=extra))
            extra.waitForDone.assert_called_once_with(5000)
            shared.globalInstance.return_value.waitForDone.assert_called_once_with(3750)

    def test_complete_desktop_refresh_keeps_qt_thread_under_100ms(self) -> None:
        manager = _SlowManager()
        manager.manager_url = "http://127.0.0.1:8790"
        manager.snapshot = lambda: ManagerSnapshot(
            True,
            manager.manager_url,
            {},
            [{"id": "route-1", "agentRoleId": "Rabi", "dataDir": "data/route/default-main"}],
        )
        manager.role_plans = lambda _role_id: (time.sleep(0.15), [])[1]
        manager.role_memory = lambda _role_id: (time.sleep(0.15), {})[1]
        manager.role_avatar = lambda _role_id: (time.sleep(0.15), None)[1]
        results = []
        callback_threads: list[QThread] = []
        started_at = time.perf_counter()
        refresh_service = DesktopRefreshService(
            manager,  # type: ignore[arg-type]
            TRAY_ROOT.parent.parent,
        )

        _start_desktop_refresh(
            refresh_service,
            ManagerSnapshot(False, manager.manager_url, {}, []),
            "route-1",
            True,
            lambda _task, result: (callback_threads.append(QThread.currentThread()), results.append(result)),
        )

        elapsed = time.perf_counter() - started_at
        self.assertLess(elapsed, 0.1)
        deadline = time.perf_counter() + 1.5
        while not results and time.perf_counter() < deadline:
            self.app.processEvents()
            time.sleep(0.01)
        self.assertEqual(len(results), 1)
        self.assertEqual(callback_threads, [self.app.thread()])
        self.assertEqual(results[0].selected_gateway["id"], "route-1")

    def test_background_failures_return_terminal_results_instead_of_stranding_tasks(self) -> None:
        snapshots: list[ManagerSnapshot] = []
        _start_manager_snapshot(
            _FailingManager(),  # type: ignore[arg-type]
            lambda _task, snapshot: snapshots.append(snapshot),
        )
        self.assertTrue(_wait_for_background_tasks())
        self.app.processEvents()

        self.assertEqual(len(snapshots), 1)
        self.assertFalse(snapshots[0].connected)
        self.assertIn("snapshot exploded", snapshots[0].error)

    def test_snapshot_task_signals_outlive_the_qapplication_parent(self) -> None:
        task = _start_manager_snapshot(_SlowManager(), lambda _task, _snapshot: None)  # type: ignore[arg-type]
        self.assertIsNone(task.signals.parent())
        self.assertTrue(_wait_for_background_tasks())
        self.app.processEvents()

    def test_refresh_gate_queues_manual_refresh_behind_active_auto_refresh(self) -> None:
        gate = _SnapshotRefreshGate()
        active_task = object()

        self.assertTrue(gate.request(auto=True))
        gate.started(active_task)
        self.assertFalse(gate.request(auto=False))
        self.assertTrue(gate.completed(active_task))
        self.assertTrue(gate.request(auto=False))

    def test_hosted_surface_does_not_compete_with_the_host_single_instance_lock(self) -> None:
        source = (TRAY_ROOT / "rabiroute_tray" / "tray_app.py").read_text(encoding="utf-8")

        self.assertNotIn("QLockFile", source)
        self.assertNotIn("desktop-instance.lock", source)
        self.assertNotIn("lock.unlock()", source)

    def test_host_lifecycle_pipe_quits_through_the_qt_event_loop(self) -> None:
        class LifecycleOwner(QObject):
            def __init__(self) -> None:
                super().__init__()
                self.quit_called = False

            def quit(self) -> None:
                self.quit_called = True

        pipe_name = f"RabiRoute.Tray.test.{uuid.uuid4().hex}"
        QLocalServer.removeServer(pipe_name)
        server = QLocalServer(self.app)
        self.assertTrue(server.listen(pipe_name), server.errorString())
        owner = LifecycleOwner()
        socket = _connect_host_lifecycle(owner, pipe_name, "generation-1", "manager-1")  # type: ignore[arg-type]
        deadline = time.monotonic() + 2
        connection = None
        while time.monotonic() < deadline and connection is None:
            self.app.processEvents()
            if server.hasPendingConnections():
                connection = server.nextPendingConnection()
            time.sleep(0.01)
        self.assertIsNotNone(connection)
        ready_bytes = bytearray()
        while time.monotonic() < deadline and b"\n" not in ready_bytes:
            self.app.processEvents()
            ready_bytes.extend(bytes(connection.readAll()))
            time.sleep(0.01)
        ready_line = bytes(ready_bytes).decode("utf-8").strip()
        self.assertTrue(ready_line.startswith("RABIROUTE_TRAY_READY:"))
        ready = json.loads(ready_line.removeprefix("RABIROUTE_TRAY_READY:"))
        self.assertEqual(ready["applicationGenerationId"], "generation-1")
        self.assertEqual(ready["managerInstanceId"], "manager-1")
        self.assertEqual(ready["pid"], os.getpid())
        connection.write(b"shutdown\n")
        connection.flush()
        while time.monotonic() < deadline and not owner.quit_called:
            self.app.processEvents()
            time.sleep(0.01)
        self.assertTrue(owner.quit_called)
        socket.abort()
        server.close()
        QLocalServer.removeServer(pipe_name)

    def test_transient_gateway_timeout_keeps_last_successful_gateway_snapshot(self) -> None:
        previous = ManagerSnapshot(
            True,
            "http://127.0.0.1:8790",
            {"version": "old"},
            [{"id": "route-1", "running": True}],
        )
        failed = ManagerSnapshot(
            True,
            "http://127.0.0.1:8790",
            {"version": "new"},
            [],
            "gateway status unavailable: timed out",
        )

        retained = _retain_last_gateway_snapshot(previous, failed)

        self.assertEqual(retained.gateways, previous.gateways)
        self.assertEqual(retained.meta, failed.meta)
        self.assertEqual(retained.error, failed.error)
        self.assertIn("显示上次结果", _status_text(retained))

    def test_manager_disconnect_does_not_retain_stale_gateways(self) -> None:
        previous = ManagerSnapshot(True, "http://127.0.0.1:8790", {}, [{"id": "route-1"}])
        disconnected = ManagerSnapshot(False, "http://127.0.0.1:8790", {}, [], "offline")

        retained = _retain_last_gateway_snapshot(previous, disconnected)

        self.assertEqual(retained, disconnected)

    def test_persona_configuration_entries_are_direct_and_overflow_into_more_menu(self) -> None:
        menu = QMenu()
        more_menu = QMenu("更多角色")
        insert_before = menu.addSeparator()
        opened: list[str] = []
        gateways = [
            {
                "id": f"route-{index}",
                "agentRoleId": f"Role{index}",
                "roleRouteNames": {f"route-{index}": f"角色 {index}"},
                "enabled": True,
                "running": index % 2 == 0,
            }
            for index in range(MAX_DIRECT_PERSONAS + 2)
        ]
        snapshot = ManagerSnapshot(True, "http://127.0.0.1:8790", {}, gateways)

        _rebuild_persona_menu(
            menu,
            insert_before,
            more_menu,
            snapshot,
            "route-3",
            lambda gateway: opened.append(str(gateway["id"])),
        )

        direct_actions = [action for action in menu.actions() if not action.isSeparator() and action.menu() is None]
        self.assertEqual(len(direct_actions), MAX_DIRECT_PERSONAS)
        self.assertTrue(direct_actions[0].text().startswith("角色配置 · 角色 3"))
        self.assertEqual(len(more_menu.actions()), 1)
        more_menu.aboutToShow.emit()
        self.assertEqual(len(more_menu.actions()), 2)
        self.assertIn(more_menu.menuAction(), menu.actions())

        direct_actions[0].trigger()
        self.assertEqual(opened, ["route-3"])

        more_menu.actions()[0].trigger()
        self.assertEqual(opened, ["route-3", "route-5"])

    def test_panel_activation_stays_inside_the_user_action(self) -> None:
        calls: list[str] = []

        class _WindowHandle:
            def requestActivate(self) -> None:
                calls.append("requestActivate")

        class _Panel:
            def showNormal(self) -> None:
                calls.append("showNormal")

            def raise_(self) -> None:
                calls.append("raise")

            def activateWindow(self) -> None:
                calls.append("activateWindow")

            def windowHandle(self):
                calls.append("windowHandle")
                return _WindowHandle()

        _show_panel_for_user_action(_Panel())  # type: ignore[arg-type]

        self.assertEqual(
            calls,
            ["showNormal", "raise", "activateWindow", "windowHandle", "requestActivate"],
        )

    def test_panel_is_presented_before_render_is_deferred(self) -> None:
        calls: list[str] = []

        class _WindowHandle:
            def requestActivate(self) -> None:
                calls.append("requestActivate")

        class _Panel:
            def showNormal(self) -> None:
                calls.append("showNormal")

            def raise_(self) -> None:
                calls.append("raise")

            def activateWindow(self) -> None:
                calls.append("activateWindow")

            def windowHandle(self):
                return _WindowHandle()

        _present_panel_immediately(_Panel(), lambda: calls.append("render"))  # type: ignore[arg-type]

        self.assertEqual(calls, ["showNormal", "raise", "activateWindow", "requestActivate"])
        self.app.processEvents()
        self.assertEqual(calls, ["showNormal", "raise", "activateWindow", "requestActivate", "render"])

    def test_panel_prewarm_is_invisible_and_restores_window_state(self) -> None:
        calls: list[object] = []

        class _Panel:
            opacity = 0.75
            show_without_activating = False

            def windowOpacity(self) -> float:
                return self.opacity

            def testAttribute(self, attribute) -> bool:
                self.assert_show_attribute(attribute)
                return self.show_without_activating

            def setAttribute(self, attribute, enabled: bool) -> None:
                self.assert_show_attribute(attribute)
                self.show_without_activating = enabled
                calls.append(("attribute", enabled))

            def setWindowOpacity(self, value: float) -> None:
                self.opacity = value
                calls.append(("opacity", value))

            def showNormal(self) -> None:
                calls.append("showNormal")

            def hide(self) -> None:
                calls.append("hide")

            @staticmethod
            def assert_show_attribute(attribute) -> None:
                if attribute != Qt.WA_ShowWithoutActivating:
                    raise AssertionError(f"unexpected attribute: {attribute}")

        class _App:
            def processEvents(self, flags) -> None:
                calls.append(("processEvents", flags))

        panel = _Panel()
        _prewarm_panel(panel, _App())  # type: ignore[arg-type]

        self.assertEqual(panel.opacity, 0.75)
        self.assertFalse(panel.show_without_activating)
        self.assertEqual(calls[0:3], [("attribute", True), ("opacity", 0.0), "showNormal"])
        self.assertIn("hide", calls)
        self.assertEqual(calls[-2:], [("opacity", 0.75), ("attribute", False)])

    def test_persona_menu_explains_manager_offline_state(self) -> None:
        menu = QMenu()
        more_menu = QMenu("更多角色")
        insert_before = menu.addSeparator()
        snapshot = ManagerSnapshot(False, "http://127.0.0.1:8790", {}, [], "offline")

        _rebuild_persona_menu(menu, insert_before, more_menu, snapshot, "", lambda _gateway: None)

        offline_action = menu.actions()[0]
        self.assertFalse(offline_action.isEnabled())
        self.assertIn("Manager 离线", offline_action.text())

    def test_persona_menu_signature_ignores_unrelated_refresh_fields(self) -> None:
        first = ManagerSnapshot(
            True,
            "http://127.0.0.1:8790",
            {},
            [{"id": "route-1", "agentRoleId": "Rabi", "enabled": True, "running": True, "tickCount": 1}],
        )
        second = ManagerSnapshot(
            True,
            "http://127.0.0.1:8790",
            {},
            [{"id": "route-1", "agentRoleId": "Rabi", "enabled": True, "running": True, "tickCount": 2}],
        )

        self.assertEqual(_persona_menu_signature(first), _persona_menu_signature(second))

    def test_panel_manager_signature_ignores_unrelated_refresh_fields(self) -> None:
        first = ManagerSnapshot(
            True,
            "http://127.0.0.1:8790",
            {},
            [{"id": "route-1", "agentRoleId": "Rabi", "enabled": True, "running": True, "tickCount": 1}],
        )
        second = ManagerSnapshot(
            True,
            "http://127.0.0.1:8790",
            {},
            [{"id": "route-1", "agentRoleId": "Rabi", "enabled": True, "running": True, "tickCount": 2}],
        )

        self.assertEqual(_panel_manager_signature(first), _panel_manager_signature(second))

    def test_panel_manager_signature_tracks_visible_route_state(self) -> None:
        running = ManagerSnapshot(
            True,
            "http://127.0.0.1:8790",
            {},
            [{"id": "route-1", "agentRoleId": "Rabi", "enabled": True, "running": True}],
        )
        stopped = ManagerSnapshot(
            True,
            "http://127.0.0.1:8790",
            {},
            [{"id": "route-1", "agentRoleId": "Rabi", "enabled": True, "running": False}],
        )

        self.assertNotEqual(_panel_manager_signature(running), _panel_manager_signature(stopped))

    def test_tray_context_activation_requests_popup_within_100ms(self) -> None:
        menu = QMenu()
        popup_calls = []
        menu.isVisible = lambda: False  # type: ignore[method-assign]
        menu.popup = lambda position: popup_calls.append(position)  # type: ignore[method-assign]
        started_at = time.perf_counter()

        handled = _show_tray_context_menu(menu, QSystemTrayIcon.Context)

        self.assertTrue(handled)
        self.assertEqual(len(popup_calls), 1)
        self.assertLess(time.perf_counter() - started_at, 0.1)

    def test_left_click_tray_activation_requests_popup_within_100ms(self) -> None:
        menu = QMenu()
        popup_calls = []
        menu.isVisible = lambda: False  # type: ignore[method-assign]
        menu.popup = lambda position: popup_calls.append(position)  # type: ignore[method-assign]
        started_at = time.perf_counter()

        handled = _show_tray_context_menu(menu, QSystemTrayIcon.Trigger)

        self.assertTrue(handled)
        self.assertEqual(len(popup_calls), 1)
        self.assertLess(time.perf_counter() - started_at, 0.1)

    def test_double_click_does_not_reopen_tray_menu(self) -> None:
        menu = QMenu()
        popup_calls = []
        menu.isVisible = lambda: False  # type: ignore[method-assign]
        menu.popup = lambda position: popup_calls.append(position)  # type: ignore[method-assign]

        handled = _show_tray_context_menu(menu, QSystemTrayIcon.DoubleClick)

        self.assertFalse(handled)
        self.assertEqual(popup_calls, [])

    def test_context_activation_does_not_reopen_visible_menu(self) -> None:
        menu = QMenu()
        popup_calls = []
        menu.isVisible = lambda: True  # type: ignore[method-assign]
        menu.popup = lambda position: popup_calls.append(position)  # type: ignore[method-assign]

        handled = _show_tray_context_menu(menu, QSystemTrayIcon.Context)

        self.assertTrue(handled)
        self.assertEqual(popup_calls, [])

    def test_hidden_panel_is_excluded_from_auto_refresh_work(self) -> None:
        class _Panel:
            def isVisible(self) -> bool:
                return False

        self.assertFalse(_panel_is_active(_Panel()))  # type: ignore[arg-type]
        self.assertFalse(_panel_is_active(None))

    def test_refresh_application_waits_until_tray_menu_is_hidden(self) -> None:
        menu = QMenu()
        visible = [True]
        applied = []
        menu.isVisible = lambda: visible[0]  # type: ignore[method-assign]

        _run_when_menu_idle(menu, lambda: applied.append(True), retry_ms=1)
        self.app.processEvents()
        self.assertEqual(applied, [])

        visible[0] = False
        deadline = time.perf_counter() + 0.5
        while not applied and time.perf_counter() < deadline:
            self.app.processEvents()
            time.sleep(0.005)
        self.assertEqual(applied, [True])

    def test_menu_layout_is_precomputed_under_100ms(self) -> None:
        menu = QMenu()
        for index in range(10):
            menu.addAction(f"角色 {index}")
        started_at = time.perf_counter()

        size = _warm_menu_layout(menu)

        self.assertGreater(size.width(), 0)
        self.assertGreater(size.height(), 0)
        self.assertNotEqual(int(menu.winId()), 0)
        self.assertFalse(menu.isVisible())
        self.assertLess(time.perf_counter() - started_at, 0.1)


if __name__ == "__main__":
    unittest.main()
