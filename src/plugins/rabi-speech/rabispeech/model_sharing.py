from __future__ import annotations

import base64
import json
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

from fastapi import HTTPException, Request


@lru_cache(maxsize=1)
def _catalog_ids():
    catalog = Path(__file__).resolve().parents[1] / "model-catalog.json"
    rows = json.loads(catalog.read_text(encoding="utf-8"))["models"]
    return {
        (row["capability"], row["runtime_provider"], row["runtime_model"].casefold()): row["alias"]
        for row in rows if row.get("runtime_provider") and row.get("runtime_model")
    }


@dataclass(frozen=True)
class ModelSharingPolicy:
    tts: bool
    asr: bool
    overrides: dict[str, bool]
    disabled_categories: frozenset[str] = frozenset()

    def allows(self, kind: str, provider: str, model: str) -> bool:
        if kind in self.disabled_categories:
            return False
        alias = _catalog_ids().get((kind, provider, model.casefold()))
        default = self.tts if kind == "tts" else self.asr
        return self.overrides.get(f"{kind}:{alias}", default)

    def check(self, kind: str, provider, selection) -> None:
        # Use the same configured model resolution as inference, including its default aliases.
        resolve = getattr(provider, "_resolve_model", None)
        if callable(resolve):
            resolved = resolve(selection.model)
            model = resolved if isinstance(resolved, str) else resolved.id
        else:
            model = selection.model
        if not self.allows(kind, selection.provider_id, model):
            raise HTTPException(status_code=403, detail="This computer does not share the requested model.")


def request_model_policy(request: Request) -> ModelSharingPolicy | None:
    encoded = request.headers.get("x-rabilink-speech-model-policy")
    if not request.headers.get("x-rabilink-tunnel-local") or not encoded:
        return None
    try:
        raw = json.loads(base64.urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4)))
        tts, asr, overrides = raw["tts"], raw["asr"], raw["overrides"]
        disabled = raw.get("disabledCategories", [])
        if type(tts) is not bool or type(asr) is not bool or not isinstance(overrides, dict) or any(
            type(value) is not bool for value in overrides.values()
        ) or not isinstance(disabled, list) or any(kind not in ("tts", "asr", "speaker") for kind in disabled):
            raise ValueError("Invalid model sharing policy")
        return ModelSharingPolicy(tts, asr, overrides, frozenset(disabled))
    except (ValueError, KeyError, TypeError) as error:
        raise HTTPException(status_code=400, detail="Invalid model sharing policy.") from error


def shared_model_rows(request: Request, rows: list[dict[str, object]]) -> list[dict[str, object]]:
    if not request.headers.get("x-rabilink-tunnel-local"):
        return rows
    scope = request.headers.get("x-rabilink-speech-catalog-scope")
    if scope is not None:
        allowed = frozenset(scope.split(","))
        rows = [row for row in rows if row["capability"] in allowed]
    policy = request_model_policy(request)
    if policy is not None:
        rows = [row for row in rows if policy.allows(str(row["capability"]), str(row["provider"]), str(row["model"]))]
    return rows
