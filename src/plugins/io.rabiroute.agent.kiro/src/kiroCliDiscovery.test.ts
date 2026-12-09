import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  classifyKiroFailure,
  emptyKiroLedger,
  findKiroSessionId,
  isKiroSessionId,
  kiroLedgerPath,
  kiroFailureError,
  normalizeKiroWorkspace,
  parseKiroLedger,
  parseKiroSessionList,
  parseKiroWhoAmI,
  readKiroLedger,
  writeKiroLedger
} from "./kiroCliDiscovery.js";

/**
 * Contract tests for the read-only Kiro discovery surface.
 * Sources: https://kiro.dev/docs/cli/chat/session-management/ ,
 * https://kiro.dev/docs/getting-started/authentication/ ,
 * https://kiro.dev/docs/reference/exit-codes/
 */

const UUID = "f2946a26-3735-4b08-8d05-c928010302d5";

test("session ids are UUIDs or cloud sess_ ids, and nothing else", () => {
  assert.equal(isKiroSessionId(UUID), true);
  assert.equal(isKiroSessionId(` ${UUID} `), true);
  assert.equal(isKiroSessionId("sess_abc123xyz"), true);
  assert.equal(isKiroSessionId("f2946a26"), false);
  assert.equal(isKiroSessionId(""), false);
  assert.equal(isKiroSessionId(undefined), false);
  assert.equal(isKiroSessionId("RabiRoute Kiro"), false);
});

test("free-text session id extraction is bounded to whole tokens", () => {
  assert.equal(findKiroSessionId(`kiro-cli chat --resume-id ${UUID}`), UUID);
  assert.equal(findKiroSessionId("nothing here"), undefined);
  // A longer hex run must not be sliced into a fake UUID.
  assert.equal(findKiroSessionId(`abcdef${UUID.slice(0, 8)}`), undefined);
});

test("workspace normalization unifies separators and trailing slashes", () => {
  const left = normalizeKiroWorkspace("C:\\work\\repo\\");
  const right = normalizeKiroWorkspace("C:/work/repo");
  assert.equal(left, right);
  assert.equal(normalizeKiroWorkspace(""), "");
});

test("whoami JSON is read through the documented states without inventing a login", () => {
  const loggedIn = parseKiroWhoAmI(JSON.stringify({ isLoggedIn: true, authenticationMethod: "Builder ID", email: "user@example.com" }));
  assert.equal(loggedIn.loggedIn, true);
  assert.equal(loggedIn.authKind, "Builder ID");

  const loggedOut = parseKiroWhoAmI(JSON.stringify({ isLoggedIn: false }));
  assert.equal(loggedOut.loggedIn, false);

  const plain = parseKiroWhoAmI("Not logged in. Run kiro-cli login to sign in.");
  assert.equal(plain.loggedIn, false);

  const plainLoggedIn = parseKiroWhoAmI("Logged in with IAM Identity Center (https://my-org.awsapps.com/start)");
  assert.equal(plainLoggedIn.loggedIn, true);

  // An unreadable payload must not be reported as signed in.
  const unknown = parseKiroWhoAmI("<<garbage>>");
  assert.equal(unknown.loggedIn, false);
});

test("session listing only accepts lines that carry a full session id", () => {
  const stdout = [
    "Saved chat sessions for C:\\work\\repo",
    `  1. ${UUID}  RabiRoute Kiro  2026-12-09T10:11:12Z`,
    "  2. no-id-line  some other text",
    "",
    `  3. ${UUID}  duplicate row`
  ].join("\n");
  const records = parseKiroSessionList(stdout);
  assert.equal(records.length, 1);
  assert.equal(records[0].sessionId, UUID);
  assert.match(records[0].name, /RabiRoute Kiro/);
  assert.equal(records[0].updatedAt, "2026-12-09T10:11:12.000Z");
  assert.equal(records[0].userNamed, false);
});

test("a session listing without ids yields no rows instead of a fake session", () => {
  assert.deepEqual(parseKiroSessionList("No saved chat sessions"), []);
  assert.deepEqual(parseKiroSessionList(""), []);
});

test("failure classification follows the documented exit codes first", () => {
  assert.equal(classifyKiroFailure({ exitCode: 3, stderr: "mcp failed" }).kind, "mcp-startup-failed");
  assert.equal(classifyKiroFailure({ exitCode: 4, stderr: "stopping (exit 4)" }).kind, "agent-not-found");
  assert.equal(classifyKiroFailure({ timedOut: true }).kind, "timeout");
  assert.equal(classifyKiroFailure({ exitCode: 1, stderr: "Failed to start session: Session is active in another process (PID 4242)" }).kind, "session-busy");
  assert.equal(classifyKiroFailure({ exitCode: 1, stderr: "No saved chat sessions" }).kind, "session-not-found");
  assert.equal(classifyKiroFailure({ exitCode: 1, stderr: "Not logged in. Run kiro-cli login to sign in." }).kind, "not-logged-in");
  assert.equal(classifyKiroFailure({ message: "spawn kiro-cli ENOENT" }).kind, "not-installed");
  assert.equal(classifyKiroFailure({ exitCode: 1, stderr: "does not fit in the model's context window" }).kind, "prompt-too-large");
  assert.equal(classifyKiroFailure({ exitCode: 1, stderr: "something else broke" }).kind, "cli-error");
});

test("every failure message stays actionable", () => {
  const kinds = ["not-installed", "not-logged-in", "session-not-found", "session-busy", "agent-not-found",
    "mode-unavailable", "mcp-startup-failed", "workspace-missing", "prompt-too-large", "timeout", "cli-error"] as const;
  for (const kind of kinds) {
    const error = kiroFailureError({ kind, message: `msg:${kind}` });
    assert.equal((error as Error & { code?: string }).code, kind);
    assert.match(error.message, new RegExp(`msg:${kind}`));
  }
});

test("the adapter ledger round-trips and drops unusable rows", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "kiro-ledger-"));
  try {
    assert.deepEqual(await readKiroLedger(root), emptyKiroLedger());
    await writeKiroLedger(root, {
      version: 1,
      workspaces: {
        "c:/work/repo": { sessionId: UUID, name: "RabiRoute Kiro", workspace: "C:/work/repo", updatedAt: "2026-12-09T00:00:00.000Z", deliveries: 1 }
      }
    });
    const round = await readKiroLedger(root);
    assert.equal(round.workspaces["c:/work/repo"]?.sessionId, UUID);
    assert.equal(path.basename(kiroLedgerPath(root)), "sessions.json");

    const parsed = parseKiroLedger({
      version: 1,
      workspaces: {
        bad: { sessionId: "not-an-id" },
        good: { sessionId: UUID, updatedAt: "2026-12-09T00:00:00.000Z", deliveries: 2 }
      }
    });
    assert.deepEqual(Object.keys(parsed.workspaces), ["good"]);

    assert.deepEqual(parseKiroLedger({ version: 2 }), emptyKiroLedger());
    assert.deepEqual(parseKiroLedger(undefined), emptyKiroLedger());
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
