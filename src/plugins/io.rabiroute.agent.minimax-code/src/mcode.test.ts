import assert from "node:assert/strict";
import { mkdtemp, unlink, writeFile, rmdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { findMcode, listMcodeSessions, runMcodeTurn } from "./mcode.js";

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
          const { id, method } = JSON.parse(line);
          const result = method === "initialize"
            ? { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { list: {} } } }
            : { sessions: [{ sessionId: "native-session", title: "Existing task", cwd: ${JSON.stringify(workspace)} }] };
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
