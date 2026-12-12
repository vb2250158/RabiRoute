import type { PersonaChatHistoryPage } from "@shared/personaChatHistory";
import { getTimeoutMs } from "../../../../../ribiwebgui/src/timeoutSettingsClient";
import { createPersonaService } from "../../../io.rabiroute.manager.persona/web/persona/personaServiceClient";

export type RoleChatPreview = { text: string; receivedAt: string };
export type RoleChatPreviewTarget = { roleId: string; source: string };

export async function readRoleChatPreview(target: RoleChatPreviewTarget, signal: AbortSignal): Promise<RoleChatPreview | null> {
  const path = `/api/roles/${encodeURIComponent(target.roleId)}/chat-history?limit=1&summary=true&metadata=recorded`;
  const timeout = AbortSignal.timeout(getTimeoutMs("webgui.persona.remote", 25000));
  const response = await createPersonaService(target.source).fetch(path, { signal: AbortSignal.any([signal, timeout]) });
  if (!response.ok) throw Object.assign(new Error("Unable to read the latest role message"), { status: response.status });
  const result = await response.json() as { code: number; data: PersonaChatHistoryPage; message?: string };
  if (result.code !== 0) throw new Error(result.message || "Unable to read the latest role message");
  const { entries } = result.data;
  const latest = entries[0];
  return latest ? { text: latest.text.replace(/\s+/g, " ").trim(), receivedAt: latest.receivedAt } : null;
}

/** Match the mobile inbox's day boundaries and zero-padded date and time. */
export function formatRoleChatTime(receivedAt: string, now: Date, yesterdayLabel: string): string {
  const date = new Date(receivedAt);
  if (Number.isNaN(date.getTime())) return "";
  const twoDigits = (value: number) => String(value).padStart(2, "0");
  const time = `${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}`;
  if (date.toDateString() === now.toDateString()) return time;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return `${yesterdayLabel} ${time}`;
  const year = date.getFullYear() === now.getFullYear() ? "" : `${date.getFullYear()}/`;
  return `${year}${twoDigits(date.getMonth() + 1)}/${twoDigits(date.getDate())} ${time}`;
}
