import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  DEFAULT_CURSOR_BASE_ARGS,
  SCRIPT_PROMPT,
  buildCursorDeliveryArgs,
  classifyCursorCliFailure,
  cursorLedgerPath,
  isCursorChatId,
  normalizeCursorWorkspace,
  parseCreatedChatId,
  parseCursorCliArgs,
  parseCursorLedger,
  readCursorLedgerSync,
  writeCursorLedger
} from "./cursorCliDiscovery.js";

const CHAT_ID = "e964d630-93fb-4c35-86ce-31b7c0772022";

test("Cursor chat identity is an opaque UUID issued by the CLI", () => {
  assert.equal(isCursorChatId(CHAT_ID), true);
  assert.equal(isCursorChatId(` ${CHAT_ID} `), true);
  assert.equal(isCursorChatId("Rabi"), false);
  assert.equal(isCursorChatId("cursor-agent"), false);
  assert.equal(isCursorChatId(undefined), false);
  assert.equal(parseCreatedChatId(`preamble\n${CHAT_ID}\n trailing`), CHAT_ID);
  assert.equal(parseCreatedChatId("no chat id here"), undefined);
});

test("Cursor workspaces compare case-insensitively on Windows after normalization", () => {
  const left = normalizeCursorWorkspace("D:\\work\\sample\\");
  const right = normalizeCursorWorkspace("D:/work/sample");
  assert.ok(left.length > 0);
  assert.equal(left, right);
  assert.equal(normalizeCursorWorkspace("   "), "");
});

test("Headless delivery resumes the bound chat and keeps the prompt after the flags", () => {
  const args = buildCursorDeliveryArgs({
    message: "你好 Rabi \"quoted\" text",
    chatId: CHAT_ID,
    workspace: "D:\\work\\sample",
    baseArgs: [...DEFAULT_CURSOR_BASE_ARGS]
  });
  assert.equal(args.prompt, "你好 Rabi \"quoted\" text");
  assert.deepEqual(args.args.slice(0, 3), ["--workspace", "D:\\work\\sample", `--resume=${CHAT_ID}`]);
  assert.deepEqual(args.args.slice(3), [...DEFAULT_CURSOR_BASE_ARGS, "你好 Rabi \"quoted\" text"]);
});

test("A Windows shim launcher and a long message use the private prompt file instruction", () => {
  const scripted = buildCursorDeliveryArgs({ message: "short", chatId: CHAT_ID, baseArgs: ["-p"], scriptLauncher: true });
  assert.equal(scripted.prompt, SCRIPT_PROMPT);
  assert.deepEqual(scripted.args, [`--resume=${CHAT_ID}`, "-p", SCRIPT_PROMPT]);
  const long = buildCursorDeliveryArgs({ message: "x".repeat(2400), baseArgs: ["-p"] });
  assert.equal(long.prompt, SCRIPT_PROMPT);
  const placeholder = buildCursorDeliveryArgs({ message: "hello", baseArgs: ["-p", "-p", "{prompt}"] });
  assert.deepEqual(placeholder.args, ["-p", "-p", "hello"]);
});

test("Custom CLI arguments keep JSON and shell-like forms", () => {
  assert.deepEqual(parseCursorCliArgs(undefined), DEFAULT_CURSOR_BASE_ARGS);
  assert.deepEqual(parseCursorCliArgs('["-p","--model","sonnet-4-thinking"]'), ["-p", "--model", "sonnet-4-thinking"]);
  assert.deepEqual(parseCursorCliArgs("-p --mode plan"), ["-p", "--mode", "plan"]);
  assert.deepEqual(parseCursorCliArgs("  "), DEFAULT_CURSOR_BASE_ARGS);
});

test("Failure classification separates the six actionable Cursor states", () => {
  assert.equal(classifyCursorCliFailure({
    message: "Error: Authentication required. Please run 'agent login' first, or set CURSOR_API_KEY environment variable."
  }).kind, "not-logged-in");
  assert.equal(classifyCursorCliFailure({ stderr: "error: chat 11111111-2222-3333-4444-555555555555 not found" }).kind, "session-not-found");
  assert.equal(classifyCursorCliFailure({ stderr: "unknown session id" }).kind, "session-not-found");
  assert.equal(classifyCursorCliFailure({ message: "spawn cursor-agent ENOENT" }).kind, "not-installed");
  assert.equal(classifyCursorCliFailure({ stderr: "'cursor-agent' is not recognized as an internal or external command" }).kind, "not-installed");
  assert.equal(classifyCursorCliFailure({ timedOut: true }).kind, "timeout");
  const generic = classifyCursorCliFailure({ stderr: "Error: unexpected model response" });
  assert.equal(generic.kind, "cli-error");
  assert.match(generic.message, /Cursor CLI/);
  assert.equal(generic.detail, "Error: unexpected model response");
});

test("The chat ledger persists the bound chat id per workspace and drops malformed rows", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-cursor-ledger-"));
  t.after(async () => {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith("rabi-cursor-ledger-"));
    await fs.rm(root, { recursive: true, force: true });
  });
  assert.equal(readCursorLedgerSync(root).version, 1);
  assert.deepEqual(readCursorLedgerSync(root).workspaces, {});
  await writeCursorLedger(root, {
    version: 1,
    workspaces: {
      [normalizeCursorWorkspace(root)]: {
        chatId: CHAT_ID, name: "Rabi", workspace: root, updatedAt: "2026-12-09T00:00:00.000Z", deliveries: 2
      }
    }
  });
  const stored = readCursorLedgerSync(root);
  const entry = stored.workspaces[normalizeCursorWorkspace(root)];
  assert.equal(entry?.chatId, CHAT_ID);
  assert.equal(entry?.deliveries, 2);
  assert.equal(cursorLedgerPath(root), path.join(root, "cursor-cli", "chats.json"));
  const parsed = parseCursorLedger({
    version: 1,
    workspaces: { broken: { chatId: "not-a-chat" }, keeper: { chatId: CHAT_ID } }
  });
  assert.equal(parsed.workspaces.keeper?.chatId, CHAT_ID);
  assert.equal("broken" in parsed.workspaces, false);
  assert.equal(parseCursorLedger({ version: 2, workspaces: {} }).version, 1);
  assert.deepEqual(parseCursorLedger(null).workspaces, {});
});
