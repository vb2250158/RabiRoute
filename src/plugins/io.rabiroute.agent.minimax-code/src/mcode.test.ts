import { DatabaseSync } from "node:sqlite";
import { readMiniMaxIndex, watchMiniMaxIndex } from "./sessionIndex.js";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, unlink, writeFile, rmdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { miniMaxSkillsDirectory, findMiniMaxDesktop, findMcode, listMcodeSessions, runMcodeTurn } from "./mcode.js";
import { createMcodeSessionOperations } from "./sessions.js";

test("MiniMax skills use the configured user data directory, never the built-in directory", () => {
  const home = path.resolve("user");
  assert.equal(miniMaxSkillsDirectory({}, home), path.join(home, ".minimax", "skills"));
  assert.equal(miniMaxSkillsDirectory({ MINIMAX_DATA_DIR: " custom ", MAVIS_DATA_DIR: "legacy" }), path.resolve("custom", "skills"));
  assert.equal(miniMaxSkillsDirectory({ MAVIS_DATA_DIR: "legacy" }), path.resolve("legacy", "skills"));
});

test("MiniMax Code discovery and turns keep the full session ID and send the prompt on stdin", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "rabi-mcode-test-"));
  const file = path.join(workspace, "mcode.mjs");
  const prompt = '原样投递\n" & | %PATH%';
  try {
    await writeFile(file, `
      import { createInterface } from "node:readline";
      const [, , command, ...args] = process.argv;
      if (command === "acp") {
        for await (const line of createInterface({ input: process.stdin })) {
          const { id, method, params } = JSON.parse(line);
          if (method === "session/load") {
            for (const [sessionId, sessionUpdate, text] of [
              ["other-session", "user_message_chunk", "ignore"],
              [params.sessionId, "user_message_chunk", "previous question"],
              [params.sessionId, "agent_message_chunk", "previous "],
              [params.sessionId, "agent_message_chunk", "answer"]
            ]) {
              process.stdout.write(JSON.stringify({ jsonrpc: "2.0", method: "session/update",
                params: { sessionId, update: { sessionUpdate, content: { type: "text", text } } } }) + "\\n");
            }
          }
          const result = method === "initialize"
            ? { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } } }
            : method === "session/load" ? { sessionId: params.sessionId }
              : params.cursor ? { sessions: [{ sessionId: "second-session", cwd: ${JSON.stringify(workspace)} }] }
                : { sessions: [{ sessionId: "native-session", title: "Existing task", cwd: ${JSON.stringify(workspace)} }], nextCursor: "next" };
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
        }
      } else {
        let text = "";
        for await (const chunk of process.stdin) text += chunk;
        const target = args.find(value => value.startsWith("--session="));
        if (target === "--session=requires-login") {
          console.error("mcode exec failed: Sign in to MiniMax to use Agent features.");
          process.exit(1);
        }
        const ok = target === "--session=native-session" && JSON.parse(text).prompt === ${JSON.stringify(prompt)};
        console.log(JSON.stringify({ schemaVersion: 1, type: "exec.result", status: "succeeded",
          sessionId: ok ? "native-session" : "unexpected-session", turnId: "native-turn" }));
      }
    `, "utf8");
    const launch = findMcode({ RABI_MINIMAX_CODE_BIN: file });
    assert.ok(launch);
    const listing = await listMcodeSessions(launch);
    assert.deepEqual(listing.sessions, [{ sessionId: "native-session", title: "Existing task", cwd: workspace }]);
    assert.equal(listing.hasMore, true);
    const operations = createMcodeSessionOperations(new AbortController().signal, () => false, () => launch);
    const list = await operations["threads.list"]({ query: "second", limit: 10, offset: 0, allowedWorkspaces: [workspace] });
    assert.deepEqual((list as { id: string }[]).map(row => row.id), ["second-session"]);
    const history = await operations["threads.history"]({ sessionId: "native-session", limit: 2 }) as { entries: { record: { content: string } }[] };
    assert.deepEqual(history.entries.map(entry => entry.record.content), ["previous question", "previous answer"]);
    await assert.rejects(async () => operations["threads.send"]({ threadId: "native-session", prompt, cwd: path.dirname(workspace) }), /工作目录/);
    const send = { target: { sessionId: "native-session" }, prompt, executionOptions: { cwd: workspace } };
    let checks = 0;
    const sent = await operations["endpoint.execute"]({}, { nativeArgs: [send, {}, () => { checks++; }] });
    assert.equal((sent as { nativeTurnId: string }).nativeTurnId, "native-turn");
    assert.equal(checks, 2);
    const result = await runMcodeTurn(launch, { sessionId: "native-session", workspace, prompt });
    assert.deepEqual(result, { sessionId: "native-session", turnId: "native-turn" });
    await assert.rejects(runMcodeTurn(launch, { sessionId: "another-session", workspace, prompt }),
      { code: "AGENT_DELIVERY_UNCONFIRMED", sessionId: "another-session" });
    await assert.rejects(runMcodeTurn(launch, { sessionId: "requires-login", workspace, prompt }),
      { code: "MINIMAX_CODE_LOGIN_REQUIRED" });
    await assert.rejects(runMcodeTurn(launch, { sessionId: "", workspace, prompt }), /完整会话/);
  } finally {
    await unlink(file).catch(() => {});
    await rmdir(workspace);
  }
});

test("a busy MiniMax Code session stays unsent so the delivery keeps its queue behavior", async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), "rabi-mcode-busy-"));
  const file = path.join(workspace, "mcode.mjs");
  const prompt = "排队烟测";
  try {
    await writeFile(file, `
      import { createInterface } from "node:readline";
      const [, , command] = process.argv;
      if (command === "acp") {
        for await (const line of createInterface({ input: process.stdin })) {
          const { id, method } = JSON.parse(line);
          const result = method === "initialize"
            ? { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } } }
            : { sessions: [{ sessionId: "busy-session", title: "Busy task", cwd: ${JSON.stringify(workspace)} }] };
          process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
        }
      } else {
        for await (const chunk of process.stdin) void chunk;
        console.log(JSON.stringify({ schemaVersion: 1, type: "exec.result", status: "failed",
          sessionId: "busy-session", turnId: "busy-turn",
          error: { category: "runtime", code: "local_session_busy", message: "Session already has an active Turn." } }));
      }
    `, "utf8");
    const launch = findMcode({ RABI_MINIMAX_CODE_BIN: file });
    assert.ok(launch);
    await assert.rejects(runMcodeTurn(launch, { sessionId: "busy-session", workspace, prompt }),
      { code: "AGENT_DELIVERY_TARGET_BUSY", sessionId: "busy-session" });
    const operations = createMcodeSessionOperations(new AbortController().signal, () => false, () => launch);
    await assert.rejects(async () => operations["threads.send"]({ threadId: "busy-session", prompt }),
      { code: "DELIVERY_NOT_SENT" });
    const queued = { target: { sessionId: "busy-session" }, prompt, executionOptions: { cwd: workspace, minimaxCodeDeliveryMode: "queue" } };
    await assert.rejects(async () => operations["endpoint.execute"]({}, { nativeArgs: [queued, {}, () => { }] }),
      { code: "DELIVERY_NOT_SENT" });
    const steered = { target: { sessionId: "busy-session" }, prompt, executionOptions: { cwd: workspace, minimaxCodeDeliveryMode: "steer" } };
    await assert.rejects(async () => operations["endpoint.execute"]({}, { nativeArgs: [steered, {}, () => { }] }),
      { code: "AGENT_DELIVERY_STEER_UNSUPPORTED" });
  } finally {
    await unlink(file).catch(() => {});
    await rmdir(workspace);
  }
});

test("MiniMax Code Desktop needs a real launcher, independently of mcode", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "mini-presence-"));
  const dir = path.join(root, "Programs", "MiniMax Code");
  const exe = path.join(dir, "MiniMax Code.exe");
  const env = { LOCALAPPDATA: root };
  await mkdir(dir, { recursive: true });
  try {
    assert.equal(findMiniMaxDesktop(env, "win32"), undefined);
    await writeFile(exe, "");
    assert.equal(findMiniMaxDesktop(env, "win32"), undefined);
    await writeFile(exe, "fixture");
    assert.equal(findMiniMaxDesktop(env, "win32"), exe);
    assert.equal(findMcode({ ...env, RABI_MINIMAX_CODE_BIN: exe + ".missing" }), undefined);
  } finally {
    await unlink(exe);
    await rmdir(dir);
    await rmdir(path.dirname(dir));
    await rmdir(root);
  }
});

test("MiniMax uses visible primary conversations and committed native state without launching ACP", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "rabi-mini-index-"));
  const file = path.join(root, "runtime-state.sqlite");
  assert.equal(readMiniMaxIndex(file), undefined);
  const db = new DatabaseSync(file);
  let close: (() => void) | undefined;
  t.after(async () => {
    close?.();
    db.close();
    await unlink(file);
    await rmdir(root);
  });
  assert.equal(readMiniMaxIndex(file), undefined);
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE local_runtime_sessions(session_id, title, workspace_dir, project_workspace_dir, updated_at_ms,
      status, visibility, archived, session_kind, parent_session_id);`);
  const insert = db.prepare("INSERT INTO local_runtime_sessions VALUES(?, 'Conversation', ?, NULL, 123456, ?, ?, ?, ?, ?)");
  insert.run("main", root, "running", "visible", 0, "conversation", null);
  insert.run("archived", root, "running", "visible", 1, "conversation", null);
  insert.run("hidden", root, "running", "hidden", 0, "conversation", null);
  insert.run("child", root, "running", "visible", 0, "task", "main");
  const ops = createMcodeSessionOperations(new AbortController().signal, () => true,
    () => { throw new Error("unexpected CLI"); }, () => readMiniMaxIndex(file));
  const list = async (allowedWorkspaces: string[]) => await ops["threads.list"]({
    query: "", limit: 20, offset: 0, allowedWorkspaces
  }) as Array<{id: string; status?: string}>;
  assert.deepEqual((await list([root])).map(row => [row.id, row.status]), [["main", "running"]]);
  assert.deepEqual(await list([path.join(root, "other")]), []);
  const updated = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("missing WAL notification")), 4000);
    close = watchMiniMaxIndex(() => { clearTimeout(timer); resolve(); }, file);
  });
  db.exec("UPDATE local_runtime_sessions SET status = 'blocked' WHERE session_id = 'main'");
  await updated;
  assert.equal((await list([]))[0].status, "waiting");
  db.exec("UPDATE local_runtime_sessions SET status = 'idle' WHERE session_id = 'main'");
  assert.equal((await list([]))[0].status, "idle");
  db.exec("UPDATE local_runtime_sessions SET status = 'unknown' WHERE session_id = 'main'");
  assert.equal((await list([]))[0].status, undefined);
});
