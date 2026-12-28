from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path

from .app_paths import role_id_from_gateway
from .desktop_models import PlanSnapshot, RoleContextSnapshot
from .desktop_read_model import context_snapshot_from_manager, plan_snapshot_from_manager
from .manager_client import ManagerClient, ManagerSnapshot


@dataclass(frozen=True)
class DesktopRefreshResult:
    manager: ManagerSnapshot
    selected_gateway: dict | None
    plan_snapshot: PlanSnapshot | None
    context_snapshot: RoleContextSnapshot | None


class DesktopRefreshService:
    """Loads the complete desktop read model without depending on Qt or UI state."""

    def __init__(
        self,
        manager: ManagerClient,
        project_root: Path,
    ) -> None:
        self.manager = manager
        self.project_root = project_root
        # Workers start on the first visible refresh. Reuse them for this tray only.
        self._readers: ThreadPoolExecutor | None = ThreadPoolExecutor(max_workers=2, thread_name_prefix="tray-role")

    def close(self) -> None:
        readers, self._readers = self._readers, None
        if readers is not None:
            readers.shutdown(wait=False, cancel_futures=True)

    def load(
        self,
        previous_manager: ManagerSnapshot,
        selected_gateway_id: str,
        include_role_details: bool,
    ) -> DesktopRefreshResult:
        readers = self._readers
        if readers is None:
            return DesktopRefreshResult(previous_manager, None, None, None)
        try:
            incoming = self.manager.snapshot()
            manager_snapshot = retain_last_gateway_snapshot(previous_manager, incoming)
            selected_gateway = (
                gateway_by_id(manager_snapshot.gateways, selected_gateway_id)
                or manager_snapshot.selected_gateway
            )
            if selected_gateway is None:
                return DesktopRefreshResult(manager_snapshot, None, None, None)

            if not include_role_details or self._readers is None:
                return DesktopRefreshResult(manager_snapshot, selected_gateway, None, None)

            role_id = role_id_from_gateway(selected_gateway, "")
            if not role_id:
                return DesktopRefreshResult(
                    _with_refresh_error(manager_snapshot, "当前航线未绑定角色。"), selected_gateway, None, None,
                )
            # The tray admits one refresh at a time. Read the three independent resources
            # together, keeping successful updates when a sibling request fails.
            plans = readers.submit(self.manager.role_plans, role_id)
            memory = readers.submit(self.manager.role_memory, role_id)
            try:
                avatar_data = self.manager.role_avatar(role_id)
            except Exception as error:
                avatar_data = None
                manager_snapshot = _with_refresh_error(manager_snapshot, f"Avatar unavailable: {error}")
            try:
                plan_snapshot = plan_snapshot_from_manager(self.project_root, selected_gateway, role_id, plans.result())
            except Exception as error:
                plan_snapshot = None
                manager_snapshot = _with_refresh_error(manager_snapshot, f"Plans unavailable: {error}")
            try:
                context_snapshot = context_snapshot_from_manager(
                    self.project_root, selected_gateway, role_id, memory.result(), avatar_data,
                )
            except Exception as error:
                context_snapshot = None
                manager_snapshot = _with_refresh_error(manager_snapshot, f"Memory unavailable: {error}")
            return DesktopRefreshResult(manager_snapshot, selected_gateway, plan_snapshot, context_snapshot)
        except Exception as error:
            return self.unexpected_failure(error)

    def unexpected_failure(self, error: Exception) -> DesktopRefreshResult:
        return DesktopRefreshResult(
            manager=ManagerSnapshot(
                connected=False,
                manager_url=self.manager.manager_url,
                meta={},
                gateways=[],
                error=f"unexpected desktop refresh failure: {error}",
            ),
            selected_gateway=None,
            plan_snapshot=None,
            context_snapshot=None,
        )


def gateway_by_id(gateways: list[dict], gateway_id: str) -> dict | None:
    if not gateway_id:
        return None
    for gateway in gateways:
        if str(gateway.get("id") or "") == gateway_id:
            return gateway
    return None


def retain_last_gateway_snapshot(previous: ManagerSnapshot, incoming: ManagerSnapshot) -> ManagerSnapshot:
    if not incoming.connected or incoming.gateways or not incoming.error or not previous.gateways:
        return incoming
    return ManagerSnapshot(
        connected=True,
        manager_url=incoming.manager_url,
        meta=incoming.meta or previous.meta,
        gateways=list(previous.gateways),
        error=incoming.error,
        active_session_count=incoming.active_session_count,
    )


def _with_refresh_error(snapshot: ManagerSnapshot, error: str) -> ManagerSnapshot:
    combined_error = "; ".join(part for part in (snapshot.error, error) if part)
    return ManagerSnapshot(
        connected=snapshot.connected,
        manager_url=snapshot.manager_url,
        meta=snapshot.meta,
        gateways=snapshot.gateways,
        error=combined_error,
        active_session_count=snapshot.active_session_count,
    )
