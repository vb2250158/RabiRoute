from __future__ import annotations

from dataclasses import dataclass, field
from hashlib import blake2s
from random import choice


_NEUTRAL_LINES = {
    "openers": {
        "watch": "我陪你看。",
        "play": "我在旁边陪你玩。",
        "work": "有需要可以叫我。",
    },
    "fallbacks": {
        "companionContextFailed": "陪伴资料读取失败",
        "companionProcessingFailed": "陪伴处理暂未完成",
        "managerInterrupted": "Rabi Manager 连接暂时中断",
        "actionUnavailable": "这个动作暂时不可用",
        "companionFailed": "陪伴操作未完成，请稍后重试",
        "bubbleStyleSaved": "气泡样式已保存",
        "bubbleStyleFailed": "气泡样式未保存，请稍后重试",
        "workBindingMissing": "找不到原会话的角色绑定。打开消息连接器",
        "workSessionUnavailable": "原会话暂时打不开，请稍后重试。",
        "workSettingsUnavailable": "打开设置失败，请在 RabiRoute 的角色配置里选择「消息连接器」。",
        "speechDefaultFailed": "默认语音播报未保存，请重新打开设置。",
    },
}


@dataclass(frozen=True)
class DesktopPetDialogue:
    openers: dict[str, str | tuple[str, ...]] = field(default_factory=dict)
    fallbacks: dict[str, str | tuple[str, ...]] = field(default_factory=dict)
    work: dict[str, str | tuple[str, ...]] = field(default_factory=dict)
    idle: tuple[str, ...] = ()

    def line(self, group: str, key: str, *, selection_key: str = "", default: str = "") -> str:
        configured = getattr(self, group).get(key)
        if isinstance(configured, str):
            return configured
        if configured:
            if selection_key:
                # Stable across repeated updates for the same work cue and turn.
                index = int.from_bytes(blake2s(f"{selection_key}\0{key}".encode(), digest_size=8).digest(), "big")
                return configured[index % len(configured)]
            return choice(configured)
        return _NEUTRAL_LINES.get(group, {}).get(key, default)


def _pool(value: object) -> tuple[str, ...]:
    if not isinstance(value, list):
        return ()
    return tuple(dict.fromkeys(item.strip()[:1000] for item in value if isinstance(item, str) and item.strip()))[:20]


def parse_desktop_pet_dialogue(payload: object, persona_id: str) -> DesktopPetDialogue:
    data = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(data, dict) or data.get("personaId") != persona_id:
        raise ValueError("Manager desktop pet dialogue returned a different persona.")
    dialogue = data.get("dialogue")
    if not isinstance(dialogue, dict):
        return DesktopPetDialogue()
    groups = {}
    for group in ("openers", "fallbacks", "work"):
        rows = dialogue.get(group)
        groups[group] = {}
        if isinstance(rows, dict):
            for key, value in rows.items():
                line = value.strip()[:1000] if isinstance(value, str) else _pool(value)
                if isinstance(key, str) and line:
                    groups[group][key] = line
    return DesktopPetDialogue(**groups, idle=_pool(dialogue.get("idle")))
