import assert from "node:assert/strict";
import test from "node:test";
import { DoubaoAuthRequired, listDoubaoSessions, readDoubaoHistory, sendDoubaoTurn } from "./acp.js";
import { createDoubaoSessionOperations } from "./sessions.js";

const nativeSession = "doubao-native-session";
const fixture = String.raw`
const mode = process.argv[1];
const respond = message => console.log(JSON.stringify({ jsonrpc: "2.0", ...message }));
const cwd = process.argv[2];
let sessionId;
require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
  const { id, method, params, result } = JSON.parse(line);
  if (id === "permission") {
    respond({ id: 3, result: { stopReason: result.outcome.outcome === "cancelled" ? "cancelled" : "end_turn" } });
    return;
  }
  if (method === "initialize") {
    respond({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } } } });
  } else if (method === "session/list") {
    if (mode === "auth") {
      respond({ id, error: { code: -32000, message: "Not logged in" } });
    } else if (params.cursor) {
      respond({ id, result: { sessions: [{ sessionId: "second", cwd }] } });
    } else {
      respond({ id, result: { sessions: [{ sessionId: "${nativeSession}", cwd, title: "Existing owner task" }], nextCursor: "next" } });
    }
  } else if (method === "session/load") {
    if (params.sessionId !== "${nativeSession}") return respond({ id, error: { code: -32602 } });
    sessionId = params.sessionId;
    for (const [session, kind, messageId, text] of [
      [sessionId, "user", "u1", "Old question"],
      [sessionId, "agent", "a1", "Old "],
      ["another-session", "agent", "wrong", "Other session"],
      [sessionId, "agent", "a1", "answer"],
      [sessionId, "agent", "a2", "Separate native message"]
    ]) respond({ method: "session/update", params: { sessionId: session, update: {
      sessionUpdate: kind + "_message_chunk", messageId, content: { type: "text", text }
    } } });
    respond({ id, result: {} });
  } else if (method === "session/prompt") {
    if (params.sessionId !== sessionId) return process.exit(7);
    if (mode === "disconnect") return process.exit(2);
    if (mode === "permission") return respond({ id: "permission", method: "session/request_permission" });
    for (const [sid, text] of [["other", "ignored"], [sessionId, params.prompt[0].text]]) {
      respond({ method: "session/update", params: { sessionId: sid, update: {
        sessionUpdate: "agent_message_chunk", content: { type: "text", text }
      } } });
    }
    respond({ id, result: { stopReason: "end_turn" } });
  } else {
    process.exit(9);
  }
});
`;

function executable(mode = "success") {
  return { executable: process.execPath, executableArgs: ["-e", fixture, mode, process.cwd()] };
}

test("reads paginated native sessions and distinguishes missing authorization", async () => {
  const result = await listDoubaoSessions(executable());
  assert.deepEqual(result.sessions.map(session => session.sessionId), [nativeSession, "second"]);
  assert.equal(result.truncated, false);
  await assert.rejects(listDoubaoSessions(executable("auth")), DoubaoAuthRequired);
});

test("two turns load the same exact session and retain only its output", async () => {
  for (const prompt of ["第一轮", "继续第一轮"]) {
    assert.deepEqual(await sendDoubaoTurn({
      ...executable(), cwd: process.cwd(), sessionId: nativeSession, prompt
    }), { sessionId: nativeSession, text: prompt });
  }
});

test("reads the original ACP history in backwards pages without prompt dispatch", async () => {
  const options = { ...executable(), cwd: process.cwd(), sessionId: nativeSession, limit: 2 };
  const latest = await readDoubaoHistory(options);
  assert.deepEqual(latest.entries.map(entry => entry.record.content), ["Old answer", "Separate native message"]);
  assert.equal(latest.nextCursor, "2");
  const older = await readDoubaoHistory({ ...options, cursor: latest.nextCursor! });
  assert.deepEqual(older.entries.map(entry => entry.record), [{ type: "message", role: "user", content: "Old question" }]);
  assert.equal(older.nextCursor, null);
});

test("Manager session operations list and send through the same original session and workspace", async () => {
  const ops = createDoubaoSessionOperations(new AbortController().signal, executable());
  assert.deepEqual(await ops["threads.list"]({ query: "owner", allowedWorkspaces: [], limit: 1, offset: 0 }),
    [{ id: nativeSession, title: "Existing owner task", cwd: process.cwd(), updatedAt: undefined }]);
  const history = await ops["threads.history"]({ sessionId: nativeSession, limit: 1 }) as Awaited<ReturnType<typeof readDoubaoHistory>>;
  assert.equal(history.entries[0].record.content, "Separate native message");
  await assert.rejects(async () => ops["threads.send"]({ threadId: nativeSession, prompt: "ignored", cwd: `${process.cwd()}/other` }), /原会话不一致/);
  const sent = await ops["threads.send"]({ threadId: nativeSession, prompt: "fixture only" });
  assert.deepEqual(sent, { threadId: nativeSession, action: "started", openedThread: false, acceptedBy: "doubao_acp_session", transport: "acp" });
});

test("WebChat owner dispatch uses the exact native session and preserves a pre-dispatch failure", async () => {
  const ops = createDoubaoSessionOperations(new AbortController().signal, executable());
  let verified = 0;
  const verify = () => { verified++; };
  const delivery = { target: { sessionId: nativeSession }, executionOptions: { cwd: process.cwd() }, prompt: "fixture only" };
  const accepted = await ops["endpoint.execute"]({}, { nativeArgs: [delivery, {}, verify] });
  assert.equal(verified, 2);
  assert.deepEqual(accepted, { threadId: nativeSession, action: "started", openedThread: false, acceptedBy: "doubao_acp_session", transport: "acp" });
  await assert.rejects(async () => ops["endpoint.execute"]({}, { nativeArgs: [
    { ...delivery, target: { sessionId: "unknown" } }, {}, verify
  ] }), { code: "DELIVERY_NOT_SENT" });
  assert.equal(verified, 3, "the missing session was resolved without starting a prompt");
});

test("reports missing sessions, refused permissions and lost turn receipts", async () => {
  const turn = { cwd: process.cwd(), sessionId: nativeSession, prompt: "继续" };
  await assert.rejects(sendDoubaoTurn({ ...turn, ...executable(), sessionId: "missing" }), /-32602/);
  await assert.rejects(sendDoubaoTurn({ ...turn, ...executable("permission") }), /未完成本轮/);
  await assert.rejects(sendDoubaoTurn({ ...turn, ...executable("disconnect") }),
    { code: "AGENT_DELIVERY_UNCONFIRMED", sessionId: nativeSession });
});
