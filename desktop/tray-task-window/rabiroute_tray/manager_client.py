from __future__ import annotations

from .timeout_settings import get_timeout_seconds, configure_timeouts

import json
import re
import uuid
import io
import wave
from dataclasses import dataclass
from datetime import datetime
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlsplit
from urllib.request import Request, urlopen

from .plugin_catalog import (
    DesktopPluginCatalog,
    DesktopPluginCatalogCache,
    DesktopExtensionRegistry,
    DesktopPluginSettingsSection,
    DesktopPluginStatusCard,
    create_builtin_desktop_extension_registry,
)


@dataclass(frozen=True)
class ManagerSnapshot:
    connected: bool
    manager_url: str
    meta: dict[str, Any]
    gateways: list[dict[str, Any]]
    error: str = ""
    active_session_count: int | None = None

    @property
    def selected_gateway(self) -> dict[str, Any] | None:
        if not self.gateways:
            return None
        enabled_gateways = [gateway for gateway in self.gateways if gateway.get("enabled") is True]
        if len(enabled_gateways) == 1:
            return enabled_gateways[0]
        for gateway in self.gateways:
            if gateway.get("agentRoleId") == "Rabi":
                return gateway
        return self.gateways[0]


@dataclass(frozen=True)
class ManualTriggerResult:
    ok: bool
    message: str = ""


@dataclass(frozen=True)
class RolePanelSendResult:
    ok: bool
    message: str = ""
    uncertain: bool = False
    queued: bool = False
    not_sent: bool = False


@dataclass(frozen=True)
class SelectionSpeechSettings:
    enabled: bool = False
    advanced: bool = False
    model: str = ""
    read_aloud_enabled: bool = True
    compute_device_id: str | None = None
    voice: str = ""
    speed: float | None = None
    language: str = ""
    instructions: str = ""
    emotion: str = ""


@dataclass(frozen=True)
class DesktopSettings:
    screenshot_enabled: bool = False
    screenshot_shortcut: str = "Ctrl+Shift+S"
    screenshot_clipboard_shortcut: str = "Ctrl+Alt+V"
    screenshot_auto_copy: bool = True
    autostart: bool = False
    autostart_configured: bool = False
    theme: str = "system"
    custom_theme: dict[str, Any] | None = None
    screenshot_text_style: dict[str, Any] | None = None


@dataclass(frozen=True)
class DesktopPluginStatusResult:
    card: DesktopPluginStatusCard
    payload: dict[str, Any] | None = None
    error: str = ""


@dataclass(frozen=True)
class DesktopPluginSettingsResult:
    section: DesktopPluginSettingsSection
    settings: object | None = None
    error: str = ""


@dataclass(frozen=True)
class DesktopPluginSurfaceSnapshot:
    catalog: DesktopPluginCatalog
    statuses: tuple[DesktopPluginStatusResult, ...] = ()
    settings: tuple[DesktopPluginSettingsResult, ...] = ()




@dataclass(frozen=True)
class SpeechActionResult:
    ok: bool
    message: str = ""


@dataclass(frozen=True)
class PlanFeedbackSubmitResult:
    ok: bool
    delivery_status: str = ""
    message: str = ""
    revision_conflict: bool = False
    uncertain: bool = False


def screenshot_session_title(delivery_id: str) -> str:
    """A new screenshot session is named after the moment it was started, in local time."""
    return f"截图投递 {datetime.now().strftime('%Y-%m-%d %H:%M:%S')} · {delivery_id[:8]}"


class ManagerClient:
    def __init__(
        self,
        manager_url: str,
        *,
        application_generation_id: str,
        manager_instance_id: str,
        timeout_seconds: float = 3.0,
        extension_registry: DesktopExtensionRegistry | None = None,
    ) -> None:
        self.manager_url = manager_url.rstrip("/")
        self.application_generation_id = application_generation_id
        self.manager_instance_id = manager_instance_id
        self.timeout_seconds = timeout_seconds
        self.desktop_extension_registry = extension_registry or create_builtin_desktop_extension_registry()
        self._desktop_plugin_catalog_cache = DesktopPluginCatalogCache(self.desktop_extension_registry)
        self._desktop_plugin_catalog_cache.observe_manager_identity(
            f"{self.application_generation_id}:{self.manager_instance_id}"
        )

    def _identity_error(self, meta: object) -> str:
        if not isinstance(meta, dict):
            return "Manager /meta did not return an object."
        actual_generation = str(meta.get("applicationGenerationId") or "").strip()
        actual_manager = str(meta.get("managerInstanceId") or "").strip()
        if actual_generation != self.application_generation_id:
            return (
                "Manager application generation mismatch: "
                f"expected {self.application_generation_id}, received {actual_generation or '<missing>'}."
            )
        if actual_manager != self.manager_instance_id:
            return (
                "Manager instance mismatch: "
                f"expected {self.manager_instance_id}, received {actual_manager or '<missing>'}."
            )
        configure_timeouts(meta.get("timeoutOverrides", {}))
        return ""

    def snapshot(self) -> ManagerSnapshot:
        try:
            meta = self._get_json("/meta")
        except (OSError, URLError, TimeoutError, json.JSONDecodeError) as error:
            return ManagerSnapshot(
                connected=False,
                manager_url=self.manager_url,
                meta={},
                gateways=[],
                error=str(error),
            )

        identity_error = self._identity_error(meta)
        if identity_error:
            return ManagerSnapshot(
                connected=False,
                manager_url=self.manager_url,
                meta=meta if isinstance(meta, dict) else {},
                gateways=[],
                error=identity_error,
            )

        active_session_count = self._active_codex_session_count()
        try:
            gateway_payload = self._get_json("/gateways?summary=1")
            manager_rows = gateway_payload.get("data", {}).get("manager", [])
            gateways = manager_rows if isinstance(manager_rows, list) else []
            return ManagerSnapshot(
                connected=True,
                manager_url=self.manager_url,
                meta=meta if isinstance(meta, dict) else {},
                gateways=[row for row in gateways if isinstance(row, dict)],
                active_session_count=active_session_count,
            )
        except (OSError, URLError, TimeoutError, json.JSONDecodeError) as error:
            return ManagerSnapshot(
                connected=True,
                manager_url=self.manager_url,
                meta=meta if isinstance(meta, dict) else {},
                gateways=[],
                error=f"gateway status unavailable: {error}",
                active_session_count=active_session_count,
            )

    def _active_codex_session_count(self) -> int | None:
        # Use the same authorized snapshot as Agent activity. Local scope also includes LAN nodes.
        try:
            payload = self._get_json("/api/agent/thread-directory?scope=local&provider=codex&state=running&limit=200")
        except (OSError, URLError, TimeoutError, json.JSONDecodeError):
            return None
        data = payload.get("data")
        if not isinstance(data, dict) or not isinstance(data.get("sources"), list) or not isinstance(data.get("threads"), list):
            return None
        hosts = [row for row in data["sources"] if isinstance(row, dict) and row.get("host") is True]
        if len(hosts) != 1 or hosts[0].get("state") != "ready" or not hosts[0].get("activityComplete"):
            return None
        source_id = hosts[0].get("sourceId")
        if not source_id or data.get("nextOffset") is not None:
            return None
        return sum(1 for row in data["threads"] if isinstance(row, dict) and row.get("sourceId") == source_id)

    def manual_trigger(
        self,
        gateway_id: str,
        trigger_id: str,
        trigger_name: str,
        message: str,
        route_kind: str = "manual_trigger",
        rule_id: str | None = None,
    ) -> ManualTriggerResult:
        try:
            encoded_gateway_id = quote(gateway_id, safe="")
            self._post_json(
                f"/gateways/{encoded_gateway_id}/manual-trigger",
                {
                    "triggerId": trigger_id,
                    "triggerName": trigger_name,
                    "message": message,
                    "routeKind": route_kind,
                    "ruleId": rule_id or trigger_id,
                },
                timeout_seconds=get_timeout_seconds("desktop.manager.mutation", 45),
            )
            return ManualTriggerResult(ok=True)
        except HTTPError as error:
            return ManualTriggerResult(ok=False, message=self._error_message(error))
        except (OSError, URLError, TimeoutError, json.JSONDecodeError) as error:
            return ManualTriggerResult(ok=False, message=str(error))

    def role_plans(self, role_id: str) -> list[dict[str, Any]]:
        encoded_role_id = quote(role_id, safe="")
        payload = self._get_json(f"/api/roles/{encoded_role_id}/plans")
        data = payload.get("data")
        if not isinstance(data, list):
            raise ValueError("Manager plans response does not contain a data list.")
        return [item for item in data if isinstance(item, dict)]

    def role_memory(self, role_id: str) -> dict[str, Any]:
        encoded_role_id = quote(role_id, safe="")
        payload = self._get_json(f"/api/roles/{encoded_role_id}/memory")
        data = payload.get("data")
        if not isinstance(data, dict):
            raise ValueError("Manager memory response does not contain a data object.")
        return data

    def role_avatar(self, role_id: str) -> bytes | None:
        encoded_role_id = quote(role_id, safe="")
        try:
            return self._get_bytes(f"/api/roles/{encoded_role_id}/avatar")
        except HTTPError as error:
            if error.code == 404:
                return None
            raise

    def send_role_panel_message(
        self,
        gateway_id: str,
        text: str,
        attachments: list[dict[str, Any]] | None = None,
    ) -> RolePanelSendResult:
        try:
            self._post_json(
                "/api/role-panel/messages",
                {
                    "gatewayId": gateway_id,
                    "text": text,
                    "attachments": attachments or [],
                },
                timeout_seconds=get_timeout_seconds("desktop.manager.mutation", 45),
            )
            return RolePanelSendResult(ok=True)
        except HTTPError as error:
            return RolePanelSendResult(ok=False, message=self._error_message(error))
        except (OSError, URLError, TimeoutError, json.JSONDecodeError) as error:
            return RolePanelSendResult(ok=False, message=str(error))

    def screenshot_preferences(self) -> dict[str, Any]:
        data = self._get_json("/api/desktop/settings").get("data", {})
        return data.get("screenshotComposer", {})

    def save_screenshot_preferences(self, patch: dict[str, Any]) -> dict[str, Any]:
        request = Request(f"{self.manager_url}/api/desktop/settings", method="PATCH",
                          data=json.dumps({"screenshotComposer": patch}).encode("utf-8"),
                          headers={"content-type": "application/json", **self._generation_headers()})
        try:
            with urlopen(request, timeout=self.timeout_seconds) as response:
                payload = json.loads(response.read().decode("utf-8"))
        except (OSError, URLError, TimeoutError, ValueError):
            # A response can be lost after the owner commits. Inspect the same fields without replaying the PATCH.
            current = self.screenshot_preferences()
            if all(current.get(key) == value for key, value in patch.items()):
                return current
            raise
        if payload.get("code") != 0:
            raise ValueError(payload.get("message") or "截图偏好保存失败")
        return payload["data"]["screenshotComposer"]

    def _generation_headers(self) -> dict[str, str]:
        return {"x-rabiroute-expected-application-generation-id": self.application_generation_id,
                "x-rabiroute-expected-manager-instance-id": self.manager_instance_id}

    def screenshot_agents(self) -> list[dict[str, str]]:
        payload = self._get_json("/api/agent-adapters/catalog")
        adapters = payload.get("data", {}).get("adapters", [])
        return [{"provider": row["type"], "label": row.get("label") or row["type"]}
                for row in adapters if row.get("capabilities", {}).get("managedTasks", {}).get("agentThreads") is True
                and row.get("capabilities", {}).get("managedTasks", {}).get("imageAttachments") is True]

    def screenshot_threads(self, provider: str, query: str = "", offset: int = 0) -> dict[str, Any]:
        return self._post_json("/api/agent/threads", {"action": "list", "agentAdapter": provider,
            "agentTargetId": f"local:{provider}", "query": query, "offset": offset, "limit": 30},
            timeout_seconds=get_timeout_seconds("desktop.manager.operation", 120), headers=self._generation_headers())

    def screenshot_projects(self, provider: str) -> list[str]:
        """Projects an Agent end can start a new session in, read from its own scan metadata."""
        path = f"/api/agent-adapters/scan/{quote(provider, safe='')}"
        payload = self._get_json(path, timeout_seconds=get_timeout_seconds("desktop.manager.operation", 120))
        agent = (payload.get("agents") or {}).get(provider) or {}
        projects = [str(row.get("path") or "").strip() for row in agent.get("projects") or [] if isinstance(row, dict)]
        projects = [project for project in projects if project]
        if projects:
            return list(dict.fromkeys(projects))
        return [str(path).strip() for path in payload.get("cwdOptions") or [] if str(path).strip()]

    def _prepare_screenshot_delivery(self, provider: str) -> RolePanelSendResult | None:
        if provider != "codex" or urlsplit(self.manager_url).hostname not in ("127.0.0.1", "::1", "localhost"):
            return None
        try:
            result = self._post_json("/api/agent-adapters/codex-desktop-repair/before-delivery",
                                     timeout_seconds=get_timeout_seconds("desktop.manager.operation", 120),
                                     headers=self._generation_headers())
            if result.get("code") == 0:
                return None
            reason = result.get("message") or "连接器未返回修复结果"
        except HTTPError as error:
            if error.code == 404:  # Older Managers and non-Windows hosts use ordinary delivery.
                return None
            reason = self._error_message(error)
        except (OSError, ValueError) as error:
            reason = f"尚未确认连接是否恢复。{error}"
        return RolePanelSendResult(ok=False, message=f"Codex 直连修复未完成，草稿尚未发送。{reason}")

    def create_screenshot_session(self, target: dict[str, str], text: str, image_paths: tuple[str, ...], delivery_id: str) -> RolePanelSendResult:
        """Create a session in the chosen project with the draft as its first turn."""
        repair_failure = self._prepare_screenshot_delivery(target["provider"])
        if repair_failure is not None:
            return repair_failure
        try:
            payload = self._post_json("/api/agent/threads", {"action": "create", "agentAdapter": target["provider"],
                "agentTargetId": f"local:{target['provider']}", "title": target.get("title") or screenshot_session_title(delivery_id),
                "cwd": target["cwd"], "prompt": text or "请查看附上的截图。", "imagePaths": list(image_paths),
                "deliveryId": delivery_id, "createIfMissing": False},
                timeout_seconds=get_timeout_seconds("desktop.manager.operation", 120), headers=self._generation_headers())
            thread = payload.get("thread") or {}
            initial_status = thread.get("initialTurnStatus") or payload.get("initialTurnStatus")
            accepted = payload.get("code") == 0 and not payload.get("error")
            # Codex nests the first-turn receipt inside the thread. WorkBuddy's
            # created state itself confirms that the first message was accepted.
            if accepted and (initial_status == "started" or
                             target["provider"] == "workbuddy" and payload.get("state") == "created"):
                return RolePanelSendResult(ok=True)
            message = thread.get("initialTurnError") or payload.get("initialTurnError") or payload.get("message")
            thread_id = thread.get("id")
            if thread_id:
                message = f"会话 {thread_id} 已创建，首条消息未确认。{message or ''}"
            return RolePanelSendResult(ok=False, message=str(message or payload.get("status") or "新建会话未确认"),
                uncertain=payload.get("uncertain") is True or bool(thread_id) or payload.get("state") == "pending")
        except HTTPError as error:
            try:
                failure = json.loads(error.read().decode("utf-8"))
            except (OSError, ValueError):
                failure = {}
            reservation = failure.get("reservation") or {}
            detail = reservation.get("error") or failure.get("message") or error
            return RolePanelSendResult(ok=False, message=str(detail),
                uncertain=error.code >= 500 or failure.get("uncertain") is True or bool(reservation.get("threadId")))
        except (OSError, URLError, TimeoutError, ValueError) as error:
            return RolePanelSendResult(ok=False, message=f"新建会话结果待核对（{delivery_id}）：{error}", uncertain=True)

    def send_screenshot_to_thread(self, target: dict[str, str], text: str, image_paths: tuple[str, ...], delivery_id: str) -> RolePanelSendResult:
        return self.send_thread_message(target, text or "请查看附上的截图。", image_paths, delivery_id)

    @staticmethod
    def _thread_endpoint(target: dict[str, str]):
        default = "local:" + target["provider"]
        if "sourceId" not in target:
            return "/api/agent/threads", {"agentTargetId": default}
        device = target.get("deviceId")
        if not target["sourceId"] or not target.get("agentId") or not target.get("threadId"):
            raise ValueError("会话来源不完整，请在原会话中继续。")
        if target.get("owner") == "instance" and target.get("instanceId"):
            binding = {"instanceId": target["instanceId"], "agentId": target["agentId"]}
            if device:
                binding["ownerDeviceId"] = device
            return "/api/agent/threads", {"instanceBinding": binding}
        if target.get("owner") != "host" or device in (".", ".."):
            raise ValueError("无法确定原会话的设备。")
        prefix = f"/api/rabilink/peer/http/{quote(device, safe='')}/manager" if device else ""
        return prefix + "/api/agent/threads", {"agentTargetId": target["agentId"]}

    def send_thread_message(self, target: dict[str, str], text: str, image_paths: tuple[str, ...], delivery_id: str,
                            *, prepare_desktop: bool = True, timeout_seconds: float | None = None) -> RolePanelSendResult:
        try:
            endpoint, owner = self._thread_endpoint(target)
        except ValueError as error:
            return RolePanelSendResult(ok=False, message=str(error))
        if target.get("deviceId") or "instanceBinding" in owner:
            if image_paths:
                return RolePanelSendResult(ok=False, message="请在原会话中上传跨设备附件。")
        elif prepare_desktop:
            repair_failure = self._prepare_screenshot_delivery(target["provider"])
            if repair_failure is not None:
                return repair_failure
        try:
            payload = self._post_json(endpoint, {"action": "send", "agentAdapter": target["provider"],
                **owner, "threadId": target["threadId"], "cwd": target.get("cwd", ""),
                "prompt": text, "imagePaths": list(image_paths), "deliveryId": delivery_id, "createIfMissing": False},
                timeout_seconds=timeout_seconds or get_timeout_seconds("desktop.manager.operation", 120),
                headers=self._generation_headers())
            return RolePanelSendResult(ok=payload.get("code") == 0 and payload.get("ok") is True,
                message=str(payload.get("message") or payload.get("status") or "请核对原投递回执后再发送"),
                uncertain=payload.get("uncertain") is True or payload.get("status") in ("delivery_unconfirmed", "delivered_tracking_failed"))
        except HTTPError as error:
            try:
                failure = json.loads(error.read().decode("utf-8"))
            except (OSError, ValueError):
                failure = {}
            if error.code == 503:
                original = self._read_screenshot_delivery(target, delivery_id)
                if original is not None:
                    return original
            detail = failure.get("error")
            reason = detail.get("message") if isinstance(detail, dict) else None
            return RolePanelSendResult(ok=False, message=str(failure.get("message") or reason or error),
                uncertain=error.code >= 500 or failure.get("uncertain") is True
                or failure.get("status") in ("delivery_unconfirmed", "delivered_tracking_failed"))
        except (OSError, URLError, TimeoutError, ValueError) as error:
            return RolePanelSendResult(ok=False, message=f"投递结果待核对（{delivery_id}）：{error}", uncertain=True)

    def read_thread_delivery(self, target: dict[str, str], delivery_id: str) -> RolePanelSendResult | None:
        """Read the original receipt without dispatching a message or starting repair."""
        return self._read_screenshot_delivery(target, delivery_id, timeout=get_timeout_seconds("desktop.manager.request", 10))

    def _read_screenshot_delivery(self, target: dict[str, str], delivery_id: str, *, timeout: float = 2) -> RolePanelSendResult | None:
        try:
            endpoint, _ = self._thread_endpoint(target)
            prefix = endpoint.removesuffix("/api/agent/threads")
            caller = self._get_json(f"{prefix}/api/agent/deliveries/caller/{quote(delivery_id, safe='')}", timeout_seconds=timeout)
            original_id = (caller.get("data") or {}).get("deliveryId")
            if caller.get("code") != 0 or not isinstance(original_id, str) or not original_id:
                return None
            response = self._get_json(f"{prefix}/api/agent/deliveries/{quote(original_id, safe='')}", timeout_seconds=timeout)
        except (OSError, ValueError):
            return None
        record = response.get("data") or {}
        recipient = record.get("target") or {}
        if (response.get("code") != 0 or record.get("intentId") != delivery_id
                or recipient.get("provider") != target["provider"] or recipient.get("sessionId") != target["threadId"]):
            return None
        state = record.get("state")
        reason = record.get("reason")
        if state == "received":
            return RolePanelSendResult(ok=True)
        if state in ("queued", "sending", "awaiting_confirmation"):
            if state == "queued":
                message = f"已排队。{reason}" if reason else "已排队，等待目标会话接收。"
            else:
                message = "后台正在投递，等待目标会话确认。"
            return RolePanelSendResult(ok=False, message=message, uncertain=True, queued=True,
                                       not_sent=state == "queued" and record.get("errorCode") == "DELIVERY_NOT_SENT")
        if state in ("cancelled", "failed"):
            return RolePanelSendResult(ok=False, message=str(reason or "原投递已结束，目标会话未收到。"))
        if state == "blocked":
            return RolePanelSendResult(ok=False, message=str(reason or "原投递暂时无法继续。"), uncertain=True)
        return None

    def reconcile_screenshot_delivery(self, target: dict[str, str], delivery_id: str) -> RolePanelSendResult:
        original = self._read_screenshot_delivery(target, delivery_id)
        if original is not None:
            return original
        try:
            endpoint, owner = self._thread_endpoint(target)
            payload = self._post_json(endpoint, {"action": "reconcile_delivery", "agentAdapter": target["provider"],
                **owner, "threadId": target["threadId"], "deliveryId": delivery_id},
                timeout_seconds=get_timeout_seconds("desktop.manager.operation", 120), headers=self._generation_headers())
            return RolePanelSendResult(ok=payload.get("ok") is True and payload.get("code") == 0,
                message=str(payload.get("message") or payload.get("status") or "原投递仍待核对"), uncertain=True)
        except Exception as error:
            return RolePanelSendResult(ok=False, message=str(error), uncertain=True)

    def screenshot_asr_model(self) -> str:
        return self.screenshot_voice_settings()["model"]

    def screenshot_voice_settings(self) -> dict[str, Any]:
        timeout = get_timeout_seconds("desktop.manager.operation", 120)
        status = self._get_json("/api/speech/status", timeout_seconds=timeout).get("data", {})
        if status.get("state") != "online":
            raise ValueError("语音服务未就绪，请安装或启动 RabiSpeech，并配置本地模型或 API。")
        catalog = self._get_json("/api/speech/models", timeout_seconds=timeout).get("data", {}).get("models", [])
        models = [row for row in catalog if row.get("capability") == "asr"
                  and all(row.get(key) is True for key in ("installed", "enabled", "available"))]
        config = self._get_json("/api/speech/microphone/status", timeout_seconds=timeout).get("data", {}).get("config", {})
        requested = config.get("asrModel")
        selected = next((row for row in models if row.get("id") == requested), None)
        if selected is None and requested in (None, "", "default", "asr-local", "asr-api", "whisper-1"):
            provider = status.get("defaults", {}).get("asr")
            current = next((row.get("model") for row in status.get("providers", {}).get("asr", []) if row.get("id") == provider), None)
            selected = next((row for row in models if row.get("provider") == provider and row.get("model") == current), None)
        if selected is None:
            raise ValueError("没有已配置且可用的转录模型，请在语音服务中安装本地模型或配置 API。")
        return {"model": str(selected["id"]), "config": config}

    def transcribe_screenshot_audio(self, pcm: bytes, model: str, sample_rate: int) -> str:
        buffer = io.BytesIO()
        with wave.open(buffer, "wb") as audio:
            audio.setnchannels(1)
            audio.setsampwidth(2)
            audio.setframerate(sample_rate)
            audio.writeframes(pcm)
        boundary = uuid.uuid4().hex
        body = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\n{model}\r\n"
                f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"input.wav\"\r\n"
                "Content-Type: audio/wav\r\n\r\n").encode() + buffer.getvalue() + f"\r\n--{boundary}--\r\n".encode()
        request = Request(f"{self.manager_url}/api/speech/asr", data=body, method="POST",
            headers={"content-type": f"multipart/form-data; boundary={boundary}", **self._generation_headers()})
        with urlopen(request, timeout=get_timeout_seconds("desktop.manager.operation", 120)) as response:
            payload = json.loads(response.read().decode("utf-8"))
        return str(payload.get("text") or "").strip()

    def selection_speech_settings(self) -> SelectionSpeechSettings:
        payload = self._get_json("/api/speech/selection-reader/settings")
        data = payload.get("data")
        row = data if isinstance(data, dict) else {}
        device_id = row.get("computeDeviceId")
        speed = row.get("speed")
        return SelectionSpeechSettings(
            enabled=row.get("enabled") is True,
            advanced=row.get("advanced") is True,
            model=str(row.get("model") or "").strip()[:200],
            read_aloud_enabled=row.get("readAloudEnabled", True) is True,
            compute_device_id=device_id.strip()[:200] if isinstance(device_id, str) else None,
            voice=str(row.get("voice") or "").strip()[:200],
            speed=float(speed) if isinstance(speed, (int, float)) and not isinstance(speed, bool) else None,
            language=str(row.get("language") or "").strip()[:40],
            instructions=str(row.get("instructions") or "").strip()[:2000],
            emotion=str(row.get("emotion") or "").strip()[:40],
        )

    def desktop_plugin_catalog(self) -> DesktopPluginCatalog:
        identity_revision = self._desktop_plugin_catalog_cache.request_identity_revision()
        try:
            payload = self._get_json("/api/plugins/catalog?host=desktop")
        except (OSError, URLError, TimeoutError, json.JSONDecodeError):
            return self._desktop_plugin_catalog_cache.fallback()
        return self._desktop_plugin_catalog_cache.accept_payload(payload, identity_revision)

    def desktop_plugin_status_payload(self, card: DesktopPluginStatusCard) -> dict[str, Any]:
        try:
            payload = self.desktop_extension_registry.query_status(card, self._get_json)
        except LookupError as error:
            raise ValueError(str(error)) from error
        if payload.get("code") != 0 or not isinstance(payload.get("data"), dict):
            raise ValueError(f"Manager plugin query returned an invalid response: {card.query_id}")
        return payload

    def desktop_plugin_settings_value(self, section: DesktopPluginSettingsSection) -> object:
        try:
            return self.desktop_extension_registry.read_settings(section, self.desktop_settings)
        except LookupError as error:
            raise ValueError(str(error)) from error

    def desktop_plugin_surface_snapshot(self) -> DesktopPluginSurfaceSnapshot:
        catalog = self.desktop_plugin_catalog()
        status_cache: dict[str, tuple[dict[str, Any] | None, str]] = {}
        statuses: list[DesktopPluginStatusResult] = []
        for card in catalog.status_cards:
            cached = status_cache.get(card.query_id)
            if cached is None:
                try:
                    cached = (self.desktop_plugin_status_payload(card), "")
                except (OSError, URLError, TimeoutError, json.JSONDecodeError, ValueError) as error:
                    cached = (None, str(error))
                status_cache[card.query_id] = cached
            payload, error = cached
            statuses.append(DesktopPluginStatusResult(card=card, payload=payload, error=error))

        settings_cache: dict[str, tuple[object | None, str]] = {}
        settings: list[DesktopPluginSettingsResult] = []
        for section in catalog.settings_sections:
            cached = settings_cache.get(section.read_command_id)
            if cached is None:
                try:
                    cached = (self.desktop_plugin_settings_value(section), "")
                except (OSError, URLError, TimeoutError, json.JSONDecodeError, ValueError) as error:
                    cached = (None, str(error))
                settings_cache[section.read_command_id] = cached
            value, error = cached
            settings.append(DesktopPluginSettingsResult(section=section, settings=value, error=error))

        return DesktopPluginSurfaceSnapshot(
            catalog=catalog,
            statuses=tuple(statuses),
            settings=tuple(settings),
        )

    def running_sessions(self, watched):
        from .agent_activity import snapshot
        error = self._identity_error(self._get_json("/meta"))
        if error:
            raise ValueError(error)
        return snapshot(self._get_json, watched)

    def desktop_settings(self) -> DesktopSettings:
        payload = self._get_json("/api/desktop/settings")
        data = payload.get("data")
        row = data if isinstance(data, dict) else {}
        screenshot = row.get("screenshot") if isinstance(row.get("screenshot"), dict) else {}
        requested_theme = str(row.get("theme") or "system").strip().lower()
        custom_themes = row.get("customThemes") if isinstance(row.get("customThemes"), list) else []
        custom_theme = next(
            (item for item in custom_themes if isinstance(item, dict) and item.get("id") == requested_theme),
            None,
        )
        theme = requested_theme if requested_theme in {"system", "light", "dark"} or custom_theme is not None else "system"
        return DesktopSettings(
            screenshot_enabled=screenshot.get("enabled") is True,
            screenshot_shortcut=str(screenshot.get("shortcut") or "Ctrl+Shift+S").strip()[:80],
            screenshot_clipboard_shortcut=str(screenshot.get("clipboardShortcut") or "Ctrl+Alt+V").strip()[:80],
            screenshot_auto_copy=screenshot.get("autoCopy", True) is not False,
            screenshot_text_style=screenshot.get("textStyle"),
            autostart=row.get("autostart") is True,
            autostart_configured=row.get("autostartConfigured") is True,
            theme=theme,
            custom_theme=custom_theme,
        )

    def speech_models(self, compute_device_id: str | None = None) -> list[dict[str, Any]]:
        query = "" if compute_device_id is None else f"?computeDeviceId={quote(compute_device_id, safe='')}"
        payload = self._get_json("/api/speech/models" + query)
        data = payload.get("data")
        rows = data.get("models") if isinstance(data, dict) else []
        return [row for row in rows if isinstance(row, dict)] if isinstance(rows, list) else []

    def synthesize_speech(
        self,
        text: str,
        model: str,
        compute_device_id: str | None = None,
        *,
        voice: str = "default",
        speed: float = 1.0,
        language: str | None = None,
        instructions: str | None = None,
        emotion: str = "",
    ) -> SpeechActionResult:
        try:
            query = "" if compute_device_id is None else f"?computeDeviceId={quote(compute_device_id, safe='')}"
            instruction_parts = []
            if emotion:
                instruction_parts.append(f"整段语音以{emotion}为整体情绪基调。")
            if instructions:
                instruction_parts.append(instructions)
            self._post_binary(
                "/api/speech/tts" + query,
                {
                    "model": model,
                    "input": text,
                    "voice": voice or "default",
                    "responseFormat": "wav",
                    "speed": speed if isinstance(speed, (int, float)) and not isinstance(speed, bool) else 1,
                    "language": language or None,
                    "instructions": "".join(instruction_parts) or None,
                    "sampleRate": None,
                    "play": True,
                    "sessionId": None,
                    "routeId": None,
                },
                timeout_seconds=get_timeout_seconds("desktop.manager.operation", 120),
            )
            return SpeechActionResult(ok=True)
        except HTTPError as error:
            return SpeechActionResult(ok=False, message=self._error_message(error))
        except (OSError, URLError, TimeoutError) as error:
            return SpeechActionResult(ok=False, message=str(error))

    def read_plan_feedback_receipt(self, role_id: str, plan_id: str, feedback_id: str) -> dict[str, Any] | None:
        """Read the original tray record without submitting or scheduling any feedback."""
        from http.client import HTTPException

        generation, instance = self.application_generation_id, self.manager_instance_id
        if any(not isinstance(value, str) or not value.strip() or value != value.strip()
               for value in (generation, instance, role_id, plan_id, feedback_id)):
            return None
        if role_id in (".", "..") or plan_id in (".", ".."):
            return None

        def current_manager() -> bool:
            meta = self._get_json("/meta")
            if not isinstance(meta, dict):
                return False
            health = meta.get("health")
            return (
                meta.get("applicationGenerationId") == generation
                and meta.get("managerInstanceId") == instance
                and isinstance(health, dict) and health.get("live") is True
                and health.get("state") in ("healthy", "degraded")
            )

        try:
            if not current_manager():
                return None
            path = f"/api/roles/{quote(role_id, safe='')}/plans/{quote(plan_id, safe='')}/feedback"
            payload, revision = self._get_json_resource(path)
            if not current_manager():
                return None
        except (OSError, ValueError, HTTPException, RecursionError):
            return None

        if not isinstance(revision, str) or not re.fullmatch(r'"[\x21\x23-\x7e\x80-\xff]+"', revision):
            return None
        if (not isinstance(payload, dict) or type(payload.get("code")) is not int
                or payload["code"] != 0 or payload.get("partial")):
            return None
        data = payload.get("data")
        if not isinstance(data, dict):
            return None
        records = data.get("records")
        if not isinstance(records, list) or type(data.get("count")) is not int or data["count"] != len(records):
            return None
        found = None
        for item in records:
            if not isinstance(item, dict) or not isinstance(item.get("id"), str):
                return None
            if item["id"] == feedback_id:
                if found is not None:
                    return None
                found = item
        if (found is None or found.get("roleId") != role_id or found.get("planId") != plan_id
                or found.get("source") != "tray" or found.get("author") != "user"
                or found.get("kind") != "approval_suggestion"
                or found.get("deliveryStatus") not in ("pending", "delivered", "failed")):
            return None
        text = found.get("text")
        if not isinstance(text, str) or not text.strip() or len(text) > 2000:
            return None
        # Older records may omit these optional fields. Do not supply current UI values.
        for field in ("stepId", "gatewayId"):
            if field in found:
                value = found[field]
                if not isinstance(value, str) or not value or value != value.strip():
                    return None
        try:
            for field in ("text", "stepId", "gatewayId"):
                found.get(field, "").encode("utf-8")
        except UnicodeEncodeError:
            return None
        return found

    def submit_plan_feedback(
        self,
        role_id: str,
        plan_id: str,
        gateway_id: str,
        step_id: str,
        feedback_id: str,
        text: str,
    ) -> PlanFeedbackSubmitResult:
        mutation_started = False
        try:
            encoded_role_id = quote(role_id, safe="")
            encoded_plan_id = quote(plan_id, safe="")
            path = f"/api/roles/{encoded_role_id}/plans/{encoded_plan_id}/feedback"
            identity_error = self._identity_error(self._get_json("/meta"))
            if identity_error:
                return PlanFeedbackSubmitResult(ok=False, message=identity_error)
            _, revision = self._get_json_resource(path)
            if not re.fullmatch(r'"[^"\r\n]+"', revision) or revision.startswith("W/"):
                return PlanFeedbackSubmitResult(
                    ok=False,
                    message="Manager did not return a strong plan storage ETag.",
                )
            identity_error = self._identity_error(self._get_json("/meta"))
            if identity_error:
                return PlanFeedbackSubmitResult(ok=False, message=identity_error)
            idempotency_key = f"plan-feedback:{feedback_id}"
            mutation_started = True
            payload, response_headers = self._post_json_resource(
                path,
                {
                    "feedbackId": feedback_id,
                    "gatewayId": gateway_id,
                    "stepId": step_id or None,
                    "text": text,
                    "source": "tray",
                    "kind": "approval_suggestion",
                    "author": "user",
                    "notifyAgent": True,
                },
                timeout_seconds=get_timeout_seconds("desktop.plan.feedback", 5),
                headers={
                    "Idempotency-Key": idempotency_key,
                    "If-Match": revision,
                },
            )
            try:
                identity_error = self._identity_error(self._get_json("/meta"))
            except (OSError, URLError, TimeoutError, json.JSONDecodeError) as error:
                return PlanFeedbackSubmitResult(
                    ok=False,
                    message=f"Feedback commit result is uncertain because Manager identity could not be confirmed: {error}",
                    uncertain=True,
                )
            if identity_error:
                return PlanFeedbackSubmitResult(
                    ok=False,
                    message=f"Feedback commit result is uncertain after Manager lifecycle changed: {identity_error}",
                    uncertain=True,
                )
            receipt_key = next(
                (value for name, value in response_headers.items() if name.lower() == "idempotency-key"),
                "",
            ).strip()
            committed_revision = next(
                (value for name, value in response_headers.items() if name.lower() == "etag"),
                "",
            ).strip()
            if receipt_key != idempotency_key:
                return PlanFeedbackSubmitResult(
                    ok=False,
                    message="Manager feedback receipt did not confirm the submitted Idempotency-Key.",
                    uncertain=True,
                )
            if not re.fullmatch(r'"[^"\r\n]+"', committed_revision) or committed_revision.startswith("W/"):
                return PlanFeedbackSubmitResult(
                    ok=False,
                    message="Manager feedback receipt did not include a strong committed ETag.",
                    uncertain=True,
                )
            data = payload.get("data") if isinstance(payload.get("data"), dict) else {}
            delivery_status = str(data.get("deliveryStatus") or "")
            if str(data.get("id") or "") != feedback_id or str(data.get("planId") or "") != plan_id:
                return PlanFeedbackSubmitResult(
                    ok=False,
                    message="Manager feedback receipt body did not confirm the submitted feedback identity and plan.",
                    uncertain=True,
                )
            if payload.get("code") != 0 or delivery_status not in {"pending", "delivered", "failed"}:
                return PlanFeedbackSubmitResult(
                    ok=False,
                    message="Manager feedback receipt body is incomplete or invalid.",
                    uncertain=True,
                )
            return PlanFeedbackSubmitResult(
                ok=delivery_status in {"pending", "delivered"},
                delivery_status=delivery_status,
                message=str(data.get("deliveryMessage") or ""),
            )
        except HTTPError as error:
            return PlanFeedbackSubmitResult(
                ok=False,
                message=self._error_message(error),
                revision_conflict=error.code == 412,
                uncertain=mutation_started and error.code != 412,
            )
        except (OSError, URLError, TimeoutError, json.JSONDecodeError) as error:
            return PlanFeedbackSubmitResult(ok=False, message=str(error), uncertain=mutation_started)

    def _get_json(self, path: str, timeout_seconds: float | None = None) -> dict[str, Any]:
        with urlopen(f"{self.manager_url}{path}", timeout=timeout_seconds if timeout_seconds is not None else get_timeout_seconds("desktop.manager.request", self.timeout_seconds)) as response:
            return json.loads(response.read().decode("utf-8"))

    def _get_json_resource(self, path: str) -> tuple[dict[str, Any], str]:
        with urlopen(f"{self.manager_url}{path}", timeout=get_timeout_seconds("desktop.manager.request", self.timeout_seconds)) as response:
            payload = json.loads(response.read().decode("utf-8"))
            return payload, str(response.headers.get("ETag") or "").strip()

    def _get_bytes(self, path: str) -> bytes:
        with urlopen(f"{self.manager_url}{path}", timeout=get_timeout_seconds("desktop.manager.request", self.timeout_seconds)) as response:
            return response.read()

    def _post_json(
        self,
        path: str,
        payload: dict[str, Any] | None = None,
        timeout_seconds: float | None = None,
        headers: dict[str, str] | None = None,
    ) -> dict[str, Any]:
        return self._post_json_resource(path, payload, timeout_seconds, headers)[0]

    def _post_json_resource(
        self,
        path: str,
        payload: dict[str, Any] | None = None,
        timeout_seconds: float | None = None,
        headers: dict[str, str] | None = None,
    ) -> tuple[dict[str, Any], dict[str, str]]:
        data = json.dumps(payload or {}, ensure_ascii=False).encode("utf-8")
        request = Request(f"{self.manager_url}{path}", data=data, method="POST")
        request.add_header("content-type", "application/json; charset=utf-8")
        for name, value in (headers or {}).items():
            request.add_header(name, value)
        with urlopen(request, timeout=timeout_seconds if timeout_seconds is not None else get_timeout_seconds("desktop.manager.request", self.timeout_seconds)) as response:
            return (
                json.loads(response.read().decode("utf-8")),
                {str(name): str(value) for name, value in response.headers.items()},
            )

    def _post_binary(self, path: str, payload: dict[str, Any], timeout_seconds: float | None = None) -> None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        request = Request(f"{self.manager_url}{path}", data=data, method="POST")
        request.add_header("content-type", "application/json; charset=utf-8")
        with urlopen(request, timeout=timeout_seconds if timeout_seconds is not None else get_timeout_seconds("desktop.manager.request", self.timeout_seconds)):
            return

    def _error_message(self, error: HTTPError) -> str:
        try:
            body = error.read().decode("utf-8")
            payload = json.loads(body)
            if isinstance(payload, dict) and payload.get("message"):
                return str(payload["message"])
            return body or str(error)
        except Exception:
            return str(error)
