from __future__ import annotations

import hashlib
import os
import sys
import tempfile
import threading
import time
import unittest
from dataclasses import replace
from pathlib import Path

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")

TRAY_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(TRAY_ROOT))

from PySide6.QtCore import Qt
from PySide6.QtTest import QTest
from PySide6.QtWidgets import QApplication, QFrame, QLabel, QProgressBar, QPushButton, QTextEdit

from rabiroute_tray.manager_client import (
    DesktopPluginSettingsResult,
    DesktopPluginStatusResult,
    DesktopPluginSurfaceSnapshot,
    DesktopSettings,
    ManagerSnapshot,
)
from rabiroute_tray.desktop_models import (
    ContextEntry,
    PlanApprovalCommand,
    PlanApprovalContract,
    PlanApprovalFileChange,
    PlanItem,
    PlanSnapshot,
    PlanStep,
    RoleContextSnapshot,
)
from rabiroute_tray.plugin_catalog import (
    DesktopPluginCatalog,
    DesktopPluginSettingsSection,
    DesktopPluginStatusCard,
    empty_desktop_plugin_catalog,
)
from rabiroute_tray.plan_feedback_ledger import PlanFeedbackLedger, PlanFeedbackLedgerError
from rabiroute_tray.qt_async import wait_for_qt_tasks
from rabiroute_tray.task_window import (
    ExpandableCard,
    KeywordPanel,
    STYLESHEET,
    TaskWindow,
    VIEW_LABELS,
    _plan_card_palette_stylesheet,
    _plan_status_presentation,
    _plan_status_palette_stylesheet,
)
from rabiroute_tray.theme import RABI_MENU_STYLESHEET, apply_rabi_application_theme, apply_rabi_menu_theme
from rabiroute_tray.themes import register_custom_theme


class _EmptyPluginManager:
    def __init__(self, _manager_url: str) -> None:
        pass

    def desktop_plugin_surface_snapshot(self) -> DesktopPluginSurfaceSnapshot:
        return DesktopPluginSurfaceSnapshot(empty_desktop_plugin_catalog())


class _StaticPluginManager:
    def __init__(self, snapshot: DesktopPluginSurfaceSnapshot) -> None:
        self.snapshot = snapshot

    def desktop_plugin_surface_snapshot(self) -> DesktopPluginSurfaceSnapshot:
        return self.snapshot


class TaskWindowLayoutTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.app = QApplication.instance() or QApplication([])

    def setUp(self) -> None:
        role_dir = Path("C:/RabiRoute/data/roles/Rabi")
        route_dir = Path("C:/RabiRoute/data/route/default-main")
        gateway = {
            "id": "default-main",
            "name": "默认航线",
            "routeName": "默认航线",
            "configName": "默认航线",
            "agentRoleId": "Rabi",
            "roleRouteNames": {"Rabi 默认看板娘": "Rabi"},
            "messageAdapters": ["rolePanel", "napcat"],
            "enabled": True,
            "running": True,
        }
        self.manager = ManagerSnapshot(
            connected=True,
            manager_url="http://127.0.0.1:8790",
            meta={},
            gateways=[gateway],
        )
        current_plan = PlanItem(
            title="优化托盘角色面板布局",
            status="待审批",
            priority="高",
            current_step="核对视图",
            next_action="完成实装",
            keywords=["托盘", "布局"],
            path=role_dir / "plans" / "items" / "active" / "tray-layout.json",
        )
        self.plans = PlanSnapshot(
            role_id="Rabi",
            role_dir=role_dir,
            plans_dir=role_dir / "plans",
            current=[current_plan],
            active=[current_plan],
            archived=[PlanItem(title="已完成计划", status="已归档")],
        )
        self.context = RoleContextSnapshot(
            role_dir=role_dir,
            route_dir=route_dir,
            recent_memory=[ContextEntry(title="界面约束", keywords=["布局"])],
            consolidated_memory=[ContextEntry(title="桌面入口原则", keywords=["只读"])],
            status_lines=["NapCat 已连接：True"],
        )
        self.window = TaskWindow(plugin_manager_factory=_EmptyPluginManager, feedback_ledger=PlanFeedbackLedger())
        self.window.render(self.manager, gateway, self.plans, self.context)
        self.window.show()
        self.app.processEvents()

    def tearDown(self) -> None:
        wait_for_qt_tasks(1_000)
        self.app.processEvents()
        self.window.close()
        self.window.deleteLater()
        self.app.processEvents()

    def test_all_six_views_are_primary_navigation_buttons(self) -> None:
        self.assertEqual(list(self.window.view_buttons), [key for key, _label in VIEW_LABELS])
        self.assertEqual(len(self.window.view_buttons), 6)

    def test_theme_matches_webgui_light_palette(self) -> None:
        self.assertIn("background: #f6f8fb", STYLESHEET)
        self.assertIn("color: #102a43", STYLESHEET)
        self.assertIn("#19bfc1", STYLESHEET)
        self.assertNotIn("background: #1b1e1e", STYLESHEET)


    def test_task_window_uses_shared_six_pixel_scrollbars_for_both_axes_and_theme_changes(self) -> None:
        from rabiroute_tray.theme import rabi_scrollbar_stylesheet
        self.window.content_body.setMinimumSize(1400, 1400)
        for theme in ("light", "dark"):
            self.window.apply_theme(theme)
            self.app.processEvents()
            vertical = self.window.content.verticalScrollBar()
            horizontal = self.window.content.horizontalScrollBar()
            self.assertTrue(vertical.isVisible())
            self.assertTrue(horizontal.isVisible())
            self.assertEqual(vertical.width(), 6)
            self.assertEqual(horizontal.height(), 6)
            self.assertIn(rabi_scrollbar_stylesheet(theme), self.window.styleSheet())

    def _open_approval(self):
        plan = replace(
            self.plans.current[0], plan_id="theme", approval_state="ready", approval_enabled=True,
            approval_step_id="verify", display_status="待审批", display_tone="owner-hold",
            display_accent="#19bfc1", display_background="#fff7e6", display_foreground="#92400e",
        )
        self.window.render(
            self.manager, self.manager.gateways[0], replace(self.plans, current=[plan], active=[plan]), self.context,
        )
        card = self.window.findChild(ExpandableCard)
        card.set_expanded(True)
        self.app.processEvents()
        return card, self.window._plan_approval_panels["theme"]

    def test_live_theme_preserves_approval_editor_and_updates_the_existing_plan_card(self) -> None:
        self.addCleanup(apply_rabi_application_theme, self.app, "light")
        self.addCleanup(register_custom_theme, None)
        window = self.window
        card, approval = self._open_approval()
        window._toggle_sidebar()
        window.content_body.setMinimumSize(1400, 1400)
        editor = approval.input
        draft = "01234567\n" * 24
        editor.setPlainText(draft)
        editor.setFocus()
        cursor = editor.textCursor()
        cursor.setPosition(1)
        cursor.setPosition(4, cursor.MoveMode.KeepAnchor)
        editor.setTextCursor(cursor)
        self.app.processEvents()
        bars = [window.content.verticalScrollBar(), window.content.horizontalScrollBar(), editor.verticalScrollBar()]
        for bar in bars:
            bar.setValue(20)
            self.assertEqual(bar.value(), 20)
        self.assertTrue(window.is_user_interacting())
        for name, accent in (("light", "#19bfc1"), ("dark", "#43d4d7"),
                             ("custom:review-panel", "#902378"), ("custom:review-panel", "#207566")):
            if name.startswith("custom:"):
                register_custom_theme({"id": name, "colors": {"accent": accent}, "styles": {"cornerRadius": 0}})
            apply_rabi_application_theme(self.app, name)
            window.apply_theme(name)
            self.app.processEvents()
            self.assertIs(window._plan_approval_panels["theme"], approval)
            self.assertIs(approval.input, editor)
            self.assertEqual(editor.toPlainText(), draft)
            self.assertTrue(editor.hasFocus())
            self.assertEqual((editor.textCursor().anchor(), editor.textCursor().position()), (1, 4))
            self.assertEqual([bar.value() for bar in bars], [20, 20, 20])
            self.assertTrue(card.details.isVisible())
            self.assertTrue(window.route_nav.isHidden())
            self.assertTrue(window.view_buttons["current"].isChecked())
            self.assertEqual(card.status_label.property("statusTone"), "owner-hold")
            self.assertIn(f"border-left: 4px solid {accent}", card.styleSheet())
            if name == "dark":
                self.assertIn("background: #443617", card.status_label.styleSheet())
            if name.startswith("custom:"):
                self.assertIn("border-radius: 0px", card.status_label.styleSheet())

    def _begin_approval(self, editor):
        return self.window.begin_plan_feedback(
            self.window.selected_gateway["id"], self.window.plans.role_id, editor.plan.plan_id,
            editor.plan.approval_step_id, editor.feedback_id,
        )

    def test_old_reply_retires_only_the_original_operation_with_same_plan_id(self) -> None:
        _, previous = self._open_approval()
        previous.input.setPlainText("第一份建议")
        previous.submit_button.click()
        done = self._begin_approval(previous)
        first_id, first_scope, signature = previous.feedback_id, previous.feedback_scope, previous.feedback_signature
        gateway = dict(self.manager.gateways[0], id="other", agentRoleId="other")
        self.manager = replace(self.manager, gateways=[gateway])
        self.plans = replace(self.plans, role_id="other")
        _, current = self._open_approval()
        current.input.setPlainText("第二份建议")
        current.submit_button.click()
        finish = self._begin_approval(current)
        second_id = current.feedback_id
        self.assertNotEqual(second_id, first_id)
        self.assertFalse(done(True, "已完成", "success"))
        self.assertEqual(current.feedback_id, second_id)
        self.assertEqual(current.input.toPlainText(), "第二份建议")
        self.assertFalse(current.input.isEnabled())
        ledger = self.window._plan_feedback_ledger
        self.assertNotEqual(ledger.reserve(first_scope, signature), first_id)
        self.assertEqual(ledger.reserve(current.feedback_scope, current.feedback_signature), second_id)
        self.assertTrue(finish(True, "已完成", "success"))
        self.assertEqual(current.input.toPlainText(), "")

    def test_hidden_approval_keeps_uncertain_id_and_retires_a_confirmed_conflict(self) -> None:
        _, editor = self._open_approval()
        editor.input.setPlainText("相同的建议")
        editor.submit_button.click()
        scope, signature, operation = editor.feedback_scope, editor.feedback_signature, editor.feedback_id
        done = self._begin_approval(editor)
        self.window.set_view("recent_memory")
        self.assertFalse(done(False, "等待回执", "warning"))
        self.assertEqual(self.window._plan_feedback_ledger.reserve(scope, signature), operation)
        self.window.set_view("current")
        current = self.window._plan_approval_panels["theme"]
        current.input.setPlainText("相同的建议")
        current.submit_button.click()
        self.assertEqual(current.feedback_id, operation)
        retry = self._begin_approval(current)
        self.window.set_view("recent_memory")
        self.assertFalse(retry(False, "版本变化", "warning", retire=True))
        self.assertNotEqual(self.window._plan_feedback_ledger.reserve(scope, signature), operation)

    def _finish_ledger_job(self) -> None:
        self.assertTrue(wait_for_qt_tasks(10_000))
        self.app.processEvents()

    def test_disk_ledger_work_leaves_qt_free_and_retries_only_cleanup_after_confirmation(self) -> None:
        class RecordingLedger(PlanFeedbackLedger):
            persistent = True

            def __init__(self):
                super().__init__()
                self.writers = []

            def _write_entries(self, entries):
                self.writers.append(threading.get_ident())
                if len(self.writers) == 2:
                    raise PlanFeedbackLedgerError("disk busy")

        ledger = RecordingLedger()
        self.window._plan_feedback_ledger = ledger
        _, editor = self._open_approval()
        requests, refreshed = [], []
        self.window.plan_feedback_requested.connect(lambda *args: requests.append(args))
        editor.input.setPlainText("请再次核对")
        editor.submit_button.click()
        self.assertFalse(editor.input.isEnabled())
        self.assertFalse(requests)
        self._finish_ledger_job()
        self.assertEqual(len(requests), 1)
        operation = editor.feedback_id
        finish = self._begin_approval(editor)
        finish(True, "已提交", "success", on_current=lambda: refreshed.append(True))
        self._finish_ledger_job()
        self.assertEqual(editor.feedback_id, operation)
        self.assertEqual(editor.submit_button.text(), "重试清理回执")
        self.assertFalse(refreshed)
        self.window.set_view("recent_memory")
        self.window.set_view("current")
        restored = self.window._plan_approval_panels["theme"]
        self.assertEqual(restored.input.toPlainText(), "请再次核对")
        self.assertFalse(restored.input.isEnabled())
        restored.submit_button.click()
        self._finish_ledger_job()
        self.assertEqual(len(requests), 1)
        self.assertEqual(refreshed, [True])
        self.assertFalse(restored.feedback_id)
        self.assertFalse(restored.input.toPlainText())
        self.assertEqual(len(ledger.writers), 3)
        self.assertNotIn(threading.get_ident(), ledger.writers)

    def test_late_reservation_never_sends_and_releases_only_a_new_id(self) -> None:
        class AsyncLedger(PlanFeedbackLedger):
            persistent = True

        ledger = AsyncLedger()
        self.window._plan_feedback_ledger = ledger
        _, editor = self._open_approval()
        requests = []
        self.window.plan_feedback_requested.connect(lambda *args: requests.append(args))
        for retry in (False, True):
            self.window._current_plans = lambda: self.window.plans
            editor.input.setPlainText("等待写入")
            if retry:
                signature = hashlib.sha256("theme\0verify\0等待写入".encode()).hexdigest()
                saved = ledger.reserve(editor.feedback_scope, signature, gateway_id=editor.gateway_id)
            editor.submit_button.click()
            # Change state while the queued result still belongs to the previous snapshot.
            self.window._current_plans = lambda: None
            self._finish_ledger_job()
            self._finish_ledger_job()
            self.assertFalse(requests)
            self.assertTrue(editor.input.isEnabled())
            self.assertEqual(editor.input.toPlainText(), "等待写入")
            if retry:
                self.assertEqual(editor.feedback_id, saved)
                self.assertEqual(ledger.reserve(editor.feedback_scope, signature, gateway_id=editor.gateway_id), saved)
            else:
                self.assertFalse(ledger._memory_entries)

    def test_changed_contract_while_reserving_skips_original_send_and_keeps_new_editor_clean(self) -> None:
        class AsyncLedger(PlanFeedbackLedger):
            persistent = True

        ledger = AsyncLedger()
        self.window._plan_feedback_ledger = ledger
        _, editor = self._open_approval()
        requests = []
        self.window.plan_feedback_requested.connect(lambda *args: requests.append(args))
        editor.input.setPlainText("只同意原来的操作")
        editor.submit_button.click()
        changed = replace(editor.plan, approval_contract=PlanApprovalContract(request="改为另一项操作"))
        self.window.render(self.manager, self.manager.gateways[0], replace(
            self.plans, current=[changed], active=[changed],
        ), self.context)
        self._finish_ledger_job()
        self._finish_ledger_job()
        current = self.window._plan_approval_panels["theme"]
        self.assertFalse(requests)
        self.assertFalse(current.input.toPlainText())
        self.assertTrue(current.input.isEnabled())
        self.assertFalse(ledger._memory_entries)

    def test_previous_step_cleanup_keeps_the_new_suggestion_and_never_resends(self) -> None:
        class Once(PlanFeedbackLedger):
            calls = 0

            def retire(self, *args):
                self.calls += 1
                if self.calls == 1:
                    raise PlanFeedbackLedgerError("write failed")
                return super().retire(*args)

        self.window._plan_feedback_ledger = Once()
        _, editor = self._open_approval()
        requests = []
        self.window.plan_feedback_requested.connect(lambda *args: requests.append(args))
        editor.input.setPlainText("第一步意见")
        editor.submit_button.click()
        finish = self._begin_approval(editor)
        finish(True, "已记录", "success")
        updated = replace(editor.plan, approval_step_id="changed")
        self.window.render(self.manager, self.manager.gateways[0], replace(
            self.plans, current=[updated], active=[updated],
        ), self.context)
        current = self.window._plan_approval_panels["theme"]
        self.assertEqual(current.submit_button.text(), "重试清理回执")
        self.assertFalse(current.input.toPlainText())
        current.submit_button.click()
        self.assertEqual(len(requests), 1)
        self.assertTrue(current.input.isEnabled())
        self.assertEqual(current.submit_button.text(), "提交给 Agent")
        current.input.setPlainText("新的步骤")
        current.submit_button.click()
        self.assertEqual(len(requests), 2)
        self.assertNotEqual(requests[0][2], requests[1][2])

    def test_legacy_receipt_recovery_checks_original_signature_and_never_posts_the_new_draft(self) -> None:
        ledger = self.window._plan_feedback_ledger
        _, editor = self._open_approval()
        original = hashlib.sha256("theme\0verify\0原建议".encode()).hexdigest()
        previous = ledger.reserve(editor.feedback_scope, original)
        requests, reads = [], []
        self.window.plan_feedback_requested.connect(lambda *args: requests.append(args))
        responses = iter([None, {"stepId": "changed", "text": "原建议", "deliveryStatus": "delivered"},
                          {"stepId": "verify", "text": "原建议", "deliveryStatus": "pending"}])

        def check(role, plan, feedback):
            reads.append((role, plan, feedback))
            return next(responses)

        self.window._read_feedback_receipt = check
        editor.input.setPlainText("另一份意见")
        for _ in range(2):
            editor.submit_button.click()
            self.assertEqual(ledger.reserve(editor.feedback_scope, original), previous)
            self.assertTrue(editor.input.isEnabled())
        editor.submit_button.click()
        self.assertEqual(reads, [("Rabi", "theme", previous)] * 3)
        self.assertFalse(requests)
        self.assertFalse(ledger._memory_entries)
        self.assertEqual(editor.input.toPlainText(), "另一份意见")
        self.assertIn("原建议已记录", editor.notice.text())
        self.assertIn("本次未发送", editor.notice.text())

    def test_old_receipt_cannot_be_adopted_by_an_unverified_route(self) -> None:
        ledger = PlanFeedbackLedger()
        old = ledger.reserve("role\0plan", "same suggestion")
        next(iter(ledger._memory_entries.values())).pop("gatewayHash", None)
        with self.assertRaisesRegex(PlanFeedbackLedgerError, "航线"):
            ledger.reserve("role\0plan", "same suggestion", gateway_id="other")
        self.assertEqual(ledger.reserve("role\0plan", "same suggestion"), old)

    def test_rebound_or_unavailable_step_cannot_reserve_from_an_old_card(self) -> None:
        _, editor = self._open_approval()
        requests = []
        self.window.plan_feedback_requested.connect(lambda *args: requests.append(args))
        editor.input.setPlainText("核对当前步骤")
        for updated in (None, replace(editor.plan, approval_step_id="new"), replace(editor.plan, approval_enabled=False)):
            with self.subTest(updated=updated):
                self.window._current_plans = lambda: replace(self.plans, active=[updated], current=[]) if updated else None
                editor.submit_button.click()
                self.assertFalse(editor.feedback_id)
                self.assertFalse(requests)
                self.assertIn("刷新", editor.notice.text())

    def test_reopening_feedback_restores_only_its_own_route_and_step(self) -> None:
        _, old = self._open_approval()
        old.input.setPlainText("等待回执的意见")
        old.submit_button.click()
        original_id = old.feedback_id
        done = self._begin_approval(old)
        original = self.manager
        self.manager = replace(original, gateways=[dict(original.gateways[0], id="sibling")])
        _, other = self._open_approval()
        self.assertFalse(other.input.toPlainText())
        other.input.setPlainText("等待回执的意见")
        other.submit_button.click()
        self.assertFalse(other.feedback_id)
        self.assertIn("原航线", other.notice.text())
        self.assertFalse(done(False, "尚未确认", "warning"))
        self.assertTrue(other.input.isEnabled())
        self.manager = original
        _, again = self._open_approval()
        self.assertEqual(again.feedback_id, original_id)
        self.assertEqual(again.input.toPlainText(), "等待回执的意见")
        self.assertTrue(again.input.isEnabled())
        again.submit_button.click()
        retry = self._begin_approval(again)
        self.window.set_view("recent_memory")
        self.window.set_view("current")
        current = self.window._plan_approval_panels["theme"]
        self.assertFalse(current.input.isEnabled())
        self.assertEqual(current.feedback_id, original_id)
        self.assertTrue(retry(True, "提交成功", "success"))
        self.assertEqual(current.input.toPlainText(), "")
        self.assertFalse(done(True, "重复回执", "success"))
        self.assertFalse(self.window._submissions)

    def test_open_menu_keeps_the_selected_action_until_dismissed(self) -> None:
        menu = self.window.more_menu
        self.window.set_actions([("原操作", lambda: None, True)])
        menu.show()
        active = menu.actions()[0]
        menu.setActiveAction(active)
        self.window.set_actions([("中间操作", lambda: None, True)])
        self.window.set_actions([("最新操作", lambda: None, True)])
        self.assertIs(menu.activeAction(), active)
        menu.hide()
        self.app.processEvents()
        self.assertEqual(menu.actions()[0].text(), "最新操作")

    def test_changed_route_blocks_the_old_card_before_reserving_feedback(self) -> None:
        self.window._feedback_target = lambda: ("default-main", "other")
        _, editor = self._open_approval()
        requests = []
        self.window.plan_feedback_requested.connect(lambda *args: requests.append(args))
        editor.input.setPlainText("先核对角色")
        editor.submit_button.click()
        self.assertFalse(editor.feedback_id)
        self.assertFalse(requests)
        self.assertIn("刷新", editor.notice.text())
        self.assertEqual(editor.input.toPlainText(), "先核对角色")

    def test_theme_refresh_keeps_pending_feedback_receipt_and_uncertain_retry(self) -> None:
        window = self.window
        _, approval = self._open_approval()
        requests = []
        window.plan_feedback_requested.connect(lambda *args: requests.append(args))
        approval.input.setPlainText("补充回归。")
        approval.submit_button.click()
        finish = self._begin_approval(approval)
        for name in ("light", "light", "dark"):
            window.apply_theme(name)
            self.app.processEvents()
            active = window._plan_approval_panels["theme"]
            self.assertFalse(active.input.isEnabled())
            self.assertFalse(active.submit_button.isEnabled())
            self.assertEqual(active.notice.property("noticeTone"), "pending")
            self.assertEqual(active.feedback_id, requests[0][2])
        finish(False, "等待回执", "warning")
        window.apply_theme("light")
        self.assertEqual(approval.input.toPlainText(), "补充回归。")
        approval.submit_button.click()
        self.assertEqual(requests[1], requests[0])
        finish = self._begin_approval(approval)
        window.apply_theme("dark")
        finish(True, "已完成", "success")
        self.assertEqual(approval.input.toPlainText(), "")
        approval.input.setPlainText("新的建议。")
        approval.submit_button.click()
        self.assertEqual(len(requests), 3)
        self.assertNotEqual(requests[2][2], requests[0][2])

    def test_menu_theme_matches_webgui_light_palette(self) -> None:
        self.assertIn("background: #ffffff", RABI_MENU_STYLESHEET)
        self.assertIn("background: #eaf8f9", RABI_MENU_STYLESHEET)
        self.assertIn("color: #0c2a4a", RABI_MENU_STYLESHEET)
        self.assertIn("QMenu::separator {\n    background: #dbe5ea", RABI_MENU_STYLESHEET)

        apply_rabi_menu_theme(self.window.more_menu)
        self.assertEqual(self.window.more_menu.styleSheet(), RABI_MENU_STYLESHEET)

    def test_six_view_navigation_fits_minimum_window_width(self) -> None:
        self.window.resize(self.window.minimumSize())
        self.app.processEvents()
        right_edge = max(button.geometry().right() for button in self.window.view_buttons.values())
        self.assertLessEqual(right_edge, self.window.view_bar.contentsRect().right())

    def test_search_filters_loaded_routes_only_and_preserves_the_active_card(self) -> None:
        window = self.window
        gateways = self.manager.gateways + [
            {"id": f"lab-{i}", "agentRoleId": f"Lab{i}", "routeName": f"开发机 {i}", "enabled": True}
            for i in range(10)
        ]
        self.manager = replace(self.manager, gateways=gateways)
        window.resize(window.minimumSize())
        card, approval = self._open_approval()
        approval.input.setPlainText("保留这条建议")
        self.assertGreater(window.route_list.verticalScrollBar().maximum(), 0)
        picked = []
        window.route_selected.connect(picked.append)
        window.route_search.setFocus()
        window.route_search.setText(" 开发机 5 ")
        window.apply_theme("dark")
        self.app.processEvents()
        self.assertTrue(window.route_search.hasFocus())
        self.assertEqual([key for key, button in window.route_buttons.items() if button.isVisible()], ["lab-5"])
        self.assertTrue(window.route_buttons["default-main"].isChecked())
        self.assertTrue(card.details.isVisible())
        self.assertEqual(approval.input.toPlainText(), "保留这条建议")
        window.route_search.setText("无匹配项")
        self.assertTrue(window.route_empty.isVisible())
        self.assertFalse(any(b.isVisible() for b in window.route_nav.findChildren(QPushButton, "routeButton")))
        window.route_search.clear()
        self.assertFalse(window.route_empty.isVisible())
        self.assertTrue(window.route_buttons["default-main"].isVisible())
        window.route_search.setText("LAB-9")
        self.assertEqual(picked, [])
        window.route_buttons["lab-9"].click()
        self.assertEqual(picked, ["lab-9"])

    def test_live_theme_keeps_memory_card_and_selected_text(self) -> None:
        window = self.window
        window.set_view("recent_memory")
        card = window.findChild(ExpandableCard)
        card.set_expanded(True)
        value = card.findChild(QLabel, "fieldValue")
        value.setSelection(0, 2)
        selection = value.selectedText()
        self.assertTrue(selection)
        window.apply_theme("dark")
        self.app.processEvents()
        self.assertIs(window.findChild(ExpandableCard), card)
        self.assertTrue(card.details.isVisible())
        self.assertEqual(value.selectedText(), selection)

    def test_persona_opens_selected_route_without_chat(self) -> None:
        from unittest.mock import patch
        self.window.selected_gateway = {"id": "route /name"}
        with patch("rabiroute_tray.task_window.QDesktopServices.openUrl") as opened:
            self.window.set_view("persona")
            self.assertEqual(bytes(opened.call_args.args[0].toEncoded()).decode(), self.manager.manager_url + "/#/routes/route%20%2Fname/persona")
        self.assertEqual(self.window.active_view, "current")
        self.assertFalse(hasattr(self.window, "message_input"))
        self.assertEqual([key for key, _ in VIEW_LABELS], ["persona", "current", "plans", "recent_memory", "archived", "status"])

    def test_persona_shortcut_uses_latest_manager_and_route(self) -> None:
        from unittest.mock import patch
        self.window.manager = replace(self.manager, manager_url="http://localhost:43210")
        self.window.selected_gateway = {"id": "second-route"}
        with patch("rabiroute_tray.task_window.QDesktopServices.openUrl") as opened:
            self.window.view_buttons["persona"].click()
            self.assertEqual(opened.call_args.args[0].toString(), "http://localhost:43210/#/routes/second-route/persona")
        self.assertFalse(self.window.view_buttons["persona"].isChecked())
        self.assertTrue(self.window.view_buttons["current"].isChecked())

    def test_persona_shortcut_does_not_open_when_disconnected_or_route_missing(self) -> None:
        from unittest.mock import patch
        with patch("rabiroute_tray.task_window.QDesktopServices.openUrl") as opened:
            self.window.selected_gateway = None
            self.window.set_view("persona")
            self.window.selected_gateway = {"id": "route"}
            self.window.manager = replace(self.manager, connected=False)
            self.window.set_view("persona")
            opened.assert_not_called()

    def test_current_view_separates_plans_and_recent_memory(self) -> None:
        self.window.set_view("current")
        self.app.processEvents()
        titles = [label.text() for label in self.window.findChildren(QLabel, "sectionTitle")]
        self.assertEqual(titles, ["当前计划", "近期记忆"])

    def test_status_view_uses_read_only_status_table(self) -> None:
        self.window.set_view("status")
        self.app.processEvents()
        self.assertIsNotNone(self.window.findChild(QLabel, "statusTableHeader"))
        keys = [label.text() for label in self.window.findChildren(QLabel, "statusTableKey")]
        self.assertIn("Manager", keys)
        self.assertIn("Manager 地址", keys)
        self.assertIn("运行状态文件", keys)

    def test_status_view_consumes_controlled_plugin_status_and_settings(self) -> None:
        speech_card = DesktopPluginStatusCard(
            plugin_id="io.rabiroute.manager.speech",
            instance_id="manager:speech",
            contribution_id="speech-status",
            query_id="manager.speech-status",
            renderer_id="builtin.speech-status.v1",
            label="语音服务",
            order=20,
        )
        performance_card = DesktopPluginStatusCard(
            plugin_id="io.rabiroute.manager.performance",
            instance_id="manager:performance",
            contribution_id="performance-status",
            query_id="manager.performance-status",
            renderer_id="builtin.performance-status.v1",
            label="性能监控",
            order=30,
        )
        settings_section = DesktopPluginSettingsSection(
            plugin_id="io.rabiroute.manager.desktop",
            instance_id="manager:desktop",
            contribution_id="desktop-settings",
            renderer_id="builtin.desktop-settings.v1",
            schema_id="desktop.settings.v1",
            read_command_id="manager.desktop-settings.read",
            write_command_id="manager.desktop-settings.write",
            label="桌面设置",
            order=40,
        )
        catalog = DesktopPluginCatalog(
            schema_version=2,
            plugin_revision=1,
            contribution_revision=1,
            menu_items=(),
            status_cards=(speech_card, performance_card),
            settings_sections=(settings_section,),
        )
        surface_snapshot = DesktopPluginSurfaceSnapshot(
            catalog=catalog,
            statuses=(
                DesktopPluginStatusResult(
                    speech_card,
                    {"code": 0, "data": {"state": "online", "service": "RabiSpeech", "configuredUrl": "http://127.0.0.1:28090"}},
                ),
                DesktopPluginStatusResult(
                    performance_card,
                    {"code": 0, "data": {"enabled": True, "loaded": True, "retainedRecords": 12, "pendingRecords": 1}},
                ),
            ),
            settings=(
                DesktopPluginSettingsResult(
                    settings_section,
                    DesktopSettings(theme="dark", autostart=True, screenshot_enabled=True),
                ),
            ),
        )
        self.window._plugin_surface_snapshot = None
        self.window._plugin_surface_manager_url = ""
        self.window._plugin_manager_factory = lambda _url: _StaticPluginManager(surface_snapshot)

        self.window.set_view("status")
        deadline = time.perf_counter() + 1.0
        titles: list[str] = []
        while time.perf_counter() < deadline:
            self.app.processEvents()
            titles = [label.text() for label in self.window.findChildren(QLabel, "cardTitle")]
            if "语音服务" in titles:
                break
            time.sleep(0.01)

        self.assertIn("语音服务", titles)
        self.assertIn("性能监控", titles)
        self.assertIn("桌面设置", titles)
        settings_button = self.window.findChild(QPushButton, "pluginSettingsButton")
        self.assertIsNotNone(settings_button)
        self.assertEqual(settings_button.property("pluginContributionId"), "desktop-settings")

    def test_runtime_chip_exposes_semantic_status_tone(self) -> None:
        self.assertEqual(self.window.status_chip.property("statusTone"), "running")

    def test_plan_card_uses_manager_palette_for_accent_and_status_badge(self) -> None:
        plan = PlanItem(
            title="统一颜色",
            status="design-review-key",
            display_status="设计复核",
            display_tone="custom-review",
            display_accent="#ef6c52",
            display_background="#fff1ed",
            display_foreground="#b42318",
        )
        self.assertIn("border-left: 4px solid #ef6c52", _plan_card_palette_stylesheet(plan))
        status_stylesheet = _plan_status_palette_stylesheet(plan)
        self.assertIn("background: #fff1ed", status_stylesheet)
        self.assertIn("color: #b42318", status_stylesheet)

    def test_plan_status_without_manager_presentation_stays_unknown(self) -> None:
        plan = PlanItem(title="缺少Manager表现", status="")

        self.assertEqual(_plan_status_presentation(plan), ("状态信息不可用", "unknown"))

    def test_manager_badge_retains_semantics_when_dark_surface_replaces_light(self) -> None:
        from PySide6.QtGui import QPalette
        from rabiroute_tray.theme_colors import contrast

        plan = PlanItem(
            title="等待审批", status="owner", display_status="等待本人", display_tone="owner",
            display_background="#eaf8ef", display_foreground="#15803d",
        )
        card = ExpandableCard("计划", plan.title, [], "plan", [], status=plan.status, plan=plan)
        self.addCleanup(card.close)
        card.apply_theme("dark")
        card.ensurePolished()
        foreground = card.status_label.palette().color(QPalette.WindowText)
        background = card.status_label.palette().color(QPalette.Window)
        self.assertEqual(background.name(), "#1e3b2a")
        self.assertGreaterEqual(contrast(foreground, background), 4.5)
        self.assertEqual(card.status_label.property("statusTone"), "owner")
        self.assertEqual(card.status_label.text(), "标记状态：等待本人")

    def test_custom_plan_status_card_uses_manager_label_tone_and_palette(self) -> None:
        plan = PlanItem(
            title="等待目标包",
            status="package-candidate-key",
            display_status="候选包准备",
            display_tone="candidate-package",
            display_accent="#16a34a",
            display_background="#eaf8ef",
            display_foreground="#15803d",
        )
        card = ExpandableCard("计划", plan.title, [], "plan", [], status=plan.status, plan=plan)
        card.show()
        self.app.processEvents()

        self.assertEqual(card.status_label.text(), "标记状态：候选包准备")
        self.assertEqual(card.status_label.property("statusTone"), "candidate-package")
        self.assertIn("border-left: 4px solid #16a34a", card.styleSheet())
        self.assertIn("background: #eaf8ef", card.status_label.styleSheet())
        self.assertIn("color: #15803d", card.status_label.styleSheet())

    def test_plan_card_does_not_classify_the_status_key_locally(self) -> None:
        plan = PlanItem(
            title="内部等待条件",
            status="hold-for-owner-key",
            display_status="等待负责人",
            display_tone="owner-hold",
            display_accent="#ef6c52",
            display_background="#fff1ed",
            display_foreground="#b42318",
        )
        card = ExpandableCard("计划", plan.title, [], "plan", [], status=plan.status, plan=plan)
        card.show()
        self.app.processEvents()

        self.assertEqual(card.status_label.text(), "标记状态：等待负责人")
        self.assertEqual(card.status_label.property("statusTone"), "owner-hold")
        card.close()

    def test_overflow_menu_contains_actions_not_duplicate_views(self) -> None:
        self.window.set_actions([("角色目录", lambda: None, True)])
        menu_texts = [action.text() for action in self.window.more_menu.actions() if action.text()]
        self.assertIn("角色目录", menu_texts)
        self.assertIn("刷新", menu_texts)
        self.assertNotIn("近期记忆", menu_texts)
        self.assertNotIn("已归档", menu_texts)
        self.assertNotIn("诊断", menu_texts)

    def test_collapsed_keyword_summary_reveals_more_as_width_grows(self) -> None:
        panel = KeywordPanel(["Example", "Bug", "工会", "Guild", "编号1187", "messageId:12345"])
        narrow_text, narrow_count = panel._summary_for_width(150)
        wide_text, wide_count = panel._summary_for_width(1200)
        self.assertIn(KeywordPanel.OVERFLOW_INDICATOR, narrow_text)
        self.assertNotIn("+", narrow_text)
        self.assertGreater(wide_count, narrow_count)
        self.assertNotIn(KeywordPanel.OVERFLOW_INDICATOR, wide_text)

    def test_expanding_card_reveals_all_keywords_in_one_wrapped_line(self) -> None:
        card = ExpandableCard(
            "计划",
            "关键词展开测试",
            [("详情", "测试")],
            "plan",
            ["Example", "Bug", "工会", "Guild", "编号1187", "messageId:12345"],
        )
        card.resize(500, 240)
        card.show()
        self.app.processEvents()
        self.assertTrue(card.keywords_panel.summary_line.isVisible())
        self.assertFalse(card.keywords_panel.expanded_panel.isVisible())
        card.set_expanded(True)
        self.app.processEvents()
        self.assertFalse(card.keywords_panel.summary_line.isVisible())
        self.assertTrue(card.keywords_panel.expanded_panel.isVisible())
        self.assertTrue(card.keywords_panel.expanded_values.isVisible())
        for keyword in ["Example", "Bug", "工会", "Guild", "编号1187", "messageId:12345"]:
            self.assertIn(keyword, card.keywords_panel.expanded_values.text())
        card.close()

    def test_collapsed_plan_adds_current_step_as_third_summary_row(self) -> None:
        plan = PlanItem(
            title="折叠计划摘要测试",
            status="待审批",
            current_step_id="implementation",
            steps=[
                PlanStep("需求确认", "已完成", step_id="requirements"),
                PlanStep("实现界面", "进行中", step_id="implementation"),
            ],
        )
        card = ExpandableCard("计划", plan.title, [], "plan", ["界面", "计划"], status=plan.status, plan=plan)
        card.show()
        self.app.processEvents()

        self.assertTrue(card.current_step_line.isVisible())
        self.assertEqual(card.current_step_value.text(), "第 2 步 · 实现界面")
        self.assertTrue(card.keywords_panel.summary_line.isVisible())

        card.set_expanded(True)
        self.app.processEvents()
        self.assertFalse(card.current_step_line.isVisible())
        card.close()

    def test_collapsed_legacy_plan_uses_current_step_text(self) -> None:
        plan = PlanItem(title="旧计划", status="进行中", current_step="整理历史资料")
        card = ExpandableCard("计划", plan.title, [], "plan", [], status=plan.status, plan=plan)
        card.show()
        self.app.processEvents()

        self.assertEqual(card.current_step_value.text(), "整理历史资料")
        card.close()

    def test_expanded_plan_uses_structured_summary_and_real_step_progress(self) -> None:
        steps = [
            PlanStep("需求梳理", "已完成", completed_at="05-24 10:45"),
            PlanStep("竞品分析", "已完成", completed_at="05-24 11:20"),
            PlanStep("信息架构", "进行中"),
            PlanStep("线框图"),
            PlanStep("视觉规范"),
            PlanStep("页面实现"),
            PlanStep("联调验收"),
        ]
        plan = PlanItem(
            title="计划展开结构测试",
            status="等待 QA",
            current_step="信息架构",
            current_step_id="step-3",
            next_action="完成页面实现",
            steps=[
                PlanStep(step.title, step.status, step.detail, step.completed_at, f"step-{index}")
                for index, step in enumerate(steps, start=1)
            ],
        )
        card = ExpandableCard("计划", plan.title, [("类型", "ui")], "plan", [], status=plan.status, plan=plan)
        card.resize(720, 620)
        card.show()
        card.set_expanded(True)
        self.app.processEvents()

        summary_values = [label.text() for label in card.findChildren(QLabel, "planSummaryValue")]
        self.assertEqual(summary_values, [])
        current_callout = card.findChild(QLabel, "planCurrentStepCallout")
        self.assertIsNotNone(current_callout)
        self.assertEqual(current_callout.text(), "当前执行：第 3 步 · 信息架构")
        progress = card.findChild(QProgressBar, "planProgressBar")
        self.assertIsNotNone(progress)
        self.assertEqual(progress.value(), 2)
        self.assertEqual(progress.maximum(), 7)
        self.assertEqual(len(card.findChildren(QFrame, "planStepRow")), 7)
        current_rows = [
            row for row in card.findChildren(QFrame, "planStepRow") if row.property("stepTone") == "current"
        ]
        self.assertEqual(len(current_rows), 1)
        card.close()

    def test_blocked_plan_prioritizes_blocker_and_marks_current_step(self) -> None:
        blocker = "私人订阅尚未导入，VPN 未恢复。"
        plan = PlanItem(
            title="阻塞计划测试",
            status="待审批",
            display_status="待审批",
            display_tone="blocked",
            current_step_id="restore-vpn",
            next_action="重装应用",
            blocked_by="无法访问 Google Play",
            steps=[
                PlanStep("安装 Clash", "已完成", step_id="install-clash"),
                PlanStep("恢复 VPN", "进行中", step_id="restore-vpn", blocked_by=blocker),
                PlanStep("重装应用", step_id="reinstall"),
            ],
        )
        card = ExpandableCard("计划", plan.title, [], "plan", [], status=plan.status, plan=plan)
        card.resize(720, 520)
        card.show()
        card.set_expanded(True)
        self.app.processEvents()

        self.assertEqual(card.status_label.text(), "标记状态：待审批")
        self.assertEqual(card.status_label.property("statusTone"), "blocked")
        current_callout = card.findChild(QLabel, "planCurrentStepCallout")
        self.assertEqual(current_callout.text(), "当前阻塞：第 2 步 · 恢复 VPN")
        self.assertTrue(current_callout.property("blocked"))
        summary_labels = [label.text() for label in card.findChildren(QLabel, "planSummaryLabel")]
        summary_values = [label.text() for label in card.findChildren(QLabel, "planSummaryValue")]
        self.assertEqual(summary_labels, ["阻塞原因"])
        self.assertEqual(summary_values, [blocker])
        blocked_rows = [
            row for row in card.findChildren(QFrame, "planStepRow") if row.property("stepTone") == "blocked"
        ]
        self.assertEqual(len(blocked_rows), 1)
        self.assertEqual(blocked_rows[0].findChild(QLabel, "planStepState").text(), "已阻塞")
        self.assertNotIn("重装应用", summary_values)
        card.close()

    def test_running_plan_does_not_treat_waiting_text_as_a_blocker(self) -> None:
        plan = PlanItem(
            title="等待负责人回复",
            status="执行中",
            display_status="执行中",
            display_tone="running",
            current_step_id="ask-owner",
            blocked_by="负责人尚未确认",
            steps=[
                PlanStep(
                    "询问负责人并取得明确结果",
                    "进行中",
                    step_id="ask-owner",
                    blocked_by="负责人尚未确认",
                )
            ],
        )
        card = ExpandableCard("计划", plan.title, [], "plan", [], status=plan.status, plan=plan)
        card.show()
        card.set_expanded(True)
        self.app.processEvents()

        current_callout = card.findChild(QLabel, "planCurrentStepCallout")
        self.assertEqual(current_callout.text(), "当前执行：第 1 步 · 询问负责人并取得明确结果")
        self.assertFalse(current_callout.property("blocked"))
        blocked_rows = [row for row in card.findChildren(QFrame, "planStepRow") if row.property("stepTone") == "blocked"]
        self.assertEqual(blocked_rows, [])
        card.close()

    def test_waiting_qa_plan_uses_manager_status_badge(self) -> None:
        plan = PlanItem(
            title="等待 QA 的计划",
            status="等待 QA",
            display_status="等待 QA",
            display_tone="qa",
            current_step="修复已完成，等待 QA 真机结果",
            current_step_id="verify",
            steps=[
                PlanStep("实施修复", "已完成", step_id="implement"),
                PlanStep("等待QA完成验收", "进行中", step_id="verify"),
            ],
        )
        card = ExpandableCard("计划", plan.title, [], "plan", [], status=plan.status, plan=plan)
        card.show()
        self.app.processEvents()

        self.assertEqual(card.status_label.text(), "标记状态：等待 QA")
        self.assertEqual(card.status_label.property("statusTone"), "qa")
        card.close()

    def test_paused_plan_keeps_resume_step_without_blocked_presentation(self) -> None:
        plan = PlanItem(
            title="暂停计划测试",
            status="暂停",
            display_status="暂停",
            display_tone="paused",
            display_accent="#ef6c52",
            display_background="#fff1ed",
            display_foreground="#b42318",
            current_step_id="hold",
            blocked_by="用户要求暂时跳过",
            steps=[PlanStep("保留恢复位置", "进行中", step_id="hold", blocked_by="用户要求暂时跳过")],
        )
        card = ExpandableCard("计划", plan.title, [], "plan", [], status=plan.status, plan=plan)
        card.show()
        card.set_expanded(True)
        self.app.processEvents()

        self.assertEqual(card.status_label.text(), "标记状态：暂停")
        self.assertEqual(card.status_label.property("statusTone"), "paused")
        current_callout = card.findChild(QLabel, "planCurrentStepCallout")
        self.assertEqual(current_callout.text(), "当前执行：第 1 步 · 保留恢复位置")
        self.assertFalse(current_callout.property("blocked"))
        blocked_rows = [row for row in card.findChildren(QFrame, "planStepRow") if row.property("stepTone") == "blocked"]
        self.assertEqual(blocked_rows, [])
        card.close()

    def test_approval_plan_emits_feedback_and_preserves_draft_on_failure(self) -> None:
        plan = PlanItem(
            title="等待审批的计划",
            plan_id="plan-approval",
            status="进行中",
            approval_state="ready",
            approval_enabled=True,
            approval_label="审批执行合同",
            approval_helper="核对具体范围后审批。",
            approval_step_id="verify",
            approval_contract=PlanApprovalContract(
                request="批准更新验收逻辑。",
                reason="需要人工确认具体影响。",
                files=[PlanApprovalFileChange("src/example.ts", "modify", "更新验收逻辑。")],
                commands=[PlanApprovalCommand("npm test", "运行回归测试。", "只产生测试输出。")],
                validation=["确认测试通过。"],
                rollback=["失败时回退 src/example.ts。"],
                out_of_scope=["不提交、不推送。"],
            ),
            latest_approval_text="先补充验收截图。",
            latest_approval_at="2026-07-24 12:00",
            current_step_id="verify",
            steps=[PlanStep("等待 QA 验收", "进行中", step_id="verify")],
        )
        card = ExpandableCard("计划", plan.title, [], "plan", [], status=plan.status, plan=plan)
        emitted: list[tuple[str, str, str, str]] = []
        card.approval_requested.connect(lambda *args: emitted.append(tuple(str(value) for value in args)))
        card.show()
        card.set_expanded(True)
        self.app.processEvents()

        editor = card.findChild(QTextEdit, "planApprovalInput")
        submit = card.findChild(QPushButton, "planApprovalSubmit")
        self.assertIsNotNone(editor)
        self.assertIsNotNone(submit)
        contract_text = "\n".join(label.text() for label in card.findChildren(QLabel))
        self.assertIn("src/example.ts", contract_text)
        self.assertIn("npm test", contract_text)
        editor.setPlainText("建议覆盖旧存档回归。")
        submit.click()
        self.app.processEvents()
        self.assertEqual(emitted[0][0:2], ("plan-approval", "verify"))
        self.assertEqual(emitted[0][3], "建议覆盖旧存档回归。")

        approval_panel = card.plan_detail_panel.approval_panel
        approval_panel.set_pending(True)
        self.assertFalse(editor.isEnabled())
        approval_panel.complete(False, "通知 Agent 失败，可重试。", "warning")
        self.assertEqual(editor.toPlainText(), "建议覆盖旧存档回归。")
        submit.click()
        self.app.processEvents()
        self.assertEqual(emitted[1][2], emitted[0][2], "uncertain retry must reuse the feedback id")
        approval_panel.complete(False, "仍可重试。", "warning")
        editor.setPlainText("建议先补一条不同的回归。")
        submit.click()
        self.app.processEvents()
        self.assertEqual(len(emitted), 2, "a changed payload must not bypass the pending operation")
        self.assertIn("已有一笔尚未确认", approval_panel.notice.text())
        approval_panel.complete(False, "服务端明确拒绝旧版本。", "warning", retire=True)
        submit.click()
        self.app.processEvents()
        self.assertNotEqual(emitted[2][2], emitted[0][2], "a retired operation permits a new payload")
        approval_panel.complete(True, "已提交。", "success")
        self.assertEqual(editor.toPlainText(), "")
        card.close()

    def test_plan_feedback_retry_keeps_id_across_panel_rerender_but_not_across_roles(self) -> None:
        plan = PlanItem(
            title="等待审批",
            plan_id="plan-rerender",
            approval_state="ready",
            approval_enabled=True,
            approval_step_id="verify",
        )

        feedback_ledger = PlanFeedbackLedger()

        def submit_from(role_id: str) -> tuple[str, ExpandableCard]:
            card = ExpandableCard(
                "计划",
                plan.title,
                [],
                "plan",
                [],
                plan=plan,
                role_id=role_id,
                feedback_ledger=feedback_ledger,
            )
            emitted: list[tuple[str, str, str, str]] = []
            card.approval_requested.connect(lambda *args: emitted.append(tuple(str(value) for value in args)))
            card.show()
            card.set_expanded(True)
            editor = card.findChild(QTextEdit, "planApprovalInput")
            editor.setPlainText("保持同一审批建议。")
            card.findChild(QPushButton, "planApprovalSubmit").click()
            self.app.processEvents()
            return emitted[0][2], card

        first_id, first = submit_from("YeYu")
        first.plan_detail_panel.approval_panel.complete(False, "版本冲突，刷新。", "warning")
        first.close()
        retry_id, retry = submit_from("YeYu")
        other_role_id, other = submit_from("Rabi")

        self.assertEqual(retry_id, first_id)
        self.assertNotEqual(other_role_id, first_id)
        retry.close()
        other.close()

    def test_plan_feedback_retry_survives_tray_restart_and_definitive_conflict_retires_it(self) -> None:
        plan = PlanItem(
            title="等待审批",
            plan_id="plan-durable-retry",
            approval_state="ready",
            approval_enabled=True,
            approval_step_id="verify",
        )

        with tempfile.TemporaryDirectory() as temp_dir:
            ledger_path = Path(temp_dir) / "pending-plan-feedback.json"

            def submit_from_new_generation() -> tuple[str, ExpandableCard]:
                card = ExpandableCard(
                    "计划",
                    plan.title,
                    [],
                    "plan",
                    [],
                    plan=plan,
                    role_id="YeYu",
                    feedback_ledger=PlanFeedbackLedger(ledger_path),
                )
                emitted: list[tuple[str, str, str, str]] = []
                card.approval_requested.connect(lambda *args: emitted.append(tuple(str(value) for value in args)))
                card.show()
                card.set_expanded(True)
                card.findChild(QTextEdit, "planApprovalInput").setPlainText("保持同一审批建议。")
                card.findChild(QPushButton, "planApprovalSubmit").click()
                self.app.processEvents()
                return emitted[0][2], card

            first_id, first = submit_from_new_generation()
            first.plan_detail_panel.approval_panel.complete(False, "响应丢失，保留重试。", "warning")
            first.close()

            retry_id, retry = submit_from_new_generation()
            self.assertEqual(retry_id, first_id)
            retry.plan_detail_panel.approval_panel.complete(
                False,
                "服务端明确拒绝旧版本。",
                "warning",
                retire=True,
            )
            retry.close()

            after_conflict_id, after_conflict = submit_from_new_generation()
            self.assertNotEqual(after_conflict_id, first_id)
            after_conflict.close()

    def test_incomplete_approval_contract_disables_approval_until_materials_are_complete(self) -> None:
        plan = PlanItem(
            title="审批信息不完整",
            plan_id="plan-incomplete",
            status="进行中",
            approval_state="incomplete",
            approval_enabled=False,
            approval_label="审批资料不完整 / 禁止审批",
            approval_helper="补齐前禁止提交审批决定。",
            approval_step_id="approve",
            approval_missing=("request", "affectedActions", "rollback"),
            current_step_id="approve",
            steps=[PlanStep("等待审批", "进行中", step_id="approve")],
        )
        card = ExpandableCard("计划", plan.title, [], "plan", [], status=plan.status, plan=plan)
        emitted: list[tuple[str, str, str, str]] = []
        card.approval_requested.connect(lambda *args: emitted.append(tuple(str(value) for value in args)))
        card.show()
        card.set_expanded(True)
        self.app.processEvents()

        missing = card.findChild(QLabel, "planApprovalMissing")
        editor = card.findChild(QTextEdit, "planApprovalInput")
        submit = card.findChild(QPushButton, "planApprovalSubmit")
        self.assertIsNotNone(missing)
        self.assertIn("批准事项", missing.text())
        self.assertIn("禁止审批", missing.text())
        self.assertTrue(submit.isVisible())
        self.assertFalse(editor.isEnabled())
        self.assertFalse(submit.isEnabled())
        self.assertEqual(emitted, [])
        card.close()

    def test_future_qa_step_does_not_change_running_status_badge(self) -> None:
        plan = PlanItem(
            title="仍在开发的计划",
            status="进行中",
            display_status="进行中",
            display_tone="running",
            current_step="正在实现已批准方案",
            current_step_id="implement",
            steps=[
                PlanStep("实施修复", "进行中", step_id="implement"),
                PlanStep("等待QA完成验收", "未开始", step_id="verify"),
            ],
        )
        card = ExpandableCard("计划", plan.title, [], "plan", [], status=plan.status, plan=plan)
        card.show()
        self.app.processEvents()

        self.assertEqual(card.status_label.text(), "标记状态：进行中")
        self.assertEqual(card.status_label.property("statusTone"), "running")
        card.close()

    def test_plan_metadata_keeps_primary_fields_compact_and_secondary_fields_collapsed(self) -> None:
        plan = PlanItem(title="资料折叠测试")
        card = ExpandableCard(
            "计划",
            plan.title,
            [("优先级", "中"), ("类型", "需人工接管"), ("来源", "每日拆分"), ("文件", "C:/plan.json")],
            "plan",
            [],
            status=plan.status,
            plan=plan,
        )
        card.show()
        card.set_expanded(True)
        self.app.processEvents()

        summary = card.findChild(QLabel, "planMetadataSummary")
        details = card.findChild(QFrame, "planMetadataDetails")
        toggle = card.findChild(QPushButton, "planMetadataToggle")
        self.assertIn("优先级：中", summary.text())
        self.assertFalse(details.isVisible())
        toggle.click()
        self.app.processEvents()
        self.assertTrue(details.isVisible())
        self.assertEqual(toggle.text(), "收起计划资料")
        card.close()


if __name__ == "__main__":
    unittest.main()
