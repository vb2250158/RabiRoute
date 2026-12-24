import { Marked, type Token, type Tokens } from "marked";
import type { RoleChatRow } from "../../../../roleChatLedger";
import type { PersonaChatHistoryPage } from "@shared/personaChatHistory";
import { getTimeoutMs } from "../../../../../ribiwebgui/src/timeoutSettingsClient";
import { createPersonaService } from "../../../io.rabiroute.manager.persona/web/persona/personaServiceClient";

export type RoleChatPreview = { text: string; receivedAt: string; source: "ledger" | "archive" };
export type RoleChatPreviewTarget = { roleId: string; source: string };

const markdown = new Marked({ gfm: true, breaks: true });

// Read labels and code as text. Never mount markup or resolve link/image targets on a card.
function previewText(tokens: Token[], separator = ""): string {
  return tokens.map(token => {
    if (token.type === "list") return previewText(token.items, " ");
    if (token.type === "table") {
      return [token.header, ...token.rows].flat().map((cell: Tokens.TableCell) => previewText(cell.tokens)).join(" ");
    }
    if ("tokens" in token && token.tokens) {
      return previewText(token.tokens, token.type === "blockquote" || token.type === "list_item" ? " " : "");
    }
    return "text" in token ? token.text : " ";
  }).join(separator);
}

function summary(text: string): string {
  let result = text;
  try { result = previewText(markdown.lexer(text), " "); }
  catch { /* Keep the same plain-text fallback as ChatContent. */ }
  return result.replace(/\s+/g, " ").trim();
}

export async function readRoleChatPreview(target: RoleChatPreviewTarget, signal: AbortSignal): Promise<RoleChatPreview | null> {
  const base = `/api/roles/${encodeURIComponent(target.roleId)}`;
  const service = createPersonaService(target.source);
  const timeout = AbortSignal.timeout(getTimeoutMs("webgui.persona.remote", 25000));
  const readSignal = AbortSignal.any([signal, timeout]);
  const read = async <T>(response: Response): Promise<T> => {
    if (!response.ok) throw Object.assign(new Error("Unable to read the latest role message"), { status: response.status });
    const body = await response.json() as { code: number; data: T; message?: string };
    if (body.code !== 0) throw new Error(body.message || "Unable to read the latest role message");
    return body.data;
  };
  const response = await service.fetch(base + "/role-chat?summary=true", { signal: readSignal });
  if (response.status !== 404) {
    const page = await read<{ messages: RoleChatRow[] }>(response);
    const latest = page.messages[0];
    if (latest) return { text: summary(latest.text) || latest.attachments.map(file => file.name).join(" · "),
      receivedAt: new Date(latest.time).toISOString(), source: "ledger" };
  } else {
    await response.body?.cancel();
  }
  readSignal.throwIfAborted();
  const page = await read<PersonaChatHistoryPage>(await service.fetch(
    base + "/chat-history?limit=1&summary=true&metadata=recorded", { signal: readSignal }));
  const latest = page.entries[0];
  return latest ? { text: summary(latest.text), receivedAt: latest.receivedAt, source: "archive" } : null;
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
