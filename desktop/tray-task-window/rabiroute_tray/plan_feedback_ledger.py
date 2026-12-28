from __future__ import annotations

import hashlib
import json
import os
import threading
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4


class PlanFeedbackLedgerError(RuntimeError):
    """Raised when a durable pending operation cannot be recovered safely."""


class UnverifiedPlanFeedback(PlanFeedbackLedgerError):
    def __init__(self, feedback_id: str, reason: str) -> None:
        super().__init__(reason)
        self.feedback_id = feedback_id


def feedback_signature(plan_id: str, step_id: str, text: str) -> str:
    return hashlib.sha256(f"{plan_id}\0{step_id}\0{text}".encode("utf-8")).hexdigest()


def default_plan_feedback_ledger_path() -> Path:
    local_app_data = str(os.environ.get("LOCALAPPDATA") or "").strip()
    base = Path(local_app_data) if local_app_data else Path.home() / ".local" / "share"
    return base / "RabiRoute" / "state" / "desktop" / "pending-plan-feedback.json"


class PlanFeedbackLedger:
    """Store only opaque operation hashes and feedback IDs for safe mutation replay."""

    def __init__(self, path: Path | None = None) -> None:
        self._path = path
        self._lock = threading.RLock()
        self._memory_entries: dict[str, dict[str, str]] = {}

    @classmethod
    def durable_default(cls) -> PlanFeedbackLedger:
        return cls(default_plan_feedback_ledger_path())

    @property
    def persistent(self) -> bool:
        return self._path is not None

    def reserve(self, scope: str, signature: str, *, gateway_id: str = "") -> str:
        return self.reserve_with_status(scope, signature, gateway_id=gateway_id)[0]

    def reserve_with_status(self, scope: str, signature: str, *, gateway_id: str) -> tuple[str, bool]:
        """Whether this call created the entry determines if a cancelled send may drop it."""
        scope_hash = self._scope_hash(scope)
        signature_hash = self._signature_hash(signature)
        gateway_hash = self._scope_hash(gateway_id) if gateway_id else ""
        with self._lock:
            entries = self._read_entries()
            existing = entries.get(scope_hash)
            if existing:
                feedback_id = str(existing.get("feedbackId") or "").strip()
                if not feedback_id:
                    raise PlanFeedbackLedgerError("Pending plan feedback ledger contains an invalid feedback id.")
                if gateway_hash and not existing.get("gatewayHash"):
                    raise UnverifiedPlanFeedback(feedback_id, "旧回执没有记录航线，请先在计划中核对原提交。")
                if gateway_hash and existing["gatewayHash"] != gateway_hash:
                    raise UnverifiedPlanFeedback(feedback_id, "这份计划还有未确认的建议，请回到原航线核对提交结果。")
                if str(existing.get("signatureHash") or "") != signature_hash:
                    detail = ("已有一笔尚未确认的提交，请先核对原建议。" if gateway_hash
                              else "This plan already has a pending feedback operation. 已有一笔尚未确认的提交，请先核对原建议。")
                    raise UnverifiedPlanFeedback(feedback_id, detail)
                self._memory_entries = entries
                return feedback_id, False

            feedback_id = str(uuid4())
            entries[scope_hash] = {
                "signatureHash": signature_hash,
                "feedbackId": feedback_id,
                "createdAt": datetime.now(timezone.utc).isoformat(),
                **({"gatewayHash": gateway_hash} if gateway_hash else {}),
            }
            self._write_entries(entries)
            self._memory_entries = entries
            return feedback_id, True

    def retire(self, scope: str, signature: str, feedback_id: str) -> bool:
        scope_hash = self._scope_hash(scope)
        signature_hash = self._signature_hash(signature)
        with self._lock:
            entries = self._read_entries()
            existing = entries.get(scope_hash)
            if (
                not existing
                or str(existing.get("signatureHash") or "") != signature_hash
                or str(existing.get("feedbackId") or "") != feedback_id
            ):
                self._memory_entries = entries
                return False
            del entries[scope_hash]
            self._write_entries(entries)
            self._memory_entries = entries
            return True

    @staticmethod
    def _scope_hash(scope: str) -> str:
        return hashlib.sha256(f"plan-feedback-scope\0{scope}".encode("utf-8")).hexdigest()

    @staticmethod
    def _signature_hash(signature: str) -> str:
        return hashlib.sha256(f"plan-feedback-signature\0{signature}".encode("utf-8")).hexdigest()

    def _read_entries(self) -> dict[str, dict[str, str]]:
        if self._path is None:
            return dict(self._memory_entries)
        if not self._path.exists():
            return {}
        try:
            value = json.loads(self._path.read_text(encoding="utf-8"))
        except (OSError, UnicodeError, json.JSONDecodeError) as error:
            raise PlanFeedbackLedgerError(f"Pending plan feedback ledger is unreadable: {error}") from error
        if not isinstance(value, dict) or value.get("version") != 1 or not isinstance(value.get("entries"), dict):
            raise PlanFeedbackLedgerError("Pending plan feedback ledger has an unsupported schema.")
        entries: dict[str, dict[str, str]] = {}
        for scope_hash, raw_entry in value["entries"].items():
            if not isinstance(scope_hash, str) or not isinstance(raw_entry, dict):
                raise PlanFeedbackLedgerError("Pending plan feedback ledger contains an invalid entry.")
            signature_hash = str(raw_entry.get("signatureHash") or "").strip()
            feedback_id = str(raw_entry.get("feedbackId") or "").strip()
            created_at = str(raw_entry.get("createdAt") or "").strip()
            # Receipts written before route binding contain only the plan scope and signature.
            gateway_hash = raw_entry.get("gatewayHash", "")
            if not isinstance(gateway_hash, str) or (gateway_hash and len(gateway_hash) != 64):
                raise PlanFeedbackLedgerError("Pending plan feedback ledger contains an invalid route.")
            if len(scope_hash) != 64 or len(signature_hash) != 64 or not feedback_id:
                raise PlanFeedbackLedgerError("Pending plan feedback ledger contains an invalid entry.")
            entries[scope_hash] = {
                "signatureHash": signature_hash,
                "feedbackId": feedback_id,
                "createdAt": created_at,
                **({"gatewayHash": gateway_hash} if gateway_hash else {}),
            }
        return entries

    def _write_entries(self, entries: dict[str, dict[str, str]]) -> None:
        if self._path is None:
            return
        temporary_path = self._path.with_name(f".{self._path.name}.{os.getpid()}.{uuid4().hex}.tmp")
        try:
            self._path.parent.mkdir(parents=True, exist_ok=True)
            with temporary_path.open("w", encoding="utf-8", newline="\n") as handle:
                json.dump({"version": 1, "entries": entries}, handle, ensure_ascii=False, indent=2)
                handle.write("\n")
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temporary_path, self._path)
        except OSError as error:
            raise PlanFeedbackLedgerError(f"Pending plan feedback ledger could not be persisted: {error}") from error
        finally:
            try:
                temporary_path.unlink(missing_ok=True)
            except OSError:
                pass
