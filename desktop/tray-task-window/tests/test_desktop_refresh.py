from __future__ import annotations

import sys
import threading
import unittest
from pathlib import Path

TRAY_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(TRAY_ROOT))

from rabiroute_tray.desktop_refresh import DesktopRefreshService
from rabiroute_tray.desktop_read_model import plan_snapshot_from_manager
from rabiroute_tray.manager_client import ManagerSnapshot


class _ApiManager:
    manager_url = "http://127.0.0.1:8790"

    def __init__(self) -> None:
        self.calls: list[tuple[str, str]] = []
        self.fail_plans = False

    def snapshot(self) -> ManagerSnapshot:
        self.calls.append(("snapshot", ""))
        return ManagerSnapshot(
            connected=True,
            manager_url=self.manager_url,
            meta={},
            gateways=[{"id": "route-1", "agentRoleId": "Rabi", "enabled": True, "running": True}],
        )

    def role_plans(self, role_id: str) -> list[dict]:
        self.calls.append(("plans", role_id))
        if self.fail_plans:
            raise OSError("plans unavailable")
        return [
            {
                "id": "plan-1",
                "title": "API plan",
                "status": "design-review-key",
                "archiveStatus": "未归档",
                "presentation": {
                    "status": "design-review-key",
                    "label": "设计复核",
                    "labelEn": "Design review",
                    "description": "等待设计负责人复核",
                    "descriptionEn": "Waiting for design owner review",
                    "tone": "custom-review",
                    "statusLevel": 17,
                    "views": ["current", "plans"],
                    "palette": {
                        "accent": "#ef6c52",
                        "background": "#fff1ed",
                        "foreground": "#b42318",
                    },
                },
                "steps": [],
                "keywords": [],
            },
            {
                "id": "plan-2",
                "title": "API QA plan",
                "status": "等待 QA",
                "archiveStatus": "未归档",
                "presentation": {
                    "status": "等待 QA",
                    "label": "等待 QA",
                    "labelEn": "Awaiting QA",
                    "description": "等待 QA 验收",
                    "descriptionEn": "Awaiting QA acceptance",
                    "tone": "qa",
                    "statusLevel": 5,
                    "views": ["current", "plans"],
                    "palette": {
                        "accent": "#8e63c7",
                        "background": "#f3e8ff",
                        "foreground": "#7e22ce",
                    },
                    "approval": {
                        "state": "ready",
                        "enabled": True,
                        "label": "审批执行合同",
                        "helper": "核对具体范围后审批",
                        "stepId": "verify",
                        "missing": [],
                        "contract": {
                            "request": "批准运行验收。",
                            "reason": "需要人工确认结果。",
                            "files": [{
                                "path": "src/example.ts",
                                "action": "modify",
                                "change": "更新验收逻辑。",
                            }],
                            "commands": [{
                                "command": "npm test",
                                "purpose": "运行回归测试。",
                                "expectedEffect": "只产生测试输出。",
                            }],
                            "changes": [],
                            "validation": ["确认测试通过。"],
                            "rollback": ["失败时回退文件。"],
                            "outOfScope": ["不提交、不推送。"],
                        },
                    },
                },
                "approval": {
                    "count": 1,
                    "latest": {
                        "text": "补充回归范围",
                        "createdAt": "2026-07-24T12:00:00.000Z",
                        "deliveryStatus": "delivered",
                    },
                },
                "steps": [],
                "keywords": [],
            },
            {
                "id": "plan-3",
                "title": "API external wait plan",
                "status": "分析中",
                "archiveStatus": "未归档",
                "presentation": {
                    "status": "分析中",
                    "label": "分析中",
                    "labelEn": "Analyzing",
                    "description": "正在分析",
                    "descriptionEn": "Analysis in progress",
                    "tone": "analyzing",
                    "statusLevel": 3,
                    "views": ["current", "plans"],
                    "palette": {
                        "accent": "#f59e0b",
                        "background": "#fff7e6",
                        "foreground": "#a96008",
                    },
                    "approval": {
                        "state": "none",
                        "enabled": False,
                        "label": "无需审批",
                        "helper": "当前步骤没有声明人工审批门禁。",
                        "missing": [],
                    },
                },
                "steps": [],
                "keywords": [],
            },
            {
                "id": "plan-1784037085080",
                "title": "API package plan",
                "status": "等待打包",
                "archiveStatus": "未归档",
                "presentation": {
                    "status": "等待打包",
                    "label": "等待打包",
                    "labelEn": "Awaiting package",
                    "description": "等待目标包",
                    "descriptionEn": "Awaiting target package",
                    "tone": "waiting_package",
                    "statusLevel": 4,
                    "views": ["current", "plans"],
                    "palette": {
                        "accent": "#2563eb",
                        "background": "#eff6ff",
                        "foreground": "#1d4ed8",
                    },
                    "approval": {
                        "state": "none",
                        "enabled": False,
                        "label": "无需审批",
                        "helper": "当前步骤没有声明人工审批门禁。",
                        "missing": [],
                    },
                },
                "steps": [],
                "keywords": [],
            },
            {
                "id": "plan-discussion",
                "title": "API discussion plan",
                "status": "待讨论",
                "archiveStatus": "未归档",
                "currentStepId": "discuss",
                "presentation": {
                    "status": "待讨论",
                    "label": "待讨论",
                    "labelEn": "Awaiting discussion",
                    "description": "等待讨论",
                    "descriptionEn": "Awaiting discussion",
                    "tone": "discussion",
                    "statusLevel": 1,
                    "views": ["plans"],
                    "palette": {
                        "accent": "#d97706",
                        "background": "#fffbeb",
                        "foreground": "#92400e",
                    },
                    "approval": {
                        "state": "none",
                        "enabled": False,
                        "label": "无需审批",
                        "helper": "当前步骤没有声明人工审批门禁。",
                        "missing": [],
                    },
                },
                "steps": [{
                    "id": "discuss",
                    "title": "等待负责人讨论范围",
                    "status": "进行中",
                }],
                "keywords": [],
            },
        ]

    def role_memory(self, role_id: str) -> dict:
        self.calls.append(("memory", role_id))
        return {
            "recent": [{"id": "memory-1", "title": "API memory", "content": "detail", "keywords": []}],
            "consolidated": [],
        }

    def role_avatar(self, role_id: str) -> bytes | None:
        self.calls.append(("avatar", role_id))
        return b"avatar-bytes"


class DesktopRefreshServiceTest(unittest.TestCase):
    def test_plan_views_are_not_inferred_from_status_keys_or_archive_flags(self) -> None:
        snapshot = plan_snapshot_from_manager(Path("C:/repo"), None, "Rabi", [{
            "id": "custom-status",
            "title": "Custom status",
            "status": "looks-current-but-is-only-a-key",
            "archiveStatus": "未归档",
            "presentation": {
                "status": "looks-current-but-is-only-a-key",
                "label": "自定义阶段",
                "labelEn": "Custom phase",
                "description": "没有视图归属",
                "descriptionEn": "No view membership",
                "tone": "custom-phase",
                "statusLevel": 42,
                "views": [],
                "palette": {},
            },
        }])

        self.assertEqual(snapshot.current, [])
        self.assertEqual(snapshot.active, [])
        self.assertEqual(snapshot.archived, [])

    def test_builds_tray_read_model_exclusively_from_manager_apis(self) -> None:
        manager = _ApiManager()
        service = DesktopRefreshService(manager, Path("C:/repo"))  # type: ignore[arg-type]

        result = service.load(
            ManagerSnapshot(False, manager.manager_url, {}, []),
            "route-1",
            include_role_details=True,
        )

        self.assertTrue(result.manager.connected)
        self.assertEqual(result.plan_snapshot and result.plan_snapshot.current[0].title, "API plan")
        self.assertEqual(result.plan_snapshot and result.plan_snapshot.current[0].status, "design-review-key")
        self.assertEqual(result.plan_snapshot and result.plan_snapshot.current[0].display_status, "设计复核")
        self.assertEqual(result.plan_snapshot and result.plan_snapshot.current[0].display_status_en, "Design review")
        self.assertEqual(result.plan_snapshot and result.plan_snapshot.current[0].display_description, "等待设计负责人复核")
        self.assertEqual(result.plan_snapshot and result.plan_snapshot.current[0].display_tone, "custom-review")
        self.assertEqual(result.plan_snapshot and result.plan_snapshot.current[0].display_status_level, 17)
        self.assertEqual(result.plan_snapshot and result.plan_snapshot.current[0].display_views, ("current", "plans"))
        self.assertEqual(result.plan_snapshot and result.plan_snapshot.current[0].display_accent, "#ef6c52")
        self.assertEqual(result.plan_snapshot and result.plan_snapshot.current[0].display_background, "#fff1ed")
        self.assertEqual(result.plan_snapshot and result.plan_snapshot.current[0].display_foreground, "#b42318")
        self.assertEqual(
            result.plan_snapshot and [plan.title for plan in result.plan_snapshot.active],
            ["API plan", "API QA plan", "API external wait plan", "API package plan", "API discussion plan"],
        )
        qa_plan = result.plan_snapshot and result.plan_snapshot.active[1]
        self.assertTrue(qa_plan and qa_plan.approval_enabled)
        self.assertEqual(qa_plan and qa_plan.approval_state, "ready")
        self.assertEqual(qa_plan and qa_plan.approval_step_id, "verify")
        self.assertEqual(qa_plan and qa_plan.display_status, "等待 QA")
        self.assertEqual(qa_plan and qa_plan.approval_contract and qa_plan.approval_contract.request, "批准运行验收。")
        self.assertEqual(qa_plan and qa_plan.approval_contract and qa_plan.approval_contract.commands[0].command, "npm test")
        self.assertEqual(qa_plan and qa_plan.latest_approval_text, "补充回归范围")
        external_plan = result.plan_snapshot and result.plan_snapshot.active[2]
        self.assertEqual(external_plan and external_plan.display_status, "分析中")
        self.assertEqual(external_plan and external_plan.display_tone, "analyzing")
        self.assertEqual(external_plan and external_plan.display_status_level, 3)
        package_plan = result.plan_snapshot and result.plan_snapshot.active[3]
        self.assertEqual(package_plan and package_plan.display_status, "等待打包")
        self.assertEqual(package_plan and package_plan.display_tone, "waiting_package")
        self.assertEqual(package_plan and package_plan.display_status_level, 4)
        self.assertEqual(package_plan and package_plan.display_accent, "#2563eb")
        self.assertEqual(package_plan and package_plan.display_background, "#eff6ff")
        self.assertEqual(package_plan and package_plan.display_foreground, "#1d4ed8")
        discussion_plan = result.plan_snapshot and result.plan_snapshot.active[4]
        self.assertEqual(discussion_plan and discussion_plan.status, "待讨论")
        self.assertEqual(discussion_plan and discussion_plan.display_status, "待讨论")
        self.assertEqual(discussion_plan and discussion_plan.display_tone, "discussion")
        self.assertEqual(discussion_plan and discussion_plan.display_status_level, 1)
        self.assertEqual(result.context_snapshot and result.context_snapshot.recent_memory[0].title, "API memory")
        self.assertEqual(result.context_snapshot and result.context_snapshot.avatar_data, b"avatar-bytes")
        self.assertEqual(manager.calls[0], ("snapshot", ""))
        self.assertCountEqual(
            manager.calls[1:],
            [
                ("plans", "Rabi"),
                ("memory", "Rabi"),
                ("avatar", "Rabi"),
            ],
        )

    def test_three_independent_reads_share_one_visible_refresh(self) -> None:
        manager = _ApiManager()
        started = threading.Barrier(3, timeout=5)

        def together(method):
            def read(role_id):
                started.wait()
                return method(role_id)
            return read

        manager.role_plans = together(manager.role_plans)
        manager.role_memory = together(manager.role_memory)
        manager.role_avatar = together(manager.role_avatar)
        result = DesktopRefreshService(manager, Path("C:/repo")).load(
            ManagerSnapshot(False, manager.manager_url, {}, []), "route-1", True,
        )
        self.assertIsNotNone(result.plan_snapshot)
        self.assertIsNotNone(result.context_snapshot)
        self.assertEqual(len(manager.calls), 4)

    def test_repeat_refresh_reuses_workers_but_reads_current_data_and_closes(self) -> None:
        manager = _ApiManager()
        service = DesktopRefreshService(manager, TRAY_ROOT)
        self.addCleanup(service.close)
        snapshot = manager.snapshot()
        workers = []
        together = threading.Barrier(2, timeout=5)

        def observe(method):
            def wrapped(role_id):
                workers.append(threading.current_thread())
                together.wait()
                return method(role_id)
            return wrapped

        manager.role_plans = observe(manager.role_plans)
        manager.role_memory = observe(manager.role_memory)
        first = service.load(snapshot, "route-1", True)
        self.assertIsNotNone(first.plan_snapshot)
        self.assertIsNotNone(first.context_snapshot)
        manager.fail_plans = True
        second = service.load(snapshot, "route-1", True)
        self.assertIsNone(second.plan_snapshot)
        self.assertIsNotNone(second.context_snapshot)
        self.assertEqual(len(workers), 4)
        self.assertEqual(len(set(workers)), 2)
        self.assertNotIn(threading.current_thread(), workers)
        self.assertEqual(set(workers[:2]), set(workers[2:]))

        service.close()
        for worker in set(workers):
            worker.join(5)
            self.assertFalse(worker.is_alive())
        calls = list(manager.calls)
        service.load(snapshot, "route-1", True)
        self.assertEqual(manager.calls, calls)

    def test_close_during_snapshot_does_not_start_role_requests(self) -> None:
        manager = _ApiManager()
        service = DesktopRefreshService(manager, TRAY_ROOT)
        self.addCleanup(service.close)
        snapshot = manager.snapshot()

        def stop_during_snapshot():
            service.close()
            return snapshot

        manager.snapshot = stop_during_snapshot
        result = service.load(snapshot, "route-1", True)
        self.assertIsNone(result.context_snapshot)
        self.assertIsNone(result.plan_snapshot)
        self.assertEqual(manager.calls, [("snapshot", "")])

    def test_unbound_route_does_not_request_another_roles_details(self) -> None:
        manager = _ApiManager()
        manager.snapshot = lambda: ManagerSnapshot(True, manager.manager_url, {}, [{"id": "route-1"}])
        result = DesktopRefreshService(manager, Path("C:/repo")).load(
            ManagerSnapshot(False, manager.manager_url, {}, []), "route-1", True,
        )
        self.assertEqual(manager.calls, [])
        self.assertIsNone(result.context_snapshot)
        self.assertIsNone(result.plan_snapshot)
        self.assertTrue(result.manager.connected)

    def test_hidden_panel_requests_only_the_lightweight_manager_snapshot(self) -> None:
        manager = _ApiManager()
        service = DesktopRefreshService(manager, Path("C:/repo"))  # type: ignore[arg-type]

        result = service.load(
            ManagerSnapshot(False, manager.manager_url, {}, []),
            "route-1",
            include_role_details=False,
        )

        self.assertIsNone(result.plan_snapshot)
        self.assertIsNone(result.context_snapshot)
        self.assertEqual(manager.calls, [("snapshot", "")])

    def test_role_api_failure_keeps_manager_online_and_preserves_cached_ui_data(self) -> None:
        manager = _ApiManager()
        manager.fail_plans = True
        service = DesktopRefreshService(manager, Path("C:/repo"))  # type: ignore[arg-type]

        result = service.load(
            ManagerSnapshot(False, manager.manager_url, {}, []),
            "route-1",
            include_role_details=True,
        )

        self.assertTrue(result.manager.connected)
        self.assertIn("plans unavailable", result.manager.error)
        self.assertIsNone(result.plan_snapshot)
        self.assertEqual(result.context_snapshot.recent_memory[0].title, "API memory")

    def test_memory_or_avatar_failure_still_applies_the_new_approval_step(self) -> None:
        def failed(_role):
            raise OSError("read interrupted")

        for key in ("role_memory", "role_avatar"):
            with self.subTest(key=key):
                manager = _ApiManager()
                setattr(manager, key, failed)
                result = DesktopRefreshService(manager, Path("C:/repo")).load(
                    ManagerSnapshot(False, manager.manager_url, {}, []), "route-1", True,
                )
                self.assertEqual(result.plan_snapshot.active[1].approval_step_id, "verify")
                self.assertIn("read interrupted", result.manager.error)
                if key == "role_memory":
                    self.assertIsNone(result.context_snapshot)
                else:
                    self.assertEqual(result.context_snapshot.recent_memory[0].title, "API memory")


if __name__ == "__main__":
    unittest.main()
