import assert from "node:assert/strict";
import test from "node:test";
import type { RoleChatRow } from "../../src/roleChatLedger";
import { renderRabiDelivery, type RabiMessageAdapterSource } from "../../src/shared/rabiMessage";
import { readRoleProgress, roleProgressKey, roleProgressRows, roleProgressTurns } from "../../src/plugins/io.rabiroute.manager.core/web/components/roleChatProgress";
import { readSessionProgress, sessionProgressKey } from "../../src/plugins/io.rabiroute.manager.persona/web/persona/agentSessionCache";
import { agentHistoryEvents } from "../src/agentSessionHistory";

const codex = { provider: "codex", sessionId: "session-a", routeId: "route-a" } as const;
const dsh = { ...codex, provider: "dsh" } as const;
function user(id: string, cursor = 1): RoleChatRow {
  return { id, direction: "user", cursor, time: cursor, text: "Check this", attachments: [] };
}
const first = user("web-first");
const second = user("web-second", 2);
function delivery(row: RoleChatRow, changes: Partial<RabiMessageAdapterSource> = {}) {
  return renderRabiDelivery({
    messageSource: { type: "message_adapter", messageAdapter: "rolePanel", conversationType: "role_panel",
      conversationId: "role-a", senderId: "user-a", messageId: row.id, routeId: codex.routeId, ...changes },
    messageContent: row.text
  });
}

const input = (message: string) => ({ type: "event_msg", payload: { type: "user_message", message } });
const update = (content: string, phase = "commentary", recipient = "all") =>
  ({ type: "response_item", payload: { type: "message", role: "assistant", phase, recipient, content } });
const codexEvents = (...records: object[]) => agentHistoryEvents("codex", {
  includesProgress: true, entries: records.map((record, i) => ({ sequence: i + 1, record }))
});

test("role progress and Agent session progress have independent browser preferences", t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  const prefs = new Map([[sessionProgressKey, "1"]]);
  const localStorage = { getItem: (key: string) => prefs.get(key) ?? null };
  Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  });
  assert.equal(readSessionProgress(), true);
  assert.equal(readRoleProgress(), false);
  prefs.set(sessionProgressKey, "0");
  prefs.set(roleProgressKey, "1");
  assert.equal(readRoleProgress(), true);
  assert.equal(readSessionProgress(), false);
});

test("role progress matches only loaded user IDs on the bound role-panel route", () => {
  const rows = [first, second];
  for (const message of [
    delivery(first, { routeId: "route-b" }),
    delivery(first, { messageAdapter: "WebChat" }),
    delivery(first, { conversationType: "agent_session" }),
    delivery(user("web-unloaded")),
    first.text,
    "Quoted delivery\n" + delivery(first)
  ]) {
    assert.equal(roleProgressTurns(codex, codexEvents(input(message), update("unrelated")), rows).size, 0);
  }
  assert.equal(roleProgressTurns(codex, codexEvents(update("no source in this page")), rows).size, 0);
  assert.equal(roleProgressTurns(codex, codexEvents(input(delivery(first)), update("missing user row")), [second]).size, 0);
});

test("Codex role progress keeps only public updates and ends at the final answer", () => {
  const events = codexEvents(input(delivery(first)), update("Checking"),
    { type: "response_item", payload: { type: "reasoning", summary: [{ text: "private" }] } },
    update("tool payload", "commentary", "functions.exec"), update("Checked"),
    update("Final answer", "final_answer"), update("outside this turn"));
  const turns = roleProgressTurns(codex, events, [first]);
  assert.deepEqual([...turns.keys()], [first.id]);
  assert.deepEqual(turns.get(first.id)?.updates.map(m => m.text), ["Checking", "Checked"]);
  assert.equal(turns.get(first.id)?.running, false);
});

test("a new input cuts off the previous role turn even when it belongs to another source", () => {
  const events = codexEvents(input(delivery(first)), update("First"), input("Direct prompt"), update("Unrelated"),
    input(delivery(second)), update("Second"));
  const turns = roleProgressTurns(codex, events, [first, second]);
  assert.deepEqual(turns.get(first.id)?.updates.map(m => m.text), ["First"]);
  assert.equal(turns.get(first.id)?.running, false);
  assert.deepEqual(turns.get(second.id)?.updates.map(m => m.text), ["Second"]);
  assert.equal(turns.get(second.id)?.running, true);
});

test("a recorded role reply closes only the matching message before the provider's final event arrives", () => {
  const events = codexEvents(input(delivery(second)), update("Checking"));
  const reply: RoleChatRow = { id: "reply", cursor: 3, time: 3, direction: "assistant", attachments: [],
    text: "Result", replyToMessageId: first.id };
  assert.equal(roleProgressTurns(codex, events, [first, second, reply]).get(second.id)?.running, true);
  const turns = roleProgressTurns(codex, events, [first, second, { ...reply, replyToMessageId: second.id }]);
  assert.equal(turns.get(second.id)?.running, false);
  assert.deepEqual(turns.get(second.id)?.updates.map(m => m.text), ["Checking"]);
});

test("role progress moves from a temporary row to the first linked reply without duplicating later attachments", () => {
  const events = codexEvents(input(delivery(first)), update("Checking"));
  const pending = [first];
  const open = roleProgressRows(pending, roleProgressTurns(codex, events, pending));
  assert.equal(pending.length, 1);
  assert.equal(open.length, 2);
  assert.equal(open[0], first);
  assert.equal(open[1]?.progressOnly, true);
  assert.equal(open[1]?.replyToMessageId, first.id);
  assert.deepEqual(open[1]?.progress?.updates.map(m => m.text), ["Checking"]);

  const reply: RoleChatRow = { id: "reply", direction: "assistant", cursor: 3, time: 3,
    text: "Result", replyToMessageId: first.id, attachments: [] };
  const attachment = (cursor: number): RoleChatRow => ({ ...reply, id: "file-" + cursor, cursor, time: cursor,
    text: "", attachments: [{ kind: "file", name: "report-" + cursor + ".pdf" }] });
  const rows: RoleChatRow[] = [first, { ...reply, cursor: 2, id: "unrelated", replyToMessageId: second.id },
    reply, attachment(4), attachment(5)];
  const displayed = roleProgressRows(rows, roleProgressTurns(codex, events, rows));
  assert.deepEqual(displayed.map(row => row.id), rows.map(row => row.id));
  assert.deepEqual(displayed.filter(row => row.progress).map(row => row.id), [reply.id]);
  assert.equal(displayed.some(row => row.progressOnly), false);
  assert.equal(displayed[2]?.text, "Result");
  assert.deepEqual(displayed.slice(3), rows.slice(3));
  assert.equal("progress" in reply, false);
});

const dshInput = (row: RoleChatRow) => ({ type: "user/message", data: { source: { kind: "user" }, content: delivery(row) } });
const dshMessage = (turn: number, content: string) => ({ type: "assistant/message", data: { turn, message: { content } } });
const end = (turn: number, kind: string) => ({ type: "turn/end", data: { turn, reason: { kind } } });
const dshEvents = (...items: object[]) => agentHistoryEvents("dsh", {
  records: items.map((event, i) => ({ event: { ...event, seq: i + 1 } }))
});

test("DSH shows in-flight messages but leaves the last completed message to the role reply", () => {
  const items = [dshInput(first), dshMessage(1, "Checking"), dshMessage(1, "Result")];
  const active = roleProgressTurns(dsh, dshEvents(...items), [first]).get(first.id);
  assert.equal(active?.running, true);
  assert.deepEqual(active.updates.map(m => m.text), ["Checking", "Result"]);
  const done = roleProgressTurns(dsh, dshEvents(...items, end(1, "completed")), [first]).get(first.id);
  assert.equal(done?.running, false);
  assert.deepEqual(done.updates.map(m => m.text), ["Checking"]);
});

test("DSH failure keeps prior updates but cannot adopt another turn without a role delivery", () => {
  const events = dshEvents(dshInput(first), dshMessage(1, "Before error"), end(1, "error"),
    dshMessage(2, "Other progress"), dshMessage(2, "Other reply"), end(2, "completed"),
    dshInput(second), dshMessage(3, "Retry"));
  const turns = roleProgressTurns(dsh, events, [first, second]);
  assert.equal(turns.get(first.id)?.running, false);
  assert.deepEqual(turns.get(first.id)?.updates.map(m => m.text), ["Before error"]);
  assert.deepEqual(turns.get(second.id)?.updates.map(m => m.text), ["Retry"]);
  assert.equal(turns.get(second.id)?.running, true);
});

test("a change of DSH turn ends progress even when the previous turn/end is missing", () => {
  const events = dshEvents(dshInput(first), dshMessage(1, "Original"), dshMessage(2, "Unrelated"));
  const original = roleProgressTurns(dsh, events, [first]).get(first.id);
  assert.equal(original?.running, false);
  assert.deepEqual(original.updates.map(m => m.text), ["Original"]);
});
