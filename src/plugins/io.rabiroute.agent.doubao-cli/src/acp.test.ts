import assert from "node:assert/strict";
import test from "node:test";
import { DoubaoAuthRequired, listDoubaoSessions, sendDoubaoTurn } from "./acp.js";

const nativeSession = "doubao-native-session";
const fixture = String.raw`
const mode = process.argv[1];
const respond = message => console.log(JSON.stringify({ jsonrpc: "2.0", ...message }));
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
      respond({ id, result: { sessions: [{ sessionId: "second" }] } });
    } else {
      respond({ id, result: { sessions: [{ sessionId: "${nativeSession}" }], nextCursor: "next" } });
    }
  } else if (method === "session/load") {
    if (params.sessionId !== "${nativeSession}") return respond({ id, error: { code: -32602 } });
    sessionId = params.sessionId;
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
  return { executable: process.execPath, executableArgs: ["-e", fixture, mode] };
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

test("reports missing sessions, refused permissions and lost turn receipts", async () => {
  const turn = { cwd: process.cwd(), sessionId: nativeSession, prompt: "继续" };
  await assert.rejects(sendDoubaoTurn({ ...turn, ...executable(), sessionId: "missing" }), /-32602/);
  await assert.rejects(sendDoubaoTurn({ ...turn, ...executable("permission") }), /未完成本轮/);
  await assert.rejects(sendDoubaoTurn({ ...turn, ...executable("disconnect") }),
    { code: "AGENT_DELIVERY_UNCONFIRMED", sessionId: nativeSession });
});
