from __future__ import annotations

import os
import sys
import tempfile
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
from rabiroute_tray.plan_feedback_ledger import PlanFeedbackLedger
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

    def test_theme_refresh_keeps_pending_feedback_receipt_and_uncertain_retry(self) -> None:
        window = self.window
        _, approval = self._open_approval()
        requests = []
        window.plan_feedback_requested.connect(lambda *args: requests.append(args))
        approval.input.setPlainText("补充回归。")
        approval.submit_button.click()
        window.set_plan_feedback_pending("theme", True)
        for name in ("light", "light", "dark"):
            window.apply_theme(name)
            self.app.processEvents()
            active = window._plan_approval_panels["theme"]
            self.assertFalse(active.input.isEnabled())
            self.assertFalse(active.submit_button.isEnabled())
            self.assertEqual(active.notice.property("noticeTone"), "pending")
            self.assertEqual(active.feedback_id, requests[0][2])
        window.complete_plan_feedback("theme", False, "等待回执", "warning")
        window.apply_theme("light")
        self.assertEqual(approval.input.toPlainText(), "补充回归。")
        approval.submit_button.click()
        self.assertEqual(requests[1], requests[0])
        window.set_plan_feedback_pending("theme", True)
        window.apply_theme("dark")
        window.complete_plan_feedback("theme", True, "已完成")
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
