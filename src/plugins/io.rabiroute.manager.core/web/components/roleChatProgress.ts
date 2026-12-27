import { agentHistoryEvents, agentHistoryMessages, agentHistoryNextCursor,
  type AgentHistoryEvent, type AgentSessionMessage } from "../../../../../ribiwebgui/src/agentSessionHistory";
import { createAgentSessionClient } from "../../../io.rabiroute.manager.persona/web/persona/agentSessionClient";
import type { RoleChatRow } from "../../../../roleChatLedger";
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch, type ShallowRef } from "vue";
import { mergeBySequence } from "../../../io.rabiroute.manager.persona/web/persona/agentWebChatHistory";

export const roleProgressKey = "rabiroute:role-chat-progress:v1";
export type RoleProgressSource = { provider: "codex" | "dsh"; sessionId: string; routeId: string };
export type RoleProgressTurn = { updates: AgentSessionMessage[]; running: boolean };
export type DisplayRow = RoleChatRow & { progress?: RoleProgressTurn; progressOnly?: boolean };

export function readRoleProgress() {
  try { return window.localStorage.getItem(roleProgressKey) === "1"; }
  catch { return false; }
}

// Match only the delivery header. A quoted envelope in a message body is not a source.
function messageKey(text: string, routeId: string) {
  const normalized = text.replace(/\r\n/g, "\n");
  const start = normalized.startsWith("# Files mentioned by the user:")
    ? normalized.split("\n## My request:\n", 2)[1]?.trimStart() : normalized;
  if (!start?.startsWith("## 消息源\n")) return;
  const end = start.indexOf("\n\n## 消息内容\n");
  if (end < 0) return;
  const header = start.slice(0, end);
  if (/^- 消息路线 ID：(.+)$/m.exec(header)?.[1] !== routeId) return;
  const id = /^- 消息 ID：([^\s]+)$/m.exec(header)?.[1];
  const adapter = /^- 消息端：(.+)$/m.exec(header)?.[1];
  if (!id) return;
  if (adapter === "rolePanel" && id.startsWith("web-") && /^- 会话类型：role_panel$/m.test(header)) return id;
  if (adapter === "RabiLink" || adapter === "rabilink") return "phone-" + id;
}

// A role can share an Agent with other conversations. No time or text matching,
// and neither an Agent final answer nor another user's content replaces the chat ledger.
export function roleProgressTurns(source: RoleProgressSource, events: readonly AgentHistoryEvent[], rows: readonly RoleChatRow[]) {
  const turns = new Map<string, RoleProgressTurn>();
  const users = new Set(rows.filter(row => row.direction === "user").map(row => row.id));
  const answered = new Set(rows.filter(row => row.direction === "assistant").map(row => row.replyToMessageId));
  const publicUpdates = new Map(agentHistoryMessages(source.provider, events, true)
    .filter(message => message.commentary).map(message => [message.id, message]));
  let parent: string | undefined, turn: number | undefined;
  for (const event of events) {
    if (event.role === "user") {
      parent = messageKey(event.text, source.routeId);
      turn = undefined;
      continue;
    }
    if (!parent || !users.has(parent)) continue;
    if (turn !== undefined && event.turn !== turn) {
      parent = undefined;
      continue;
    }
    turn = event.turn;
    const update = publicUpdates.get(event.id);
    if (event.boundary || !update) {
      parent = undefined;
      continue;
    }
    let group = turns.get(parent);
    if (!group) {
      group = { updates: [], running: false };
      turns.set(parent, group);
    }
    group.updates.push(update);
  }
  const current = parent && turns.get(parent);
  if (current && parent && !answered.has(parent)) current.running = true;
  return turns;
}

export async function readRoleUpdates(request: typeof fetch, source: RoleProgressSource, cursor: string | undefined, signal: AbortSignal) {
  const client = createAgentSessionClient(request);
  const { provider, sessionId } = source;
  const page = await client.history({ provider, id: provider, key: provider, routes: [] }, sessionId, cursor, signal, true, false, true);
  if (provider === "codex" && (!page.includesProgress || page.direction !== "older")) return null;
  const events = agentHistoryEvents(provider, page);
  const older = agentHistoryNextCursor(provider, page);
  return { events, older: older === cursor ? null : older };
}

// Attach a turn once, to the first explicitly linked answer. Attachment-only deliveries
// and later replies stay separate. A pending turn never enters the persisted transcript.
export function roleProgressRows(rows: RoleChatRow[], turns: Map<string, RoleProgressTurn>): DisplayRow[] {
  if (!turns.size) return rows;
  const answers = new Map<string, string>();
  for (const row of rows) {
    if (row.direction === "assistant" && row.replyToMessageId && !answers.has(row.replyToMessageId))
      answers.set(row.replyToMessageId, row.id);
  }
  const result: DisplayRow[] = [];
  for (const row of rows) {
    const parent = row.direction === "user" ? row.id : row.replyToMessageId;
    const progress = parent && turns.get(parent);
    if (!parent || !progress) { result.push(row); continue; }
    result.push(answers.get(parent) === row.id ? { ...row, progress } : row);
    if (row.direction === "user" && !answers.has(parent)) {
      const time = Date.parse(progress.updates.at(-1)!.time) || row.time;
      result.push({ id: "progress:" + parent, cursor: row.cursor, time, direction: "assistant", text: "",
        attachments: [], replyToMessageId: parent, progress, progressOnly: true });
    }
  }
  return result;
}

export function useRoleChatProgress(
  messages: ShallowRef<RoleChatRow[]>, request: typeof fetch,
  resolveSource: (signal: AbortSignal) => Promise<RoleProgressSource | null>
) {
  const enabled = ref(readRoleProgress());
  const events = shallowRef<AgentHistoryEvent[]>([]);
  const source = shallowRef<RoleProgressSource>();
  const older = ref<string | null>(null);
  const loadingOlder = ref(false);
  const status = ref<"unavailable" | "error" | "">("");
  const turns = computed(() => enabled.value && source.value
    ? roleProgressTurns(source.value, events.value, messages.value) : new Map<string, RoleProgressTurn>());
  const rows = computed(() => roleProgressRows(messages.value, turns.value));
  let active = false, delay = 3000, dirty = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let reading: AbortController | undefined;
  function stop() {
    clearTimeout(timer);
    if (reading && !loadingOlder.value) dirty = true;
    reading?.abort();
    reading = undefined;
    loadingOlder.value = false;
  }
  function setEnabled(value: boolean | null) {
    enabled.value = !!value;
    try { window.localStorage.setItem(roleProgressKey, value ? "1" : "0"); }
    catch { /* Keep the live selection when storage is disabled. */ }
  }
  function syncPreference(event: StorageEvent) {
    if (active && (event.key === roleProgressKey || event.key === null)) enabled.value = readRoleProgress();
  }
  function pending() {
    const last = messages.value.at(-1);
    if (last?.direction !== "user") return false;
    // A confirmed, open turn can outlast the initial wait for a delivery.
    const turn = turns.value.get(last.id);
    return turn ? turn.running : Date.now() - last.time < 5 * 60_000;
  }
  function schedule(ms: number) {
    clearTimeout(timer);
    if (!active || !enabled.value || !messages.value.length || reading) return;
    timer = setTimeout(() => void refresh(), ms);
  }
  async function refresh(more = false) {
    if (!active || !enabled.value || reading || !messages.value.length || (more && !older.value)) return;
    clearTimeout(timer);
    const controller = new AbortController();
    reading = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
    const cursor = more ? older.value! : undefined;
    loadingOlder.value = more;
    try {
      if (!more && (dirty || !source.value)) {
        dirty = false;
        const target = await resolveSource(signal);
        signal.throwIfAborted();
        if (!target || target.sessionId !== source.value?.sessionId || target.routeId !== source.value.routeId
          || target.provider !== source.value.provider) {
          events.value = [];
          older.value = null;
          source.value = target ?? undefined;
        }
      }
      if (!source.value) { status.value = "unavailable"; return; }
      const page = await readRoleUpdates(request, source.value, cursor, signal);
      signal.throwIfAborted();
      if (!page) { status.value = "unavailable"; return; }
      status.value = "";
      if (more || !events.value.length) older.value = page.older;
      const next = mergeBySequence(events.value, page.events);
      delay = next === events.value ? Math.min(delay * 2, 12000) : 3000;
      events.value = next;
    } catch {
      if (!controller.signal.aborted) {
        status.value = "error";
        source.value = undefined;
        events.value = [];
        older.value = null;
      }
    } finally {
      if (reading === controller) {
        reading = undefined;
        loadingOlder.value = false;
        if (dirty) schedule(100);
        else if (pending() && status.value !== "unavailable") schedule(status.value ? 15000 : delay);
      }
    }
  }
  function changed() {
    dirty = true;
    schedule(120);
  }
  function setActive(value: boolean) {
    if (active === value) return;
    active = value;
    if (!value) { stop(); return; }
    enabled.value = readRoleProgress();
    if (dirty || pending() || status.value) schedule(120);
  }
  watch(enabled, show => {
    if (!show) stop();
    else if (dirty || !source.value || pending() || status.value) schedule(120);
  });
  onMounted(() => window.addEventListener("storage", syncPreference));
  onBeforeUnmount(() => {
    active = false;
    stop();
    window.removeEventListener("storage", syncPreference);
  });
  return { enabled, setEnabled, rows, older, loadingOlder, status, setActive, changed, refresh };
}
