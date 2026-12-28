from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from urllib.parse import quote

from shiboken6 import isValid
from PySide6.QtCore import QPoint, Qt, QTimer, QUrl, Signal
from PySide6.QtGui import QColor, QDesktopServices, QFont, QIcon, QKeyEvent, QMouseEvent, QPixmap
from PySide6.QtWidgets import (
    QApplication,
    QFrame,
    QGridLayout,
    QHBoxLayout,
    QLabel,
    QLineEdit,
    QMenu,
    QProgressBar,
    QPushButton,
    QScrollArea,
    QSizePolicy,
    QStyle,
    QTextEdit,
    QVBoxLayout,
    QWidget,
)

from .manager_client import (
    DesktopPluginSettingsResult,
    DesktopPluginStatusResult,
    DesktopPluginSurfaceSnapshot,
    ManagerSnapshot,
)
from .desktop_models import ContextEntry, PlanItem, PlanSnapshot, PlanStep, RoleContextSnapshot
from .display_helpers import route_enabled_label, route_running_label, route_state, route_status_label, route_subtitle, route_title
from .plugin_catalog import (
    DesktopExtensionRegistry,
    DesktopPluginSettingsSection,
    create_builtin_desktop_extension_registry,
)
from .plan_feedback_ledger import PlanFeedbackLedger, PlanFeedbackLedgerError, UnverifiedPlanFeedback, feedback_signature
from .qt_async import QtAsyncTask, start_qt_task
from .theme import apply_rabi_menu_theme, normalize_theme, rabi_scrollbar_stylesheet, theme_stylesheet
from .theme_colors import readable
from .themes import theme_definition


VIEW_LABELS = (
    ("persona", "角色配置"),
    ("current", "当前"),
    ("plans", "计划"),
    ("recent_memory", "近期记忆"),
    ("archived", "已归档"),
    ("status", "诊断"),
)

PLAN_PRIORITY_LABELS = {"low": "低", "medium": "中", "high": "高"}
PLAN_KIND_LABELS = {"human-gate": "需人工接管"}

PLAN_STEP_DONE_STATUSES = {"已完成", "完成", "done", "completed"}
PLAN_STEP_CURRENT_STATUSES = {"进行中", "当前", "current", "in_progress", "in-progress"}


class ClickableHeader(QFrame):
    clicked = Signal()

    def __init__(self, accessible_name: str) -> None:
        super().__init__()
        self._accessible_base_name = accessible_name
        self.setObjectName("cardHeader")
        self.setAccessibleName(accessible_name)
        self.setCursor(Qt.PointingHandCursor)
        self.setFocusPolicy(Qt.StrongFocus)

    def set_action_word(self, action_word: str) -> None:
        self.setAccessibleName(self._accessible_base_name.replace("展开或折叠", action_word))

    def mousePressEvent(self, event: QMouseEvent) -> None:
        if event.button() == Qt.LeftButton:
            event.accept()
            return
        super().mousePressEvent(event)

    def mouseReleaseEvent(self, event: QMouseEvent) -> None:
        if event.button() == Qt.LeftButton and self.rect().contains(event.position().toPoint()):
            self.clicked.emit()
            event.accept()
            return
        super().mouseReleaseEvent(event)

    def keyPressEvent(self, event: QKeyEvent) -> None:
        if event.key() in (Qt.Key_Return, Qt.Key_Enter, Qt.Key_Space):
            self.clicked.emit()
            event.accept()
            return
        super().keyPressEvent(event)


class KeywordPanel(QFrame):
    OVERFLOW_INDICATOR = "……"

    def __init__(self, keywords: list[str]) -> None:
        super().__init__()
        self.setObjectName("keywordPanel")
        self.setSizePolicy(QSizePolicy.Expanding, QSizePolicy.Maximum)
        self._keywords = [keyword for keyword in keywords if keyword.strip()]
        self._expanded = False
        self.visible_keyword_count = 0

        self.summary_line = QFrame()
        self.summary_line.setObjectName("keywordSummaryLine")
        summary_layout = QHBoxLayout()
        summary_layout.setContentsMargins(20, 0, 0, 0)
        summary_layout.setSpacing(7)
        summary_label = QLabel("触发关键字")
        summary_label.setObjectName("keywordLabel")
        self.summary_label = QLabel()
        self.summary_label.setObjectName("keywordSummary")
        self.summary_label.setMinimumWidth(0)
        self.summary_label.setSizePolicy(QSizePolicy.Ignored, QSizePolicy.Fixed)
        self.summary_label.setToolTip("、".join(self._keywords) if self._keywords else "未配置")
        summary_layout.addWidget(summary_label, 0, Qt.AlignVCenter)
        summary_layout.addWidget(self.summary_label, 1, Qt.AlignVCenter)
        self.summary_line.setLayout(summary_layout)

        self.expanded_panel = QFrame()
        self.expanded_panel.setObjectName("keywordExpandedPanel")
        self.expanded_panel.setSizePolicy(QSizePolicy.Expanding, QSizePolicy.Maximum)
        expanded_layout = QGridLayout()
        expanded_layout.setContentsMargins(20, 0, 0, 0)
        expanded_layout.setHorizontalSpacing(7)
        expanded_layout.setVerticalSpacing(0)
        expanded_label = QLabel("触发关键字")
        expanded_label.setObjectName("keywordLabel")
        expanded_layout.addWidget(expanded_label, 0, 0, Qt.AlignTop)
        self.expanded_values = QLabel("  ·  ".join(self._keywords) if self._keywords else "未配置")
        self.expanded_values.setObjectName("keywordExpandedValues")
        self.expanded_values.setProperty("empty", not self._keywords)
        self.expanded_values.setWordWrap(True)
        self.expanded_values.setSizePolicy(QSizePolicy.Expanding, QSizePolicy.Maximum)
        self.expanded_values.setTextInteractionFlags(Qt.TextSelectableByMouse)
        expanded_layout.addWidget(self.expanded_values, 0, 1, Qt.AlignTop)
        expanded_layout.setColumnStretch(1, 1)
        self.expanded_panel.setLayout(expanded_layout)

        layout = QVBoxLayout()
        layout.setContentsMargins(0, 0, 0, 0)
        layout.setSpacing(0)
        layout.addWidget(self.summary_line)
        layout.addWidget(self.expanded_panel)
        self.setLayout(layout)
        self.set_expanded(False)

    def set_expanded(self, expanded: bool) -> None:
        self._expanded = expanded
        self.summary_line.setVisible(not expanded)
        self.expanded_panel.setVisible(expanded)
        if not expanded:
            QTimer.singleShot(0, self._refresh_summary)

    def resizeEvent(self, event) -> None:
        super().resizeEvent(event)
        if not self._expanded:
            QTimer.singleShot(0, self._refresh_summary)

    def showEvent(self, event) -> None:
        super().showEvent(event)
        if not self._expanded:
            QTimer.singleShot(0, self._refresh_summary)

    def _refresh_summary(self) -> None:
        # A zero-delay refresh can still be queued while its parent card is
        # closing. PySide may have deleted the wrapped QLabel by then, so treat
        # that lifecycle edge as a cancelled refresh instead of surfacing an
        # asynchronous RuntimeError during shutdown or tests.
        try:
            width = self.summary_label.width()
        except RuntimeError:
            return
        text, visible_count = self._summary_for_width(width)
        self.visible_keyword_count = visible_count
        self.summary_label.setText(text)

    def _summary_for_width(self, width: int) -> tuple[str, int]:
        if not self._keywords:
            return "未配置", 0
        separator = "  ·  "
        metrics = self.summary_label.fontMetrics()
        for visible_count in range(len(self._keywords), -1, -1):
            visible = separator.join(self._keywords[:visible_count])
            hidden_count = len(self._keywords) - visible_count
            suffix = self.OVERFLOW_INDICATOR if hidden_count else ""
            candidate = separator.join(part for part in (visible, suffix) if part)
            if metrics.horizontalAdvance(candidate) <= max(0, width):
                return candidate, visible_count
        return self.OVERFLOW_INDICATOR, 0


class PlanMetadataPanel(QFrame):
    PRIMARY_KEYS = ("优先级", "类型", "项目", "截止时间", "更新时间")

    def __init__(self, fields: list[tuple[str, str]]) -> None:
        super().__init__()
        self.setObjectName("planMetadataPanel")
        self.setSizePolicy(QSizePolicy.Expanding, QSizePolicy.Maximum)
        layout = QVBoxLayout()
        layout.setContentsMargins(0, 1, 0, 0)
        layout.setSpacing(6)

        primary = [(key, value) for key, value in fields if key in self.PRIMARY_KEYS]
        secondary = [(key, value) for key, value in fields if key not in self.PRIMARY_KEYS]
        if primary:
            summary = QLabel("  ·  ".join(f"{key}：{value}" for key, value in primary))
            summary.setObjectName("planMetadataSummary")
            summary.setMinimumWidth(0)
            summary.setSizePolicy(QSizePolicy.Ignored, QSizePolicy.Maximum)
            summary.setMaximumHeight(44)
            summary.setWordWrap(True)
            summary.setTextInteractionFlags(Qt.TextSelectableByMouse)
            layout.addWidget(summary)

        self.details = QFrame()
        self.details.setObjectName("planMetadataDetails")
        details_layout = QGridLayout()
        details_layout.setContentsMargins(0, 0, 0, 0)
        details_layout.setHorizontalSpacing(12)
        details_layout.setVerticalSpacing(6)
        for index, (key, value) in enumerate(secondary):
            details_layout.addWidget(self._metadata_widget(key, value), index // 2, index % 2)
        details_layout.setColumnStretch(0, 1)
        details_layout.setColumnStretch(1, 1)
        self.details.setLayout(details_layout)
        self.details.setVisible(False)

        if secondary:
            self.toggle_button = QPushButton("查看计划资料")
            self.toggle_button.setObjectName("planMetadataToggle")
            self.toggle_button.setCheckable(True)
            self.toggle_button.setAccessibleName("查看或收起计划资料")
            self.toggle_button.toggled.connect(self._set_details_visible)
            layout.addWidget(self.toggle_button)
            layout.addWidget(self.details)
        else:
            self.toggle_button = None
        self.setLayout(layout)

    def _set_details_visible(self, visible: bool) -> None:
        self.details.setVisible(visible)
        if self.toggle_button is not None:
            self.toggle_button.setText("收起计划资料" if visible else "查看计划资料")

    def _metadata_widget(self, key: str, value: str) -> QFrame:
        row = QFrame()
        row.setObjectName("planMetadataItem")
        row_layout = QVBoxLayout()
        row_layout.setContentsMargins(0, 0, 0, 0)
        row_layout.setSpacing(2)
        key_label = QLabel(key)
        key_label.setObjectName("fieldKey")
        value_label = QLabel(value)
        value_label.setObjectName("fieldValue")
        value_label.setWordWrap(True)
        value_label.setTextInteractionFlags(Qt.TextSelectableByMouse)
        row_layout.addWidget(key_label)
        row_layout.addWidget(value_label)
        row.setLayout(row_layout)
        return row


class PlanDetailPanel(QFrame):
    approval_requested = Signal(str, str, str, str)

    def __init__(
        self,
        plan: PlanItem,
        metadata_fields: list[tuple[str, str]],
        role_id: str = "",
        feedback_ledger: PlanFeedbackLedger | None = None,
    ) -> None:
        super().__init__()
        self.setObjectName("planDetailPanel")
        self.setSizePolicy(QSizePolicy.Expanding, QSizePolicy.Maximum)
        self.plan = plan

        layout = QVBoxLayout()
        layout.setContentsMargins(0, 0, 0, 0)
        layout.setSpacing(10)

        if plan.steps:
            layout.addWidget(self._progress_panel())
            blocker = _plan_blocker(plan)
            if blocker:
                layout.addWidget(self._summary_block("阻塞原因", blocker, "blocked"))
        else:
            layout.addWidget(
                self._summary_block(
                    "计划尚未拆分步骤",
                    "这条旧计划没有 steps 数据，无法展示全部步骤和准确执行位置。",
                    "warning",
                )
            )
            legacy_summary = QFrame()
            legacy_summary.setObjectName("planActionSummary")
            legacy_layout = QGridLayout()
            legacy_layout.setContentsMargins(0, 0, 0, 0)
            legacy_layout.setHorizontalSpacing(10)
            legacy_layout.setVerticalSpacing(8)
            legacy_layout.addWidget(
                self._summary_block("●  旧版当前进展", plan.current_step or "暂未填写当前进展", "current"), 0, 0
            )
            legacy_blocker = _plan_blocker(plan)
            legacy_layout.addWidget(
                self._summary_block("阻塞原因", legacy_blocker, "blocked")
                if legacy_blocker
                else self._summary_block("→  下一步行动", plan.next_action or "暂未填写下一步行动", "next"),
                0,
                1,
            )
            legacy_layout.setColumnStretch(0, 1)
            legacy_layout.setColumnStretch(1, 1)
            legacy_summary.setLayout(legacy_layout)
            layout.addWidget(legacy_summary)

        if metadata_fields:
            layout.addWidget(PlanMetadataPanel(metadata_fields))

        self.approval_panel = (
            PlanApprovalPanel(plan, role_id, feedback_ledger) if plan.approval_state != "none" else None
        )
        if self.approval_panel is not None:
            self.approval_panel.submit_requested.connect(self.approval_requested.emit)
            layout.addWidget(self.approval_panel)

        self.setLayout(layout)

    def _summary_block(self, label: str, value: str, tone: str) -> QFrame:
        block = QFrame()
        block.setObjectName("planSummaryBlock")
        block.setProperty("summaryTone", tone)
        block.setSizePolicy(QSizePolicy.Expanding, QSizePolicy.Maximum)
        block_layout = QVBoxLayout()
        block_layout.setContentsMargins(11, 10, 11, 10)
        block_layout.setSpacing(5)
        label_widget = QLabel(label)
        label_widget.setObjectName("planSummaryLabel")
        label_widget.setProperty("summaryTone", tone)
        value_widget = QLabel(value)
        value_widget.setObjectName("planSummaryValue")
        value_widget.setMinimumWidth(0)
        value_widget.setSizePolicy(QSizePolicy.Ignored, QSizePolicy.Maximum)
        value_widget.setWordWrap(True)
        value_widget.setTextInteractionFlags(Qt.TextSelectableByMouse)
        block_layout.addWidget(label_widget)
        block_layout.addWidget(value_widget)
        block.setLayout(block_layout)
        return block

    def _progress_panel(self) -> QFrame:
        panel = QFrame()
        panel.setObjectName("planProgressPanel")
        panel_layout = QVBoxLayout()
        panel_layout.setContentsMargins(0, 2, 0, 0)
        panel_layout.setSpacing(7)

        completed_count = sum(1 for step in self.plan.steps if _plan_step_tone(step) == "done")
        total_count = len(self.plan.steps)
        percentage = round(completed_count * 100 / total_count) if total_count else 0

        current_index, current_step = self._current_step()
        blocker = _plan_blocker(self.plan)
        current_text = (
            f"当前阻塞：第 {current_index} 步 · {current_step.title}"
            if current_step is not None and blocker
            else f"当前执行：第 {current_index} 步 · {current_step.title}"
            if current_step is not None
            else "当前没有正在执行的步骤"
        )
        current_callout = QLabel(current_text)
        current_callout.setObjectName("planCurrentStepCallout")
        current_callout.setProperty("hasCurrentStep", current_step is not None)
        current_callout.setProperty("blocked", bool(blocker))
        current_callout.setWordWrap(True)
        current_callout.setAccessibleName(current_text)
        panel_layout.addWidget(current_callout)

        heading_row = QHBoxLayout()
        heading_row.setContentsMargins(0, 0, 0, 0)
        heading = QLabel(f"全部步骤（已完成 {completed_count} / {total_count}）")
        heading.setObjectName("planProgressTitle")
        percentage_label = QLabel(f"{percentage}%")
        percentage_label.setObjectName("planProgressPercent")
        heading_row.addWidget(heading)
        heading_row.addStretch(1)
        heading_row.addWidget(percentage_label)
        panel_layout.addLayout(heading_row)

        progress = QProgressBar()
        progress.setObjectName("planProgressBar")
        progress.setRange(0, max(1, total_count))
        progress.setValue(completed_count)
        progress.setTextVisible(False)
        progress.setFixedHeight(8)
        panel_layout.addWidget(progress)

        self.steps_container = QFrame()
        self.steps_container.setObjectName("planStepsContainer")
        self.steps_layout = QVBoxLayout()
        self.steps_layout.setContentsMargins(0, 2, 0, 0)
        self.steps_layout.setSpacing(3)
        self.steps_container.setLayout(self.steps_layout)
        panel_layout.addWidget(self.steps_container)

        panel.setLayout(panel_layout)
        self._render_steps()
        return panel

    def _current_step(self) -> tuple[int, PlanStep | None]:
        return _plan_current_step(self.plan)

    def _render_steps(self) -> None:
        while self.steps_layout.count():
            item = self.steps_layout.takeAt(0)
            widget = item.widget()
            if widget is not None:
                widget.setParent(None)
                widget.deleteLater()
        for index, step in enumerate(self.plan.steps, start=1):
            self.steps_layout.addWidget(self._step_widget(index, step))

    def _step_widget(self, index: int, step: PlanStep) -> QFrame:
        tone = _plan_step_tone(step, self.plan.current_step_id)
        step_blocker = (
            step.blocked_by or self.plan.blocked_by
            if tone == "current" and self.plan.display_tone == "blocked"
            else ""
        )
        display_tone = "blocked" if tone == "current" and step_blocker else tone
        row = QFrame()
        row.setObjectName("planStepRow")
        row.setProperty("stepTone", display_tone)
        row_layout = QHBoxLayout()
        row_layout.setContentsMargins(2, 4, 2, 4)
        row_layout.setSpacing(8)

        marker = QLabel("✓" if tone == "done" else "!" if display_tone == "blocked" else "●" if tone == "current" else "○")
        marker.setObjectName("planStepMarker")
        marker.setProperty("stepTone", display_tone)
        marker.setFont(QFont("Segoe UI Symbol", 11))
        marker.setFixedWidth(18)
        marker.setAlignment(Qt.AlignCenter)

        text_block = QFrame()
        text_block.setObjectName("planStepTextBlock")
        text_layout = QVBoxLayout()
        text_layout.setContentsMargins(0, 0, 0, 0)
        text_layout.setSpacing(2)
        title = QLabel(f"{index}. {step.title}")
        title.setObjectName("planStepTitle")
        title.setWordWrap(True)
        text_layout.addWidget(title)
        step_detail = step.detail
        if tone == "current" and not step_detail and self.plan.current_step and self.plan.current_step != step.title:
            step_detail = self.plan.current_step
        if step_detail:
            detail = QLabel(step_detail)
            detail.setObjectName("planStepDetail")
            detail.setWordWrap(True)
            text_layout.addWidget(detail)
        if step.waiting_for:
            waiting = QLabel(f"等待：{step.waiting_for}")
            waiting.setObjectName("planStepWaiting")
            waiting.setWordWrap(True)
            text_layout.addWidget(waiting)
        text_block.setLayout(text_layout)

        state_text = step.completed_at or (
            "已完成" if tone == "done" else "已阻塞" if display_tone == "blocked" else "当前执行" if tone == "current" else "待开始"
        )
        state = QLabel(state_text)
        state.setObjectName("planStepState")
        state.setProperty("stepTone", display_tone)
        state.setAlignment(Qt.AlignRight | Qt.AlignTop)

        row_layout.addWidget(marker, 0, Qt.AlignTop)
        row_layout.addWidget(text_block, 1)
        row_layout.addWidget(state, 0, Qt.AlignTop)
        row.setLayout(row_layout)
        row.setAccessibleName(f"第 {index} 步，{step.title}，{state_text}")
        return row

@dataclass
class _PlanSubmission:
    gateway_id: str
    plan: PlanItem
    signature: str
    feedback_id: str
    text: str
    pending: bool = True
    message: str = ""
    tone: str = ""
    cleanup: Callable[[], None] | None = None

    def matches(self, editor: PlanApprovalPanel) -> bool:
        return (
            self.gateway_id == editor.gateway_id
            and self.plan.plan_id == editor.plan.plan_id
            and self.plan.approval_step_id == editor.plan.approval_step_id
            and self.plan.approval_contract == editor.plan.approval_contract
        )


class PlanApprovalPanel(QFrame):
    submit_requested = Signal(str, str, str, str)

    def __init__(
        self,
        plan: PlanItem,
        role_id: str = "",
        feedback_ledger: PlanFeedbackLedger | None = None,
    ) -> None:
        super().__init__()
        self.plan = plan
        self.gateway_id = ""
        self.prepare_feedback: Callable[[PlanApprovalPanel, str, str], None] | None = None
        self.retry_cleanup: Callable[[], None] | None = None
        self.target_current: Callable[[], bool] | None = None
        self.feedback_scope = f"{role_id}\0{plan.plan_id}"
        self.feedback_ledger = feedback_ledger or PlanFeedbackLedger()
        self.feedback_id = ""
        self.feedback_signature = ""
        self.setObjectName("planApprovalPanel")
        self.setSizePolicy(QSizePolicy.Expanding, QSizePolicy.Maximum)

        layout = QVBoxLayout()
        layout.setContentsMargins(12, 12, 12, 12)
        layout.setSpacing(8)

        heading_row = QHBoxLayout()
        heading = QLabel(plan.approval_label or "审批建议")
        heading.setObjectName("planApprovalTitle")
        heading_row.addWidget(heading)
        heading_row.addStretch(1)
        source = QLabel("可审批" if plan.approval_enabled else "审批资料不完整 / 禁止审批")
        source.setObjectName("planApprovalSource")
        source.setProperty("approvalState", plan.approval_state)
        heading_row.addWidget(source)
        layout.addLayout(heading_row)

        helper = QLabel(plan.approval_helper or "意见会由 Rabi Manager 记录并交给 Agent；提交本身不会直接推进计划。")
        helper.setObjectName("planApprovalHelper")
        helper.setWordWrap(True)
        layout.addWidget(helper)

        if plan.approval_missing:
            missing_labels = {
                "approver": "审批人 / 责任人",
                "request": "批准事项",
                "recommendation": "推荐方案",
                "alternatives": "必要备选",
                "reason": "审批原因",
                "affectedActions": "文件、命令或外部变更",
                "validation": "验证方式",
                "rollback": "回退方案",
                "outOfScope": "明确不在范围内的内容",
                "requestedAt": "最近审批请求时间",
                "source": "来源消息或 Feedback ID",
                "responseStatus": "当前回执状态",
            }
            missing = QLabel("审批资料不完整，禁止审批。请 Agent 补充：" + "、".join(missing_labels.get(item, item) for item in plan.approval_missing))
            missing.setObjectName("planApprovalMissing")
            missing.setWordWrap(True)
            layout.addWidget(missing)

        contract = plan.approval_contract
        if contract is not None:
            contract_frame = QFrame()
            contract_frame.setObjectName("planApprovalContract")
            contract_layout = QVBoxLayout()
            contract_layout.setContentsMargins(10, 10, 10, 10)
            contract_layout.setSpacing(8)
            request_label = QLabel("申请批准")
            request_label.setObjectName("planApprovalContractHeading")
            request = QLabel(contract.request or "未填写")
            request.setObjectName("planApprovalContractRequest")
            request.setWordWrap(True)
            request.setTextInteractionFlags(Qt.TextSelectableByMouse)
            reason = QLabel(contract.reason or "未填写审批原因")
            reason.setObjectName("planApprovalContractReason")
            reason.setWordWrap(True)
            reason.setTextInteractionFlags(Qt.TextSelectableByMouse)
            contract_layout.addWidget(request_label)
            contract_layout.addWidget(request)
            contract_layout.addWidget(reason)

            action_labels = {"create": "新建", "modify": "修改", "delete": "删除", "move": "移动"}
            if contract.files:
                rows = [
                    f"{action_labels.get(item.action, item.action)} {item.path}\n{item.change}"
                    + (f"\n目标：{item.destination}" if item.destination else "")
                    for item in contract.files
                ]
                self._add_contract_section(contract_layout, "文件改动", rows, code=True)
            if contract.commands:
                rows = [
                    f"{item.command}\n用途：{item.purpose}"
                    + (f"\n预期影响：{item.expected_effect}" if item.expected_effect else "")
                    for item in contract.commands
                ]
                self._add_contract_section(contract_layout, "执行命令", rows, code=True)
            if contract.changes:
                rows = [
                    f"{item.target}\n{item.change}"
                    + (f"\n影响：{item.impact}" if item.impact else "")
                    for item in contract.changes
                ]
                self._add_contract_section(contract_layout, "配置、数据或外部环境变更", rows)
            self._add_contract_section(contract_layout, "批准后如何验证", contract.validation)
            self._add_contract_section(contract_layout, "失败时如何回退", contract.rollback)
            self._add_contract_section(contract_layout, "明确不在本次范围", contract.out_of_scope)
            contract_frame.setLayout(contract_layout)
            layout.addWidget(contract_frame)

        if plan.latest_approval_text:
            latest = QFrame()
            latest.setObjectName("planApprovalLatest")
            latest_layout = QVBoxLayout()
            latest_layout.setContentsMargins(9, 8, 9, 8)
            latest_layout.setSpacing(3)
            latest_label = QLabel(f"最近记录 · {plan.latest_approval_at or '未记录时间'}")
            latest_label.setObjectName("planApprovalLatestLabel")
            latest_text = QLabel(plan.latest_approval_text)
            latest_text.setObjectName("planApprovalLatestText")
            latest_text.setWordWrap(True)
            latest_text.setTextInteractionFlags(Qt.TextSelectableByMouse)
            latest_layout.addWidget(latest_label)
            latest_layout.addWidget(latest_text)
            latest.setLayout(latest_layout)
            layout.addWidget(latest)

        input_label = QLabel("审批建议")
        input_label.setObjectName("planApprovalInputLabel")
        layout.addWidget(input_label)
        self.input = QTextEdit()
        self.input.setObjectName("planApprovalInput")
        self.input.setAcceptRichText(False)
        self.input.setPlaceholderText("例如：建议先补充回归范围，再进入下一步。")
        self.input.setAccessibleName(f"{plan.title}的审批建议")
        self.input.setMinimumHeight(76)
        self.input.setMaximumHeight(126)
        layout.addWidget(self.input)

        action_row = QHBoxLayout()
        action_row.setSpacing(10)
        note = QLabel("提交后由 Agent 判断如何处理，不会直接改变计划状态。")
        note.setObjectName("planApprovalActionNote")
        note.setWordWrap(True)
        self.submit_button = QPushButton("提交给 Agent")
        self.submit_button.setObjectName("planApprovalSubmit")
        self.submit_button.setMinimumHeight(44)
        self.submit_button.clicked.connect(self._submit)
        action_row.addWidget(note, 1)
        action_row.addWidget(self.submit_button, 0, Qt.AlignBottom)
        layout.addLayout(action_row)

        self.notice = QLabel("")
        self.notice.setObjectName("planApprovalNotice")
        self.notice.setWordWrap(True)
        self.notice.setVisible(False)
        layout.addWidget(self.notice)
        self.setLayout(layout)
        self.set_pending(False)

    @staticmethod
    def _add_contract_section(layout: QVBoxLayout, title: str, rows: list[str], code: bool = False) -> None:
        if not rows:
            return
        heading = QLabel(title)
        heading.setObjectName("planApprovalContractHeading")
        layout.addWidget(heading)
        for row_text in rows:
            row = QLabel(row_text)
            row.setObjectName("planApprovalContractCode" if code else "planApprovalContractItem")
            row.setWordWrap(True)
            row.setTextInteractionFlags(Qt.TextSelectableByMouse)
            layout.addWidget(row)

    def _submit(self) -> None:
        if self.retry_cleanup is not None:
            self.retry_cleanup()
            return
        if self.target_current is not None and not self.target_current():
            self._set_notice("无法确认当前航线或审批步骤，请刷新面板后再提交。", "warning")
            return
        if not self.plan.approval_enabled:
            self.complete(False, "审批资料不完整，补齐前禁止审批。", "error")
            return
        text = self.input.toPlainText().strip()
        if not text:
            self.complete(False, "请先填写审批建议。", "error")
            return
        if len(text) > 2000:
            self.complete(False, "审批建议不能超过 2000 个字符。", "error")
            return
        signature = feedback_signature(self.plan.plan_id, self.plan.approval_step_id, text)
        if self.prepare_feedback is not None:
            self.prepare_feedback(self, signature, text)
            return
        try:
            self.feedback_id = self.feedback_ledger.reserve(self.feedback_scope, signature, gateway_id=self.gateway_id)
        except PlanFeedbackLedgerError as error:
            self.complete(False, f"无法安全保存本次提交标识，尚未发送：{error}", "error")
            return
        self.feedback_signature = signature
        self.submit_requested.emit(self.plan.plan_id, self.plan.approval_step_id, self.feedback_id, text)

    def set_pending(self, pending: bool) -> None:
        enabled = self.plan.approval_enabled and not pending
        self.input.setEnabled(enabled)
        self.submit_button.setEnabled(enabled)
        self.submit_button.setText("正在提交…" if pending else "提交给 Agent")
        if pending:
            self._set_notice("正在由 Rabi Manager 记录并通知 Agent。", "pending")

    def complete(self, succeeded: bool, message: str = "", tone: str = "", *, retire: bool = False) -> None:
        self.set_pending(False)
        should_retire = succeeded or retire
        if should_retire and self.feedback_id and self.feedback_signature:
            try:
                self.feedback_ledger.retire(self.feedback_scope, self.feedback_signature, self.feedback_id)
            except PlanFeedbackLedgerError as error:
                self._set_notice(
                    f"{message} 本地提交回执无法安全清理：{error}",
                    "warning",
                )
                return
        if succeeded:
            self.input.clear()
        if should_retire:
            self.feedback_id = ""
            self.feedback_signature = ""
        self._set_notice(message, tone or ("success" if succeeded else "error"))

    def offer_cleanup(self, message: str, retry: Callable[[], None]) -> None:
        self.retry_cleanup = retry
        self.input.setEnabled(False)
        self.submit_button.setEnabled(True)
        self.submit_button.setText("重试清理回执")
        self._set_notice(f"{message} 本地回执尚未清理。重试只会清理回执。", "warning")

    def _set_notice(self, message: str, tone: str) -> None:
        self.notice.setText(message)
        self.notice.setProperty("noticeTone", tone)
        self.notice.setVisible(bool(message))
        self.notice.style().unpolish(self.notice)
        self.notice.style().polish(self.notice)


def _plan_step_tone(step: PlanStep, current_step_id: str = "") -> str:
    if current_step_id and step.step_id == current_step_id:
        return "current"
    normalized = step.status.strip().lower()
    if normalized in PLAN_STEP_DONE_STATUSES:
        return "done"
    if normalized in PLAN_STEP_CURRENT_STATUSES:
        return "current"
    return "pending"


def _plan_blocker(plan: PlanItem) -> str:
    if plan.display_tone != "blocked":
        return ""
    if plan.current_step_id:
        for step in plan.steps:
            if step.step_id == plan.current_step_id and step.blocked_by.strip():
                return step.blocked_by.strip()
    return plan.blocked_by.strip()


def _plan_current_step(plan: PlanItem) -> tuple[int, PlanStep | None]:
    for index, step in enumerate(plan.steps, start=1):
        if _plan_step_tone(step, plan.current_step_id) == "current":
            return index, step
    return 0, None


def _plan_current_step_summary(plan: PlanItem) -> str:
    index, step = _plan_current_step(plan)
    if step is not None:
        return f"第 {index} 步 · {step.title}"
    return plan.current_step.strip() or "暂无进行中的步骤"


def _plan_status_presentation(plan: PlanItem) -> tuple[str, str]:
    return plan.display_status or "状态信息不可用", plan.display_tone or "unknown"


def _plan_card_palette_stylesheet(plan: PlanItem, theme: object = "light") -> str:
    if not plan.display_accent:
        return ""
    stylesheet = (
        "QFrame#itemCard[tone=\"plan\"] {"
        "background: #ffffff;"
        "border: 1px solid #dbe5ea;"
        f"border-left: 4px solid {plan.display_accent};"
        "border-radius: 8px;"
        "}"
    )
    return theme_stylesheet(stylesheet, theme)


def _plan_status_palette_stylesheet(plan: PlanItem, theme: object = "light") -> str:
    if not plan.display_background or not plan.display_foreground:
        return ""
    # The Manager may supply an independent foreground with a shared surface.
    # Check the actual displayed pair after applying each token exactly once.
    background = QColor(theme_stylesheet(plan.display_background, theme))
    foreground = readable(QColor(theme_stylesheet(plan.display_foreground, theme)), background)
    radius = min(9, theme_definition(normalize_theme(theme)).get("radius", 8))
    return (
        "QLabel#planStatus {"
        f"background: {background.name()};"
        f"color: {foreground.name()};"
        f"border-radius: {radius}px;"
        "font-size: 11px;"
        "font-weight: 850;"
        "padding: 3px 7px;"
        "}"
    )


class ExpandableCard(QFrame):
    expanded_changed = Signal(bool)
    approval_requested = Signal(str, str, str, str)

    def __init__(
        self,
        label: str,
        title: str,
        fields: list[tuple[str, str]],
        tone: str,
        keywords: list[str],
        status: str = "",
        expanded: bool = False,
        plan: PlanItem | None = None,
        theme: object = "light",
        role_id: str = "",
        feedback_ledger: PlanFeedbackLedger | None = None,
    ) -> None:
        super().__init__()
        self._expanded = False
        self.setObjectName("itemCard")
        self.setProperty("tone", tone)
        self.setSizePolicy(QSizePolicy.Expanding, QSizePolicy.Maximum)

        layout = QVBoxLayout()
        layout.setContentsMargins(10, 10, 10, 10)
        layout.setSpacing(8)

        self.header = ClickableHeader(f"{label}：{title}。点击展开或折叠详情。")
        self.header.setSizePolicy(QSizePolicy.Expanding, QSizePolicy.Maximum)
        header_layout = QVBoxLayout()
        header_layout.setContentsMargins(0, 0, 0, 0)
        header_layout.setSpacing(7)

        title_row = QHBoxLayout()
        title_row.setContentsMargins(0, 0, 0, 0)
        title_row.setSpacing(8)

        self.indicator = QLabel(">")
        self.indicator.setObjectName("cardIndicator")
        self.indicator.setFixedWidth(12)
        self.indicator.setAlignment(Qt.AlignCenter)

        badge = QLabel(label)
        badge.setObjectName("cardBadge")

        title_label = QLabel(title)
        title_label.setObjectName("cardTitle")
        title_label.setWordWrap(True)

        title_row.addWidget(self.indicator, 0, Qt.AlignTop)
        title_row.addWidget(badge, 0, Qt.AlignTop)
        title_row.addWidget(title_label, 1)
        if status:
            display_status, status_tone = (
                _plan_status_presentation(plan)
                if plan is not None
                else (status, "unknown")
            )
            activation = f"激活状态：{plan.activation_status} · " if plan is not None and plan.activation_status else ""
            self.status_label = QLabel(f"{activation}标记状态：{display_status}")
            self.status_label.setObjectName("planStatus")
            self.status_label.setProperty("statusTone", status_tone)
            title_row.addWidget(self.status_label, 0, Qt.AlignTop)
        else:
            self.status_label = None
        header_layout.addLayout(title_row)
        if plan is not None:
            self.current_step_line = QFrame()
            self.current_step_line.setObjectName("planCurrentStepSummaryLine")
            current_step_layout = QHBoxLayout()
            current_step_layout.setContentsMargins(20, 0, 0, 0)
            current_step_layout.setSpacing(7)
            current_step_label = QLabel("当前阻塞" if _plan_blocker(plan) else "当前步骤")
            current_step_label.setObjectName("planCurrentStepSummaryLabel")
            self.current_step_value = QLabel(_plan_current_step_summary(plan))
            self.current_step_value.setObjectName("planCurrentStepSummaryValue")
            self.current_step_value.setMinimumWidth(0)
            self.current_step_value.setSizePolicy(QSizePolicy.Ignored, QSizePolicy.Fixed)
            self.current_step_value.setToolTip(self.current_step_value.text())
            self.current_step_value.setProperty("blocked", bool(_plan_blocker(plan)))
            current_step_layout.addWidget(current_step_label, 0, Qt.AlignVCenter)
            current_step_layout.addWidget(self.current_step_value, 1, Qt.AlignVCenter)
            self.current_step_line.setLayout(current_step_layout)
            header_layout.addWidget(self.current_step_line)
        else:
            self.current_step_line = None
            self.current_step_value = None
        self.keywords_panel = KeywordPanel(keywords)
        header_layout.addWidget(self.keywords_panel)
        self.header.setLayout(header_layout)
        self.header.clicked.connect(self.toggle)

        self.details = QFrame()
        self.details.setObjectName("cardDetails")
        self.details.setSizePolicy(QSizePolicy.Expanding, QSizePolicy.Maximum)
        details_layout = QVBoxLayout()
        details_layout.setContentsMargins(14, 2, 0, 0)
        details_layout.setSpacing(6)
        if plan is not None:
            self.plan_detail_panel = PlanDetailPanel(plan, fields, role_id, feedback_ledger)
            self.plan_detail_panel.approval_requested.connect(self.approval_requested.emit)
            details_layout.addWidget(self.plan_detail_panel)
        elif fields:
            self.plan_detail_panel = None
            for key, value in fields:
                details_layout.addWidget(self._field_widget(key, value))
        else:
            self.plan_detail_panel = None
            details_layout.addWidget(self._field_widget("详情", "暂无更多信息"))
        self.details.setLayout(details_layout)

        layout.addWidget(self.header)
        layout.addWidget(self.details)
        self.setLayout(layout)
        self.apply_theme(theme)
        self.set_expanded(expanded, emit=False)

    def apply_theme(self, theme: object) -> None:
        if self.plan_detail_panel is None:
            return
        plan = self.plan_detail_panel.plan
        card_style = _plan_card_palette_stylesheet(plan, theme)
        if self.styleSheet() != card_style:
            self.setStyleSheet(card_style)
        if self.status_label is not None:
            badge_style = _plan_status_palette_stylesheet(plan, theme)
            if self.status_label.styleSheet() != badge_style:
                self.status_label.setStyleSheet(badge_style)

    def toggle(self) -> None:
        self.set_expanded(not self._expanded)

    def set_expanded(self, expanded: bool, emit: bool = True) -> None:
        self._expanded = expanded
        self.details.setVisible(expanded)
        self.keywords_panel.set_expanded(expanded)
        if self.current_step_line is not None:
            self.current_step_line.setVisible(not expanded)
        self.indicator.setText("v" if expanded else ">")
        self.header.set_action_word("折叠" if expanded else "展开")
        if emit:
            self.expanded_changed.emit(expanded)

    def _field_widget(self, key: str, value: str) -> QWidget:
        row = QFrame()
        row.setObjectName("fieldRow")
        layout = QVBoxLayout()
        layout.setContentsMargins(0, 0, 0, 0)
        layout.setSpacing(2)

        key_label = QLabel(key)
        key_label.setObjectName("fieldKey")
        value_label = QLabel(value)
        value_label.setObjectName("fieldValue")
        value_label.setWordWrap(True)
        value_label.setTextInteractionFlags(Qt.TextSelectableByMouse)

        layout.addWidget(key_label)
        layout.addWidget(value_label)
        row.setLayout(layout)
        return row


class InfoCard(QFrame):
    def __init__(self, label: str, title: str, fields: list[tuple[str, str]], tone: str = "neutral") -> None:
        super().__init__()
        self.setObjectName("infoCard")
        self.setProperty("tone", tone)
        self.setSizePolicy(QSizePolicy.Expanding, QSizePolicy.Maximum)

        layout = QVBoxLayout()
        layout.setContentsMargins(10, 10, 10, 10)
        layout.setSpacing(7)

        top = QHBoxLayout()
        top.setSpacing(8)
        badge = QLabel(label)
        badge.setObjectName("cardBadge")
        title_label = QLabel(title)
        title_label.setObjectName("cardTitle")
        title_label.setWordWrap(True)
        top.addWidget(badge, 0, Qt.AlignTop)
        top.addWidget(title_label, 1)
        layout.addLayout(top)

        for key, value in fields:
            layout.addWidget(self._field_widget(key, value))
        self.setLayout(layout)

    def _field_widget(self, key: str, value: str) -> QWidget:
        row = QFrame()
        row.setObjectName("fieldRow")
        layout = QVBoxLayout()
        layout.setContentsMargins(0, 0, 0, 0)
        layout.setSpacing(2)
        key_label = QLabel(key)
        key_label.setObjectName("fieldKey")
        value_label = QLabel(value)
        value_label.setObjectName("fieldValue")
        value_label.setWordWrap(True)
        value_label.setTextInteractionFlags(Qt.TextSelectableByMouse)
        layout.addWidget(key_label)
        layout.addWidget(value_label)
        row.setLayout(layout)
        return row


class StatusTable(QFrame):
    def __init__(self, fields: list[tuple[str, str]]) -> None:
        super().__init__()
        self.setObjectName("statusTable")
        self.setSizePolicy(QSizePolicy.Expanding, QSizePolicy.Maximum)

        layout = QGridLayout()
        layout.setContentsMargins(0, 0, 0, 0)
        layout.setHorizontalSpacing(0)
        layout.setVerticalSpacing(0)

        key_header = QLabel("状态")
        key_header.setObjectName("statusTableHeader")
        value_header = QLabel("运行状态")
        value_header.setObjectName("statusTableHeader")
        layout.addWidget(key_header, 0, 0)
        layout.addWidget(value_header, 0, 1)

        for row_index, (key, value) in enumerate(fields, start=1):
            key_label = QLabel(key)
            key_label.setObjectName("statusTableKey")
            key_label.setAlignment(Qt.AlignTop | Qt.AlignLeft)
            value_label = QLabel(value)
            value_label.setObjectName("statusTableValue")
            value_label.setWordWrap(True)
            value_label.setTextInteractionFlags(Qt.TextSelectableByMouse)
            layout.addWidget(key_label, row_index, 0)
            layout.addWidget(value_label, row_index, 1)

        layout.setColumnMinimumWidth(0, 132)
        layout.setColumnStretch(1, 1)
        self.setLayout(layout)


class TaskWindow(QWidget):
    route_selected = Signal(str)
    plan_feedback_requested = Signal(str, str, str, str)

    def __init__(
        self,
        app_icon: QIcon | None = None,
        theme: object = "light",
        plugin_manager_factory=None,
        extension_registry: DesktopExtensionRegistry | None = None,
        feedback_ledger: PlanFeedbackLedger | None = None,
        feedback_target: Callable[[], tuple[str, str]] | None = None,
        current_plans: Callable[[], PlanSnapshot | None] | None = None,
        read_feedback_receipt: Callable[[str, str, str], dict | None] | None = None,
    ) -> None:
        super().__init__()
        self.setWindowTitle("RabiRoute 角色面板")
        self.setWindowFlags(Qt.Window)
        self.setMinimumSize(760, 560)
        self.resize(920, 680)
        self._drag_start: QPoint | None = None
        self._expanded_cards: set[str] = set()
        self._plan_approval_panels: dict[str, PlanApprovalPanel] = {}
        self._plan_feedback_ledger = feedback_ledger or PlanFeedbackLedger.durable_default()
        self._feedback_target = feedback_target
        self._current_plans = current_plans
        self._read_feedback_receipt = read_feedback_receipt
        # Keep only unresolved submissions in memory. The ledger persists no user text.
        self._submissions: dict[str, _PlanSubmission] = {}
        self._deferred_actions: list[tuple[str, object, bool]] | None = None

        self.active_view = "current"
        self.details_notice = ""
        self.manager: ManagerSnapshot | None = None
        self.selected_gateway: dict | None = None
        self.plans: PlanSnapshot | None = None
        self.context: RoleContextSnapshot | None = None
        self._sidebar_collapsed = False
        self.theme = normalize_theme(theme)
        self._applied_theme = None
        self._desktop_extensions = extension_registry or create_builtin_desktop_extension_registry()
        if plugin_manager_factory is None:
            raise ValueError("TaskWindow requires a Host-fenced plugin Manager client factory.")
        self._plugin_manager_factory = plugin_manager_factory
        self._plugin_surface_task: QtAsyncTask | None = None
        self._plugin_surface_snapshot: DesktopPluginSurfaceSnapshot | None = None
        self._plugin_surface_manager_url = ""
        self._plugin_surface_loading = False
        self._plugin_surface_error = ""

        self.header = QFrame()
        self.header.setObjectName("header")
        self.icon_label = QLabel()
        self.icon_label.setObjectName("brandIcon")
        self.icon_label.setFixedSize(38, 38)
        self.icon_label.setAlignment(Qt.AlignCenter)
        self._default_icon_pixmap = QPixmap()
        if app_icon and not app_icon.isNull():
            self.setWindowIcon(app_icon)
            self._default_icon_pixmap = app_icon.pixmap(28, 28)
            self.icon_label.setPixmap(self._default_icon_pixmap)
        self.title_label = QLabel("Rabi")
        self.title_label.setObjectName("title")
        self.subtitle_label = QLabel("角色面板")
        self.subtitle_label.setObjectName("subtitle")
        self.status_chip = QLabel("加载中")
        self.status_chip.setObjectName("statusChip")
        self.status_chip.setProperty("statusTone", "warning")
        self.status_detail = QLabel("正在读取 manager、计划和记忆目录...")
        self.status_detail.setObjectName("statusDetail")
        self.status_detail.setWordWrap(True)

        title_block = QVBoxLayout()
        title_block.setContentsMargins(0, 0, 0, 0)
        title_block.setSpacing(4)
        title_block.addWidget(self.title_label)
        title_block.addWidget(self.subtitle_label)

        header_top = QHBoxLayout()
        header_top.setSpacing(12)
        header_top.addWidget(self.icon_label, 0, Qt.AlignVCenter)
        header_top.addLayout(title_block, 1)
        header_top.addWidget(self.status_chip, 0, Qt.AlignVCenter)
        self.collapse_button = QPushButton("<")
        self.collapse_button.setObjectName("iconButton")
        self.collapse_button.setToolTip("折叠左侧航线列表")
        self.collapse_button.setAccessibleName("折叠左侧航线列表")
        self.collapse_button.clicked.connect(self._toggle_sidebar)
        self.more_button = QPushButton("...")
        self.more_button.setObjectName("iconButton")
        self.more_button.setToolTip("更多操作")
        self.more_button.setAccessibleName("更多操作")
        self.more_menu = QMenu(self)
        self.more_menu.setObjectName("moreMenu")
        self.more_menu.aboutToHide.connect(self._queue_deferred_actions)
        self.more_button.setMenu(self.more_menu)
        header_top.addWidget(self.collapse_button, 0, Qt.AlignVCenter)
        header_top.addWidget(self.more_button, 0, Qt.AlignVCenter)

        header_layout = QVBoxLayout()
        header_layout.setContentsMargins(16, 12, 16, 10)
        header_layout.setSpacing(7)
        header_layout.addLayout(header_top)
        header_layout.addWidget(self.status_detail)
        self.header.setLayout(header_layout)

        self.route_nav = QFrame()
        self.route_nav.setObjectName("routeNav")
        route_nav_layout = QVBoxLayout()
        route_nav_layout.setContentsMargins(0, 0, 0, 0)
        route_nav_layout.setSpacing(8)
        self.route_brand = QLabel("RabiRoute")
        self.route_brand.setObjectName("routeBrand")
        route_nav_layout.addWidget(self.route_brand)
        self.route_search = QLineEdit()
        self.route_search.setObjectName("routeSearch")
        self.route_search.setPlaceholderText("搜索角色或航线")
        self.route_search.setAccessibleName("搜索角色或航线")
        self.route_search.setClearButtonEnabled(True)
        search_row = QHBoxLayout()
        search_row.setContentsMargins(12, 0, 12, 0)
        search_row.addWidget(self.route_search)
        route_nav_layout.addLayout(search_row)
        self.route_buttons: dict[str, QPushButton] = {}
        self.route_buttons_frame = QFrame()
        self.route_buttons_frame.setObjectName("routeButtons")
        self.route_buttons_layout = QVBoxLayout()
        self.route_buttons_layout.setAlignment(Qt.AlignTop)
        self.route_buttons_layout.setContentsMargins(0, 0, 0, 0)
        self.route_buttons_layout.setSpacing(6)
        self.route_buttons_frame.setLayout(self.route_buttons_layout)
        self.route_empty = QLabel()
        self.route_empty.setObjectName("routeEmpty")
        self.route_empty.setAlignment(Qt.AlignCenter)
        self.route_empty.hide()
        self.route_buttons_layout.addWidget(self.route_empty)
        self.route_list = QScrollArea()
        self.route_list.setObjectName("routeList")
        self.route_list.setFrameShape(QFrame.NoFrame)
        self.route_list.setWidgetResizable(True)
        self.route_list.setHorizontalScrollBarPolicy(Qt.ScrollBarAlwaysOff)
        self.route_list.setWidget(self.route_buttons_frame)
        route_nav_layout.addWidget(self.route_list, 1)
        self.route_search.textChanged.connect(self._filter_routes)
        self.route_nav.setLayout(route_nav_layout)

        self.view_bar = QFrame()
        self.view_bar.setObjectName("viewBar")
        view_bar_layout = QHBoxLayout()
        view_bar_layout.setContentsMargins(0, 0, 0, 0)
        view_bar_layout.setSpacing(4)
        self.view_buttons: dict[str, QPushButton] = {}
        for view_key, label in VIEW_LABELS:
            button = QPushButton(label)
            button.setObjectName("viewButton")
            button.setCheckable(True)
            button.setAccessibleName(f"切换到{label}视图")
            button.clicked.connect(lambda _checked=False, key=view_key: self.set_view(key))
            self.view_buttons[view_key] = button
            view_bar_layout.addWidget(button)
        view_bar_layout.addStretch(1)
        self.action_buttons: list[QPushButton] = []
        self.actions_frame = QFrame()
        self.actions_frame.setObjectName("panelActions")
        self.actions_layout = QHBoxLayout()
        self.actions_layout.setContentsMargins(0, 0, 0, 0)
        self.actions_layout.setSpacing(6)
        self.actions_frame.setLayout(self.actions_layout)
        self.view_bar.setLayout(view_bar_layout)

        self.content = QScrollArea()
        self.content.setObjectName("content")
        self.content.setWidgetResizable(True)
        self.content.setFrameShape(QFrame.NoFrame)
        self.content_body = QWidget()
        self.content_body.setObjectName("contentBody")
        self.content_layout = QVBoxLayout()
        self.content_layout.setContentsMargins(12, 10, 12, 10)
        self.content_layout.setSpacing(8)
        self.content_body.setLayout(self.content_layout)
        self.content.setWidget(self.content_body)

        self.footer_label = QLabel("计划主体和记忆只读；需审批计划可提交建议。")
        self.footer_label.setObjectName("footer")
        self.refresh_button = QPushButton("")
        self.refresh_button.setObjectName("primaryButton")
        self.refresh_button.setIcon(self.style().standardIcon(QStyle.StandardPixmap.SP_BrowserReload))
        self.refresh_button.setToolTip("刷新")
        self.refresh_button.setAccessibleName("刷新记忆与计划")
        self.refresh_button.clicked.connect(
            lambda _checked=False: self._refresh_plugin_surfaces(force=True)
        )

        self.footer_frame = QFrame()
        self.footer_frame.setObjectName("footerBar")
        footer = QHBoxLayout()
        footer.setContentsMargins(14, 7, 8, 7)
        footer.setSpacing(8)
        footer.addWidget(self.footer_label, 1)
        footer.addWidget(self.refresh_button)
        self.footer_frame.setLayout(footer)

        self.right_pane = QFrame()
        self.right_pane.setObjectName("rightPane")
        right_layout = QVBoxLayout()
        right_layout.setContentsMargins(0, 0, 0, 0)
        right_layout.setSpacing(0)
        right_layout.addWidget(self.header)
        right_layout.addWidget(self.view_bar)
        right_layout.addWidget(self.content, 1)
        right_layout.addWidget(self.footer_frame)
        self.right_pane.setLayout(right_layout)

        main = QHBoxLayout()
        main.setSpacing(0)
        main.addWidget(self.route_nav, 0)
        main.addWidget(self.right_pane, 1)

        layout = QVBoxLayout()
        layout.setContentsMargins(0, 0, 0, 0)
        layout.setSpacing(0)
        layout.addLayout(main, 1)
        self.setLayout(layout)
        self.apply_theme(self.theme)
        self.set_actions([])
        self._sync_buttons()

    def apply_theme(self, theme: object) -> None:
        self.theme = normalize_theme(theme)
        # Registrations replace the definition even when the custom theme ID stays the same.
        definition = theme_definition(self.theme)
        if self._applied_theme == definition:
            return
        stylesheet = theme_stylesheet(STYLESHEET, self.theme) + rabi_scrollbar_stylesheet(self.theme)
        if self.styleSheet() != stylesheet:
            self.setStyleSheet(stylesheet)
        apply_rabi_menu_theme(self.more_menu, theme=self.theme)
        # Keep mounted editors, selection, scroll positions and in-flight approval receipts.
        for index in range(self.content_layout.count()):
            card = self.content_layout.itemAt(index).widget()
            if isinstance(card, ExpandableCard):
                card.apply_theme(self.theme)
        self._applied_theme = definition

    def set_view(self, view_key: str) -> None:
        if view_key == "persona":
            self._open_persona_configuration()
            self._sync_buttons()
            return
        self.active_view = view_key
        self._sync_buttons()
        self._render_active_view()
        if view_key == "status":
            self._refresh_plugin_surfaces()

    def _queue_deferred_actions(self) -> None:
        if self._deferred_actions is not None:
            # A triggered action still needs to run after aboutToHide.
            QTimer.singleShot(0, self._apply_deferred_actions)

    def _apply_deferred_actions(self) -> None:
        if self._deferred_actions is not None:
            self.set_actions(self._deferred_actions)

    def set_actions(self, actions: list[tuple[str, object, bool]]) -> None:
        if self.more_menu.isVisible():
            self._deferred_actions = actions
            return
        self._deferred_actions = None
        while self.action_buttons:
            button = self.action_buttons.pop()
            self.actions_layout.removeWidget(button)
            button.deleteLater()
        self.more_menu.clear()
        for label, callback, enabled in actions:
            action = self.more_menu.addAction(label)
            action.setEnabled(enabled)
            action.triggered.connect(callback)  # type: ignore[arg-type]
        if self.more_menu.actions():
            self.more_menu.addSeparator()
        refresh_action = self.more_menu.addAction("刷新")
        refresh_action.triggered.connect(lambda _checked=False: self.refresh_button.click())
        collapse_action = self.more_menu.addAction("展开左栏" if self._sidebar_collapsed else "折叠左栏")
        collapse_action.triggered.connect(lambda _checked=False: self._toggle_sidebar())
        self.more_button.setEnabled(bool(self.more_menu.actions()))

    def _toggle_sidebar(self) -> None:
        self._sidebar_collapsed = not self._sidebar_collapsed
        self.route_nav.setVisible(not self._sidebar_collapsed)
        self.collapse_button.setText(">" if self._sidebar_collapsed else "<")
        self.collapse_button.setToolTip("展开左侧航线列表" if self._sidebar_collapsed else "折叠左侧航线列表")
        self.collapse_button.setAccessibleName(self.collapse_button.toolTip())

    def render(
        self,
        manager: ManagerSnapshot,
        selected_gateway: dict | None,
        plans: PlanSnapshot,
        context: RoleContextSnapshot,
    ) -> None:
        scroll_bar = self.content.verticalScrollBar()
        scroll_value = scroll_bar.value()
        previous_manager_url = self.manager.manager_url if self.manager is not None else ""
        self.manager = manager
        if previous_manager_url and previous_manager_url != manager.manager_url:
            self._plugin_surface_snapshot = None
            self._plugin_surface_manager_url = ""
            self._plugin_surface_error = ""
        self.selected_gateway = selected_gateway or manager.selected_gateway
        self.plans = plans
        self.context = context

        gateway = self.selected_gateway
        role_id = str(gateway.get("agentRoleId") or plans.role_id) if gateway else plans.role_id
        running = bool(gateway.get("running")) if gateway else False

        self.setWindowTitle(role_id or plans.role_id or "角色面板")
        self.title_label.setText(role_id or plans.role_id)
        self._apply_persona_avatar(role_id)
        self.subtitle_label.setText(
            f"Manager：{'已连接' if manager.connected else '离线'}  "
            f"Gateway：{'运行中' if running else '已停止'}"
        )
        self.status_chip.setText(self._chip_text(manager.connected, running))
        self.status_chip.setProperty("statusTone", self._status_tone(manager.connected, running))
        self.status_chip.style().unpolish(self.status_chip)
        self.status_chip.style().polish(self.status_chip)
        route_info = f"当前航线：{self._gateway_label(gateway) if gateway else '未选择'}"
        self.status_detail.setText(self.details_notice if self.details_notice and (
            plans.current or plans.active or plans.archived or context.recent_memory or context.consolidated_memory
        ) else route_info)
        self._render_route_buttons()
        self._render_active_view()
        if self.active_view == "status":
            self._refresh_plugin_surfaces()
        QTimer.singleShot(0, lambda value=scroll_value: self._restore_scroll(value))

    def _apply_persona_avatar(self, role_id: str) -> None:
        pixmap = self._persona_avatar_source_pixmap()
        if pixmap.isNull():
            pixmap = self._default_icon_pixmap
        if not pixmap.isNull():
            self.icon_label.setPixmap(pixmap.scaled(32, 32, Qt.KeepAspectRatioByExpanding, Qt.SmoothTransformation))
        else:
            self.icon_label.clear()
            self.icon_label.setText((role_id or "R")[:1].upper())

    def _persona_avatar_source_pixmap(self) -> QPixmap:
        if self.context and self.context.avatar_data:
            pixmap = QPixmap()
            if pixmap.loadFromData(self.context.avatar_data):
                return pixmap
        avatar_path = self.context.avatar_path if self.context else None
        return QPixmap(str(avatar_path)) if avatar_path else QPixmap()

    def is_user_interacting(self) -> bool:
        if not self.isVisible():
            return False
        focused = QApplication.focusWidget()
        return self.isActiveWindow() or focused is self or (focused is not None and self.isAncestorOf(focused))

    def _restore_scroll(self, value: int) -> None:
        scroll_bar = self.content.verticalScrollBar()
        scroll_bar.setValue(min(value, scroll_bar.maximum()))

    def _render_route_buttons(self) -> None:
        while self.route_buttons:
            _key, button = self.route_buttons.popitem()
            self.route_buttons_layout.removeWidget(button)
            button.hide()
            button.deleteLater()
        selected_id = str((self.selected_gateway or {}).get("id") or "")
        for gateway in self.manager.gateways if self.manager else ():
            gateway_id = str(gateway.get("id") or "")
            label = self._gateway_label(gateway)
            button = QPushButton(self._route_button_text(gateway))
            button.setObjectName("routeButton")
            button.setSizePolicy(QSizePolicy.Ignored, QSizePolicy.Maximum)
            button.setProperty("routeState", route_state(gateway))
            button.setCheckable(True)
            button.setChecked(gateway_id == selected_id)
            button.setToolTip(label)
            button.setAccessibleName(label)
            button.clicked.connect(lambda _checked=False, item_id=gateway_id: self.route_selected.emit(item_id))
            self.route_buttons[gateway_id] = button
            self.route_buttons_layout.addWidget(button)
        self._filter_routes(self.route_search.text())

    def _filter_routes(self, text: str) -> None:
        query = text.strip().casefold()
        matched = False
        for route_id, button in self.route_buttons.items():
            visible = not query or query in route_id.casefold() or query in button.toolTip().casefold()
            button.setVisible(visible)
            matched = matched or visible
        self.route_empty.setText("没有匹配的角色或航线" if self.route_buttons else "暂无航线")
        self.route_empty.setVisible(not matched)

    def _route_button_text(self, gateway: dict) -> str:
        parts = [part.strip() for part in route_subtitle(gateway).split(" · ") if part.strip()]
        identity = " · ".join(parts[:-1]) if len(parts) > 1 else ""
        adapters = parts[-1] if parts else ""
        lines = [route_title(gateway)]
        if identity:
            lines.append(identity)
        if adapters:
            lines.append(adapters)
        lines.append(f"{route_enabled_label(gateway)} / {route_running_label(gateway)}")
        return "\n".join(lines)

    def _gateway_label(self, gateway: dict | None) -> str:
        if not gateway:
            return "未选择航线"
        return route_status_label(gateway)

    def _open_persona_configuration(self) -> None:
        gateway_id = str((self.selected_gateway or {}).get("id") or "")
        if self.manager is None or not self.manager.connected or not gateway_id:
            return
        if self._feedback_target is not None and self._feedback_target() != (gateway_id, self.plans.role_id):
            return
        url = self.manager.manager_url.rstrip("/") + "/#/routes/" + quote(gateway_id, safe="") + "/persona"
        QDesktopServices.openUrl(QUrl(url))

    def _can_submit(self, gateway_id: str, role_id: str, plan: PlanItem) -> bool:
        if self._feedback_target is not None and (
            not gateway_id or not role_id or self._feedback_target() != (gateway_id, role_id)
        ):
            return False
        if self._current_plans is None:
            return True
        latest = self._current_plans()
        if latest is None or latest.role_id != role_id:
            return False
        return any(
            item.plan_id == plan.plan_id and item.approval_enabled
            and item.approval_step_id == plan.approval_step_id
            and item.approval_contract == plan.approval_contract
            for group in (latest.current, latest.active, latest.archived) for item in group
        )

    def _feedback_io(self, job, completed) -> None:
        # Disk operations share the ledger lock. An in-memory ledger needs no I/O.
        if self._plan_feedback_ledger.persistent:
            start_qt_task(job, lambda _task, result: completed(result) if isValid(self) else None)
            return
        try:
            result = job()
        except Exception as error:
            result = error
        completed(result)

    def _editor_for(
        self, scope: str, operation: _PlanSubmission, *, cleanup_only: bool = False,
    ) -> PlanApprovalPanel | None:
        editor = self._plan_approval_panels.get(operation.plan.plan_id)
        if editor is None or not isValid(editor) or editor.feedback_scope != scope:
            return None
        return editor if cleanup_only or operation.matches(editor) else None

    def _reserve_feedback(self, editor: PlanApprovalPanel, signature: str, text: str) -> None:
        scope = editor.feedback_scope
        previous = self._submissions.get(scope)
        if previous and (previous.pending or previous.cleanup):
            editor._set_notice("这份计划还有未完成的操作，请回到原航线核对提交结果。", "warning")
            return
        operation = _PlanSubmission(editor.gateway_id, editor.plan, signature, "", text)
        self._submissions[scope] = operation
        editor.set_pending(True)
        editor._set_notice("正在保存提交标识…", "pending")

        ledger = self._plan_feedback_ledger
        read_receipt = self._read_feedback_receipt
        role_id, _, plan_id = scope.partition("\0")
        changed = previous is not None and not previous.matches(editor)

        def reserve():
            try:
                feedback_id, created = ledger.reserve_with_status(scope, signature, gateway_id=operation.gateway_id)
                if not created and changed:
                    raise UnverifiedPlanFeedback(feedback_id, "审批内容已变，请先核对原建议。")
            except UnverifiedPlanFeedback as original:
                if not read_receipt:
                    raise
                receipt = read_receipt(role_id, plan_id, original.feedback_id)
                if receipt is None:
                    raise
                # Recompute the original signature. A different draft may have opened the recovery path.
                prior = feedback_signature(plan_id, receipt.get("stepId") or "", receipt["text"])
                if not ledger.retire(scope, prior, original.feedback_id):
                    raise
                return receipt["deliveryStatus"]
            return feedback_id, created

        def reserved(result) -> None:
            if self._submissions.get(scope) is not operation:
                return
            current = self._editor_for(scope, operation)
            if isinstance(result, Exception):
                if previous is None:
                    del self._submissions[scope]
                else:
                    self._submissions[scope] = previous
                if current is not None:
                    current.complete(False, f"无法保存提交标识，尚未发送。{result}", "error")
                return
            if isinstance(result, str):
                del self._submissions[scope]
                if current is not None:
                    status = {"delivered": "已通知 Agent", "pending": "正在通知 Agent", "failed": "通知 Agent 失败"}[result]
                    current.feedback_id = current.feedback_signature = ""
                    current.complete(False, f"原建议已记录，{status}。本次未发送，请核对内容。", "warning")
                return
            operation.feedback_id, created = result
            operation.pending = False
            if current is not None:
                current.feedback_id, current.feedback_signature = operation.feedback_id, signature
            if current is None or (current.target_current is not None and not current.target_current()):
                operation.message = "航线或审批步骤已变化，本次未发送。请刷新面板后核对。"
                operation.tone = "warning"
                if created:
                    self._retire_feedback(scope, operation, False)
                elif current is not None:
                    current.complete(False, operation.message, operation.tone)
                return
            current.submit_requested.emit(current.plan.plan_id, operation.plan.approval_step_id, operation.feedback_id, text)

        self._feedback_io(reserve, reserved)

    def _retire_feedback(
        self, scope: str, operation: _PlanSubmission, succeeded: bool, on_current: Callable[[], None] | None = None,
    ) -> bool:
        applied = False

        def retry() -> None:
            if self._submissions.get(scope) is not operation or operation.pending:
                return
            operation.pending = True
            current = self._editor_for(scope, operation)
            if current is not None:
                current.retry_cleanup = None
                current.set_pending(True)
                current._set_notice(f"{operation.message} 正在清理本地回执…", "pending")
            self._feedback_io(lambda: ledger.retire(scope, operation.signature, operation.feedback_id), retired)

        def retired(result) -> None:
            nonlocal applied
            if self._submissions.get(scope) is not operation:
                return
            current = self._editor_for(scope, operation, cleanup_only=True)
            if result is not True:
                operation.pending = False
                operation.cleanup = retry
                if current is not None:
                    current.offer_cleanup(operation.message if operation.matches(current) else "上一笔提交已结束。", retry)
                return
            del self._submissions[scope]
            operation.cleanup = None
            if current is None:
                return
            if (not operation.matches(current) or current.feedback_id != operation.feedback_id
                    or current.feedback_signature != operation.signature):
                if current.retry_cleanup is retry:
                    current.retry_cleanup = None
                    current.complete(False, "上一笔回执已清理，可以继续填写建议。", "success")
                return
            current.feedback_id = current.feedback_signature = ""
            current.complete(succeeded, operation.message, operation.tone)
            applied = current.target_current is None or current.target_current()
            if applied and on_current is not None:
                on_current()

        ledger = self._plan_feedback_ledger
        operation.cleanup = retry
        retry()
        return applied

    def begin_plan_feedback(
        self, gateway_id: str, role_id: str, plan_id: str, step_id: str, feedback_id: str,
    ) -> Callable[..., bool] | None:
        panel = self._plan_approval_panels.get(plan_id)
        if not panel or not feedback_id or feedback_id != panel.feedback_id:
            return None
        gateway = self.selected_gateway or {}
        if (not gateway_id or not role_id or not plan_id or gateway.get("id") != gateway_id
                or gateway.get("agentRoleId") != role_id or panel.feedback_scope != f"{role_id}\0{plan_id}"
                or step_id != panel.plan.approval_step_id or not panel.feedback_signature):
            panel.complete(False, "当前计划的航线或角色已变化，请刷新面板后再提交。", "warning")
            return None
        scope, signature = panel.feedback_scope, panel.feedback_signature
        previous = self._submissions.get(scope)
        if previous and previous.pending:
            return None
        operation = _PlanSubmission(gateway_id, panel.plan, signature, feedback_id, panel.input.toPlainText())
        self._submissions[scope] = operation
        panel.set_pending(True)

        def finish(
            succeeded: bool, message: str, tone: str, *, retire: bool = False,
            on_current: Callable[[], None] | None = None,
        ) -> bool:
            if self._submissions.get(scope) is not operation or not operation.pending or operation.cleanup:
                return False
            operation.pending = False
            operation.message, operation.tone = message, tone
            if succeeded or retire:
                return self._retire_feedback(scope, operation, succeeded, on_current)
            current = self._editor_for(scope, operation)
            if current is None or current.feedback_id != feedback_id or current.feedback_signature != signature:
                return False
            current.complete(False, message, tone)
            return current.target_current is None or current.target_current()

        return finish

    def _render_active_view(self) -> None:
        self._clear_content()
        if not self.manager or not self.plans or not self.context:
            self._add_section_header("加载中", "正在读取计划、记忆和路由状态。")
            self._add_info_card("状态", "正在读取计划、记忆和路由状态。", [], "neutral")
            self.content_layout.addStretch(1)
            return

        if (self.details_notice and self.active_view in ("current", "plans", "recent_memory", "archived")
                and not (self.plans.current or self.plans.active or self.plans.archived
                         or self.context.recent_memory or self.context.consolidated_memory)):
            self._add_section_header("角色面板", self.details_notice, "neutral")
            self.content_layout.addStretch(1)
            return

        renderers = {
            "current": self._render_current,
            "plans": self._render_plans,
            "recent_memory": lambda: self._render_context_group("近期记忆", self.context.recent_memory),
            "archived": self._render_archived,
            "status": self._render_status,
        }
        renderers.get(self.active_view, self._render_current)()
        self.content_layout.addStretch(1)

    def _render_current(self) -> None:
        assert self.plans is not None
        assert self.context is not None
        self._add_section_header("当前计划", "计划主体只读；展开需审批计划可填写建议。", "plan")
        if self.plans.current:
            self._add_plan_cards(self.plans.current, "当前计划")
        else:
            self._add_info_card("当前计划", "暂无由当前角色状态配置归入“当前”的计划。", [("计划目录", str(self.plans.plans_dir))], "empty")
        self._add_section_header("近期记忆", "Agent 维护的近期上下文条目，只读展示。", "memory")
        if self.context.recent_memory:
            self._add_context_cards(self.context.recent_memory, "近期记忆")
        else:
            self._add_info_card("近期记忆", "暂无近期记忆。", [("记忆目录", str(self.context.role_dir / "memory" / "recent"))], "empty")

    def _render_plans(self) -> None:
        assert self.plans is not None
        self._add_section_header("计划", "未归档计划概览；审批建议由 Manager 统一记录。", "plan")
        if self.plans.active:
            self._add_plan_cards(self.plans.active, "计划")
        else:
            self._add_info_card("计划", "暂无可展示计划。", [("计划目录", str(self.plans.plans_dir))], "empty")

    def _render_archived(self) -> None:
        assert self.plans is not None
        assert self.context is not None
        self._add_section_header("已归档", "已归档计划和沉淀记忆的只读概览。", "archived")
        has_content = False
        if self.plans.archived:
            self._add_plan_cards(self.plans.archived, "已归档计划")
            has_content = True
        if self.context.consolidated_memory:
            self._add_context_cards(self.context.consolidated_memory, "沉淀记忆")
            has_content = True
        if not has_content:
            self._add_info_card("已归档", "暂无已归档计划或沉淀记忆。", [("角色目录", str(self.plans.role_dir))], "empty")

    def _render_status(self) -> None:
        assert self.manager is not None
        assert self.plans is not None
        assert self.context is not None
        gateway = self.selected_gateway
        fields = [
            ("Manager", "已连接" if self.manager.connected else "离线"),
            ("Manager 地址", self.manager.manager_url),
        ]
        if self.manager.error:
            fields.append(("Manager 错误", self.manager.error))
        if gateway:
            fields.extend([
                ("Gateway 角色", str(gateway.get("agentRoleId", self.plans.role_id))),
                ("Gateway 运行中", str(bool(gateway.get("running")))),
            ])
        fields.extend([
            ("角色目录", str(self.plans.role_dir)),
            ("计划目录", str(self.plans.plans_dir)),
            ("记忆目录", str(self.context.role_dir / "memory")),
            ("路由状态目录", str(self.context.route_dir)),
        ])
        for line in self.context.status_lines or ["没有找到可读取的路由状态文件。"]:
            fields.append(("运行状态文件", line))
        self._add_section_header("诊断 / 路由状态", "manager、gateway 和角色目录的只读状态。", "status")
        self.content_layout.addWidget(StatusTable(fields))
        self._render_plugin_surfaces()

    def _refresh_plugin_surfaces(self, force: bool = False) -> None:
        if self.active_view != "status" or self.manager is None or not self.manager.connected:
            return
        manager_url = self.manager.manager_url
        if self._plugin_surface_task is not None:
            return
        if (
            not force
            and self._plugin_surface_snapshot is not None
            and self._plugin_surface_manager_url == manager_url
        ):
            return

        self._plugin_surface_loading = True
        self._plugin_surface_error = ""
        self._render_active_view()
        client = self._plugin_manager_factory(manager_url)

        def completed(task: QtAsyncTask, result: object) -> None:
            if self._plugin_surface_task is task:
                self._plugin_surface_task = None
            if self.manager is None or self.manager.manager_url != manager_url:
                return
            self._plugin_surface_loading = False
            if isinstance(result, DesktopPluginSurfaceSnapshot):
                self._plugin_surface_snapshot = result
                self._plugin_surface_manager_url = manager_url
                self._plugin_surface_error = ""
            else:
                self._plugin_surface_error = str(result)
            if self.active_view == "status":
                self._render_active_view()

        self._plugin_surface_task = start_qt_task(
            client.desktop_plugin_surface_snapshot,
            completed,
            on_error=lambda error: error,
        )

    def _render_plugin_surfaces(self) -> None:
        snapshot = self._plugin_surface_snapshot
        if self._plugin_surface_loading and snapshot is None:
            self._add_section_header("插件状态", "正在读取 Desktop 插件目录和受控状态。", "status")
            self._add_info_card("插件", "正在加载", [], "neutral")
            return
        if self._plugin_surface_error and snapshot is None:
            self._add_section_header("插件状态", "插件目录暂不可用，可使用托盘固定入口刷新或打开 WebGUI。", "status")
            self._add_info_card("插件", "读取失败", [("错误", self._plugin_surface_error)], "empty")
            return
        if snapshot is None:
            return
        if not snapshot.catalog.status_cards and not snapshot.catalog.settings_sections:
            self._add_section_header("插件状态", "插件目录暂不可用，可使用托盘固定入口刷新或打开 WebGUI。", "status")
            return

        if snapshot.statuses:
            self._add_section_header("插件状态", "由 Desktop 固定查询和渲染器读取，只读展示。", "status")
            for result in snapshot.statuses:
                self._add_info_card(
                    "插件状态",
                    result.card.label,
                    self._plugin_status_fields(result),
                    "neutral" if not result.error else "empty",
                )

        if snapshot.settings:
            self._add_section_header("插件设置", "设置值由 Manager 读取，修改仍进入统一设置页。", "status")
            for result in snapshot.settings:
                self._add_plugin_settings_section(result)

    def _plugin_status_fields(self, result: DesktopPluginStatusResult) -> list[tuple[str, str]]:
        if result.error:
            return [("状态", "读取失败"), ("错误", result.error)]
        payload = result.payload or {}
        return self._desktop_extensions.render_status(result.card, payload)

    def _add_plugin_settings_section(self, result: DesktopPluginSettingsResult) -> None:
        if result.error:
            fields = [("状态", "读取失败"), ("错误", result.error)]
        elif result.settings is None:
            fields = [("状态", "未返回设置") ]
        else:
            fields = self._desktop_extensions.render_settings(result.section, result.settings)
        self._add_info_card("插件设置", result.section.label, fields, "neutral" if not result.error else "empty")
        button = QPushButton("打开设置")
        button.setObjectName("pluginSettingsButton")
        button.setProperty("pluginContributionId", result.section.contribution_id)
        button.clicked.connect(
            lambda _checked=False, section=result.section: self._open_plugin_settings(section)
        )
        self.content_layout.addWidget(button, 0, Qt.AlignLeft)

    def _open_plugin_settings(self, section: DesktopPluginSettingsSection) -> None:
        if self.manager is None:
            return
        try:
            self._desktop_extensions.open_settings(
                section,
                self.manager.manager_url,
                lambda url: QDesktopServices.openUrl(QUrl(url)),
            )
        except LookupError:
            return

    def _render_context_group(self, title: str, entries: list[ContextEntry]) -> None:
        assert self.context is not None
        self._add_section_header(title, "Agent 维护的上下文条目，只读展示。", "memory")
        if entries:
            self._add_context_cards(entries, title)
        else:
            self._add_info_card(title, "这个视图暂无可展示内容。", [("角色目录", str(self.context.role_dir))], "empty")

    def _add_plan_cards(self, plans: list[PlanItem], label: str) -> None:
        for plan in plans:
            fields: list[tuple[str, str]] = []
            if plan.priority:
                fields.append(("优先级", PLAN_PRIORITY_LABELS.get(plan.priority.lower(), plan.priority)))
            if plan.kind:
                fields.append(("类型", PLAN_KIND_LABELS.get(plan.kind.lower(), plan.kind)))
            if plan.project_name or plan.project_path:
                fields.append(("项目", plan.project_name or plan.project_path))
            if plan.due_at:
                fields.append(("截止时间", plan.due_at))
            if plan.source:
                fields.append(("来源", plan.source))
            if plan.created_at:
                fields.append(("创建时间", plan.created_at))
            if plan.updated_at:
                fields.append(("更新时间", plan.updated_at))
            if plan.display_description:
                fields.append(("状态说明", plan.display_description))
            if plan.path:
                fields.append(("文件", str(plan.path)))
            self._add_expandable_card(
                "计划",
                plan.title,
                fields,
                "plan",
                plan.keywords,
                status=plan.display_status,
                card_key=f"plan:{plan.plan_id or plan.path or plan.title}",
                plan=plan,
            )

    def _add_context_cards(self, entries: list[ContextEntry], label: str) -> None:
        for entry in entries:
            fields: list[tuple[str, str]] = [("分类", label)]
            if entry.detail:
                fields.append(("内容", entry.detail))
            if entry.source:
                fields.append(("来源", entry.source))
            if entry.updated_at:
                fields.append(("更新时间", entry.updated_at))
            if entry.path:
                fields.append(("文件", str(entry.path)))
            self._add_expandable_card(
                "记忆",
                entry.title,
                fields,
                "memory",
                entry.keywords,
                card_key=f"memory:{entry.path or entry.title}",
            )

    def _add_expandable_card(
        self,
        label: str,
        title: str,
        fields: list[tuple[str, str]],
        tone: str,
        keywords: list[str],
        status: str = "",
        card_key: str = "",
        plan: PlanItem | None = None,
    ) -> None:
        key = card_key or f"{label}:{title}"
        card = ExpandableCard(
            label,
            title,
            fields,
            tone,
            keywords,
            status=status,
            expanded=key in self._expanded_cards,
            plan=plan,
            theme=self.theme,
            role_id=self.plans.role_id if self.plans is not None else "",
            feedback_ledger=self._plan_feedback_ledger,
        )
        card.expanded_changed.connect(lambda expanded, item_key=key: self._set_card_expanded(item_key, expanded))
        if plan is not None:
            card.approval_requested.connect(self.plan_feedback_requested.emit)
            if card.plan_detail_panel is not None and card.plan_detail_panel.approval_panel is not None:
                approval = card.plan_detail_panel.approval_panel
                gateway_id = str((self.selected_gateway or {}).get("id") or "")
                role_id = self.plans.role_id if self.plans else ""
                approval.gateway_id = gateway_id
                approval.prepare_feedback = self._reserve_feedback
                approval.target_current = lambda: self._can_submit(gateway_id, role_id, plan)
                operation = self._submissions.get(approval.feedback_scope)
                if operation and operation.matches(approval):
                    approval.input.setPlainText(operation.text)
                    approval.feedback_id = operation.feedback_id
                    approval.feedback_signature = operation.signature
                    if operation.pending:
                        approval.set_pending(True)
                    elif operation.cleanup:
                        approval.offer_cleanup(operation.message, operation.cleanup)
                    else:
                        approval.complete(False, operation.message, operation.tone)
                elif operation and operation.cleanup and not operation.pending:
                    approval.offer_cleanup("上一笔提交已结束。", operation.cleanup)
                self._plan_approval_panels[plan.plan_id] = approval
        self.content_layout.addWidget(card)

    def _add_section_header(self, title: str, detail: str, tone: str = "neutral") -> None:
        section = QFrame()
        section.setObjectName("sectionHeader")
        section.setProperty("tone", tone)
        layout = QVBoxLayout()
        layout.setContentsMargins(4, 4, 4, 4)
        layout.setSpacing(3)
        title_label = QLabel(title)
        title_label.setObjectName("sectionTitle")
        detail_label = QLabel(detail)
        detail_label.setObjectName("sectionDetail")
        detail_label.setWordWrap(True)
        layout.addWidget(title_label)
        layout.addWidget(detail_label)
        section.setLayout(layout)
        self.content_layout.addWidget(section)

    def _add_info_card(self, label: str, title: str, fields: list[tuple[str, str]], tone: str) -> None:
        self.content_layout.addWidget(InfoCard(label, title, fields, tone))

    def _clear_content(self) -> None:
        for approval in self._plan_approval_panels.values():
            approval.target_current = lambda: False
            approval.prepare_feedback = None
            approval.retry_cleanup = None
        self._plan_approval_panels.clear()
        while self.content_layout.count():
            item = self.content_layout.takeAt(0)
            widget = item.widget()
            if widget is not None:
                widget.hide()
                widget.setParent(None)
                widget.deleteLater()

    def _set_card_expanded(self, key: str, expanded: bool) -> None:
        if expanded:
            self._expanded_cards.add(key)
        else:
            self._expanded_cards.discard(key)

    def _sync_buttons(self) -> None:
        for view_key, button in self.view_buttons.items():
            button.setChecked(view_key == self.active_view)

    def _chip_text(self, manager_connected: bool, gateway_running: bool) -> str:
        if manager_connected and gateway_running:
            return "运行中"
        if manager_connected:
            return "待检查"
        return "离线"

    def _status_tone(self, manager_connected: bool, gateway_running: bool) -> str:
        if manager_connected and gateway_running:
            return "running"
        if manager_connected:
            return "warning"
        return "offline"

    def mousePressEvent(self, event: QMouseEvent) -> None:
        if event.button() == Qt.LeftButton:
            self._drag_start = event.globalPosition().toPoint() - self.frameGeometry().topLeft()
            event.accept()
            return
        super().mousePressEvent(event)

    def mouseMoveEvent(self, event: QMouseEvent) -> None:
        if self._drag_start is not None and event.buttons() & Qt.LeftButton:
            self.move(event.globalPosition().toPoint() - self._drag_start)
            event.accept()
            return
        super().mouseMoveEvent(event)

    def mouseReleaseEvent(self, event: QMouseEvent) -> None:
        if self._drag_start is not None:
            self._drag_start = None
            event.accept()
            return
        super().mouseReleaseEvent(event)


STYLESHEET = """
QWidget {
    background: #f6f8fb;
    color: #112033;
    font-family: "Segoe UI", "Microsoft YaHei UI", sans-serif;
    font-size: 13px;
}
QLabel {
    background: transparent;
}
QFrame#rightPane {
    background: #f6f8fb;
    border-left: 1px solid #dbe5ea;
}
QFrame#header {
    background: #ffffff;
    border: 0;
    border-bottom: 1px solid #dbe5ea;
    border-radius: 0;
}
QLabel#title {
    color: #0c2a4a;
    font-size: 19px;
    font-weight: 900;
}
QLabel#subtitle {
    color: #667586;
    font-size: 12px;
    font-weight: 700;
}
QLabel#statusChip {
    background: #eaf8ef;
    border: 1px solid #b9e3c8;
    border-radius: 11px;
    color: #166534;
    font-weight: 800;
    padding: 4px 10px;
}
QLabel#statusChip[statusTone="warning"] {
    background: #fff7e6;
    border-color: #f4d293;
    color: #92400e;
}
QLabel#statusChip[statusTone="offline"] {
    background: #fff0f0;
    border-color: #f0bcbc;
    color: #b42318;
}
QLabel#statusDetail {
    color: #52677a;
    line-height: 1.4;
    font-size: 12px;
    font-weight: 600;
}
QLabel#brandIcon {
    background: #f2fbfc;
    border: 1px solid #c8e9ea;
    border-radius: 10px;
}
QPushButton#iconButton {
    background: transparent;
    border: 1px solid transparent;
    border-radius: 8px;
    color: #52677a;
    min-width: 36px;
    max-width: 36px;
    min-height: 36px;
    max-height: 36px;
    padding: 0;
    font-size: 18px;
    font-weight: 800;
}
QPushButton#iconButton:hover {
    background: #eaf8f9;
    border-color: #c8e9ea;
    color: #0b6f72;
}
QPushButton#iconButton:focus {
    border: 2px solid #19bfc1;
}
QPushButton#iconButton::menu-indicator {
    width: 0;
}
QFrame#routeNav {
    background: qlineargradient(x1:0, y1:0, x2:0, y2:1, stop:0 #ffffff, stop:1 #f5f8fa);
    border-right: 1px solid #dbe5ea;
    min-width: 232px;
    max-width: 232px;
}
QLabel#routeBrand {
    background: transparent;
    color: #102a43;
    font-size: 16px;
    font-weight: 900;
    padding: 16px 14px 5px 14px;
}
QLineEdit#routeSearch {
    background: #ffffff;
    border: 1px solid #d6e2e8;
    border-radius: 8px;
    color: #112033;
    selection-background-color: palette(highlight);
    selection-color: palette(highlighted-text);
    min-height: 32px;
    padding: 4px 12px;
    font-weight: 700;
}
QLineEdit#routeSearch:focus {
    border-color: #19bfc1;
}
QScrollArea#routeList, QFrame#routeButtons {
    background: transparent;
    border: 0;
}
QLabel#routeEmpty {
    color: #52677a;
    padding: 12px;
}
QPushButton#routeButton {
    background: #ffffff;
    border: 1px solid #dbe5ea;
    border-radius: 8px;
    color: #102a43;
    min-height: 88px;
    margin: 0 8px;
    padding: 10px 12px;
    text-align: left;
    font-weight: 800;
}
QPushButton#routeButton[routeState="running"] {
    border-left: 4px solid #19bfc1;
}
QPushButton#routeButton[routeState="stopped"] {
    background: #fff7e6;
    border-left: 4px solid #f4d293;
}
QPushButton#routeButton[routeState="disabled"] {
    background: #f5f8fa;
    border-left: 4px solid #94a3b8;
    color: #7b8996;
}
QPushButton#routeButton:hover {
    background: #f2fbfc;
    border-color: #a9dddf;
}
QPushButton#routeButton:checked {
    background: #eaf8f9;
    border-top-color: #9edbdd;
    border-right-color: #9edbdd;
    border-bottom-color: #9edbdd;
    color: #0c2a4a;
}
QPushButton#routeButton:focus {
    border: 2px solid #19bfc1;
    border-left: 4px solid #19bfc1;
}
QFrame#viewBar {
    background: #ffffff;
    border-bottom: 1px solid #dbe5ea;
    padding: 6px 12px;
}
QLabel#actionsLabel {
    color: #7b8996;
    font-size: 11px;
    font-weight: 800;
    padding-top: 4px;
}
QFrame#panelActions {
    background: transparent;
}
QPushButton#viewButton {
    background: transparent;
    border: 1px solid transparent;
    border-bottom: 2px solid transparent;
    border-radius: 8px;
    color: #52677a;
    min-width: 54px;
    min-height: 34px;
    padding: 3px 8px;
    font-weight: 800;
}
QPushButton#viewButton:hover {
    background: #f0f8f9;
    border-color: #d2e9ea;
    color: #0c2a4a;
}
QPushButton#viewButton:checked {
    background: #eaf8f9;
    border-color: #d2eeee;
    border-bottom-color: #19bfc1;
    color: #0c2a4a;
    font-weight: 800;
}
QPushButton#viewButton:focus {
    border: 2px solid #19bfc1;
}
QPushButton#actionButton, QPushButton#pluginSettingsButton {
    background: #eef4f7;
    border: 1px solid #d3dfe5;
    border-radius: 8px;
    color: #102a43;
    min-height: 34px;
    padding: 5px 10px;
    font-size: 12px;
    font-weight: 750;
    text-align: left;
}
QPushButton#actionButton:hover, QPushButton#pluginSettingsButton:hover {
    background: #e0f4f5;
    border-color: #a9dddf;
}
QPushButton#actionButton:disabled, QPushButton#pluginSettingsButton:disabled {
    background: #f0f2f4;
    border-color: #e3e8eb;
    color: #a4afb8;
}
QScrollArea#content {
    background: #f4f9fb;
    border: 0;
    border-radius: 0;
}
QWidget#contentBody {
    background: #f4f9fb;
}
QFrame#sectionHeader {
    background: transparent;
    border: 0;
    border-left: 3px solid #94a3b8;
    border-radius: 0;
}
QFrame#sectionHeader[tone="plan"] {
    border-left-color: #f4d293;
}
QFrame#sectionHeader[tone="memory"] {
    border-left-color: #19bfc1;
}
QFrame#sectionHeader[tone="archived"] {
    border-left-color: #94a3b8;
}
QFrame#sectionHeader[tone="status"] {
    border-left-color: #087f91;
}
QLabel#sectionTitle {
    color: #0c2a4a;
    font-size: 16px;
    font-weight: 900;
}
QLabel#sectionDetail {
    color: #667586;
    font-size: 12px;
}
QFrame#itemCard, QFrame#infoCard {
    background: #ffffff;
    border: 1px solid #dbe5ea;
    border-radius: 8px;
}
QFrame#itemCard[tone="plan"] {
    background: #ffffff;
    border-left: 4px solid #607383;
}
QFrame#itemCard[tone="memory"] {
    background: #f5f8fa;
    border-left: 4px solid #19bfc1;
}
QFrame#infoCard[tone="neutral"] {
    background: #f5f8fa;
    border-left: 4px solid #087f91;
}
QFrame#infoCard[tone="empty"] {
    background: #ffffff;
    border-left: 4px solid #a4afb8;
}
QFrame#cardHeader {
    background: transparent;
    border: 0;
    border-radius: 8px;
}
QFrame#cardHeader:hover {
    background: #f0f8f9;
}
QFrame#cardHeader:focus {
    border: 2px solid #19bfc1;
}
QLabel#cardIndicator {
    color: #0b6f72;
    font-size: 13px;
    font-weight: 900;
}
QLabel#cardBadge {
    background: #eef6f8;
    border: 1px solid #dbe5ea;
    border-radius: 7px;
    color: #52677a;
    font-size: 11px;
    font-weight: 800;
    padding: 2px 7px;
}
QLabel#cardTitle {
    color: #102a43;
    font-size: 15px;
    font-weight: 850;
}
QLabel#planStatus {
    background: #dbe5ea;
    color: #607383;
    border-radius: 8px;
    font-size: 11px;
    font-weight: 850;
    padding: 3px 7px;
}
QFrame#keywordPanel {
    background: transparent;
    border: 0;
}
QFrame#planCurrentStepSummaryLine {
    background: transparent;
    border: 0;
}
QLabel#planCurrentStepSummaryLabel {
    color: #7b8996;
    font-size: 11px;
    font-weight: 800;
}
QLabel#planCurrentStepSummaryValue {
    background: #f7fafc;
    border: 1px solid #dbe5ea;
    border-radius: 6px;
    color: #36566b;
    font-size: 11px;
    font-weight: 750;
    padding: 2px 7px;
}
QLabel#planCurrentStepSummaryValue[blocked="true"] {
    background: #fff8f1;
    border-color: #f1b87a;
    color: #92400e;
}
QFrame#keywordSummaryLine, QFrame#keywordExpandedPanel {
    background: transparent;
    border: 0;
}
QLabel#keywordLabel {
    color: #7b8996;
    font-size: 11px;
    font-weight: 800;
    padding-top: 3px;
}
QLabel#keywordSummary {
    background: #eef8f9;
    border: 1px solid #d2e9ea;
    border-radius: 6px;
    color: #36566b;
    font-size: 11px;
    font-weight: 700;
    padding: 2px 7px;
}
QLabel#keywordExpandedValues {
    background: #eef8f9;
    border: 1px solid #d2e9ea;
    border-radius: 6px;
    color: #36566b;
    font-size: 11px;
    font-weight: 700;
    padding: 3px 7px;
}
QLabel#keywordExpandedValues[empty="true"] {
    color: #607383;
}
QFrame#cardDetails {
    background: transparent;
    border: 0;
}
QFrame#planDetailPanel, QFrame#planActionSummary, QFrame#planMetadataPanel,
QFrame#planMetadataDetails, QFrame#planProgressPanel, QFrame#planStepsContainer, QFrame#planStepTextBlock {
    background: transparent;
    border: 0;
}
QFrame#planSummaryBlock {
    background: #f5f8fa;
    border: 1px solid #dbe5ea;
    border-radius: 8px;
}
QFrame#planSummaryBlock[summaryTone="current"] {
    background: #f2fbfc;
    border-color: #c8e9ea;
}
QFrame#planSummaryBlock[summaryTone="next"] {
    background: #f5f8fa;
    border-color: #dbe5ea;
}
QFrame#planSummaryBlock[summaryTone="blocked"] {
    background: #fff8f1;
    border-color: #f1b87a;
}
QLabel#planSummaryLabel {
    color: #0b6f72;
    font-size: 12px;
    font-weight: 900;
}
QLabel#planSummaryLabel[summaryTone="next"] {
    color: #0e7490;
}
QLabel#planSummaryLabel[summaryTone="blocked"] {
    color: #92400e;
}
QLabel#planSummaryValue {
    color: #102a43;
    font-size: 14px;
    font-weight: 800;
    line-height: 1.45;
}
QLabel#planProgressTitle {
    color: #0c2a4a;
    font-size: 13px;
    font-weight: 900;
}
QLabel#planProgressPercent {
    color: #166534;
    font-size: 13px;
    font-weight: 900;
}
QLabel#planCurrentStepCallout {
    background: #f7fafc;
    border: 1px solid #dbe5ea;
    border-radius: 8px;
    color: #52677a;
    font-size: 13px;
    font-weight: 850;
    padding: 9px 11px;
}
QLabel#planCurrentStepCallout[hasCurrentStep="true"] {
    background: #eef9ff;
    border-color: #a9d5f7;
    color: #0e7490;
}
QLabel#planCurrentStepCallout[blocked="true"] {
    background: #fff8f1;
    border-color: #f1b87a;
    color: #92400e;
}
QProgressBar#planProgressBar {
    background: #dbe5ea;
    border: 0;
    border-radius: 4px;
}
QProgressBar#planProgressBar::chunk {
    background: #19bfc1;
    border-radius: 4px;
}
QFrame#planStepRow {
    background: transparent;
    border: 0;
    border-bottom: 1px solid #edf1f3;
}
QFrame#planStepRow[stepTone="current"] {
    background: #eef9ff;
    border: 1px solid #a9d5f7;
    border-radius: 8px;
}
QFrame#planStepRow[stepTone="blocked"] {
    background: #fff8f1;
    border: 1px solid #f1b87a;
    border-radius: 8px;
}
QLabel#planStepMarker {
    color: #94a3b8;
    font-size: 15px;
    font-weight: 900;
}
QLabel#planStepMarker[stepTone="done"] {
    color: #166534;
}
QLabel#planStepMarker[stepTone="current"] {
    color: #0e7490;
}
QLabel#planStepMarker[stepTone="blocked"] {
    color: #92400e;
}
QLabel#planStepTitle {
    color: #334e62;
    font-size: 12px;
    font-weight: 750;
}
QLabel#planStepDetail {
    color: #718291;
    font-size: 11px;
}
QLabel#planStepWaiting {
    color: #92400e;
    font-size: 11px;
    font-weight: 750;
}
QLabel#planStepState {
    color: #7b8996;
    font-size: 11px;
    font-weight: 750;
}
QLabel#planStepState[stepTone="done"] {
    color: #166534;
}
QLabel#planStepState[stepTone="current"] {
    color: #0e7490;
}
QLabel#planStepState[stepTone="blocked"] {
    color: #92400e;
}
QFrame#planApprovalPanel {
    background: #f1fbfb;
    border: 1px solid #bfe6e7;
    border-radius: 8px;
}
QLabel#planApprovalTitle {
    color: #0c2a4a;
    font-size: 13px;
    font-weight: 900;
}
QLabel#planApprovalSource {
    background: #e0f4f5;
    border-radius: 7px;
    color: #0b6f72;
    font-size: 10px;
    font-weight: 850;
    padding: 3px 7px;
}
QLabel#planApprovalSource[approvalState="incomplete"] {
    background: #fff0d5;
    color: #92400e;
}
QLabel#planApprovalHelper, QLabel#planApprovalActionNote {
    color: #667586;
    font-size: 11px;
}
QLabel#planApprovalMissing {
    background: #fff7e6;
    border: 1px solid #f2d399;
    border-radius: 7px;
    color: #92400e;
    font-size: 11px;
    font-weight: 750;
    padding: 7px 9px;
}
QFrame#planApprovalContract {
    background: #ffffff;
    border: 1px solid #cfe5e6;
    border-radius: 7px;
}
QLabel#planApprovalContractHeading {
    color: #0b6f72;
    font-size: 10px;
    font-weight: 900;
}
QLabel#planApprovalContractRequest {
    color: #0c2a4a;
    font-size: 13px;
    font-weight: 850;
}
QLabel#planApprovalContractReason {
    color: #667586;
    font-size: 11px;
}
QLabel#planApprovalContractItem, QLabel#planApprovalContractCode {
    background: #f5f8fa;
    border: 0;
    border-left: 3px solid #7ccfd0;
    color: #112033;
    font-size: 11px;
    padding: 7px 9px;
}
QLabel#planApprovalContractCode {
    font-family: Consolas, "Cascadia Mono", monospace;
}
QFrame#planApprovalLatest {
    background: #ffffff;
    border: 0;
    border-left: 3px solid #19bfc1;
    border-radius: 0;
}
QLabel#planApprovalLatestLabel {
    color: #0b6f72;
    font-size: 10px;
    font-weight: 850;
}
QLabel#planApprovalLatestText {
    color: #334e62;
    font-size: 12px;
    font-weight: 700;
}
QLabel#planApprovalInputLabel {
    color: #334e62;
    font-size: 11px;
    font-weight: 850;
}
QTextEdit#planApprovalInput {
    background: #ffffff;
    border: 1px solid #cad8e0;
    border-radius: 8px;
    color: #112033;
    padding: 8px;
    selection-background-color: #bdeced;
    selection-color: #0c2a4a;
}
QTextEdit#planApprovalInput:focus {
    border: 2px solid #19bfc1;
}
QPushButton#planApprovalSubmit {
    background: palette(highlight);
    border: 1px solid #0b6f72;
    border-radius: 8px;
    color: palette(highlighted-text);
    min-height: 44px;
    padding: 7px 14px;
    font-size: 12px;
    font-weight: 850;
}
QPushButton#planApprovalSubmit:hover {
    background: palette(highlight);
    border-color: #0b7476;
}
QPushButton#planApprovalSubmit:focus {
    border: 2px solid #0c2a4a;
}
QPushButton#planApprovalSubmit:disabled {
    background: #cad8e0;
    border-color: #cad8e0;
    color: #334e62;
}
QLabel#planApprovalNotice {
    border-radius: 7px;
    font-size: 11px;
    font-weight: 750;
    padding: 7px 9px;
}
QLabel#planApprovalNotice[noticeTone="pending"] {
    background: #eef9ff;
    color: #0e7490;
}
QLabel#planApprovalNotice[noticeTone="success"] {
    background: #eaf8ef;
    color: #166534;
}
QLabel#planApprovalNotice[noticeTone="warning"] {
    background: #fff7e6;
    color: #92400e;
}
QLabel#planApprovalNotice[noticeTone="error"] {
    background: #fff7e6;
    color: #92400e;
}
QLabel#planMetadataSummary {
    background: #f7fafc;
    border: 1px solid #e1e8ec;
    border-radius: 7px;
    color: #52677a;
    font-size: 11px;
    padding: 6px 8px;
}
QPushButton#planMetadataToggle {
    background: transparent;
    border: 0;
    border-radius: 6px;
    color: #52677a;
    min-height: 30px;
    padding: 3px 8px;
    text-align: left;
    font-size: 11px;
    font-weight: 800;
}
QPushButton#planMetadataToggle:hover {
    background: #eaf8f9;
    color: #0b6f72;
}
QFrame#planMetadataItem {
    background: #fbfdff;
    border: 1px solid #e5ebef;
    border-radius: 7px;
    padding: 7px;
}
QFrame#fieldRow {
    background: transparent;
    border: 0;
}
QLabel#fieldKey {
    color: #7b8996;
    font-size: 11px;
    font-weight: 800;
}
QLabel#fieldValue {
    color: #334e62;
    line-height: 1.45;
}
QFrame#statusTable {
    background: #ffffff;
    border: 1px solid #d6e2e8;
    border-radius: 8px;
}
QLabel#statusTableHeader {
    background: #eaf8f9;
    border-right: 1px solid #d3e2e6;
    border-bottom: 1px solid #d3e2e6;
    color: #0c2a4a;
    font-weight: 800;
    padding: 6px 9px;
}
QLabel#statusTableKey {
    background: #f5f8fa;
    border-right: 1px solid #e1e8ec;
    border-bottom: 1px solid #e1e8ec;
    color: #52677a;
    font-weight: 700;
    padding: 5px 9px;
}
QLabel#statusTableValue {
    background: #ffffff;
    border-bottom: 1px solid #e1e8ec;
    color: #334e62;
    padding: 5px 9px;
}
QFrame#footerBar {
    background: #ffffff;
    border-top: 1px solid #dbe5ea;
}
QLabel#footer {
    background: transparent;
    border: 0;
    color: #718291;
    font-size: 12px;
    padding: 0;
}
QPushButton#primaryButton {
    background: #eaf8f9;
    border: 1px solid #bde4e6;
    border-radius: 8px;
    color: #0b6f72;
    min-width: 40px;
    max-width: 40px;
    min-height: 36px;
    max-height: 36px;
    padding: 4px;
}
QPushButton#primaryButton:hover {
    background: #eaf8f9;
    border-color: #bde4e6;
}
QPushButton#primaryButton:focus {
    border: 2px solid #19bfc1;
}
QPushButton#viewButton:pressed, QPushButton#routeButton:pressed,
QPushButton#iconButton:pressed, QPushButton#primaryButton:pressed,
QPushButton#actionButton:pressed, QPushButton#planMetadataToggle:pressed,
QPushButton#pluginSettingsButton:pressed {
    background: #bdeced;
    color: #0c2a4a;
}
QPushButton#planApprovalSubmit:pressed {
    background: #0b6f72;
    color: #ffffff;
}
"""
