import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  copyPromptToClipboard,
  isZedCliExecutable,
  openZedEditor,
  resolveZedExecutable,
  zedCopyToClipboardEnabled,
  zedOpenOnNotify,
  zedStatePath,
  writeZedPrompt
} from "./zedHandoff.js";

/**
 * The handoff is the only real message path of this adapter. These cases cover the
 * deterministic parts: flag parsing, the prompt file that must always be written, the
 * executable decision, and the actionable workspace failure. Nothing here launches an
 * editor or touches the system clipboard.
 */

test("route toggles parse classic truthy and falsy spellings", () => {
  assert.equal(zedOpenOnNotify({}), true);
  assert.equal(zedOpenOnNotify({ ZED_OPEN_ON_NOTIFY: "0" }), false);
  assert.equal(zedOpenOnNotify({ ZED_OPEN_ON_NOTIFY: "false" }), false);
  assert.equal(zedOpenOnNotify({ ZED_OPEN_ON_NOTIFY: "on" }), true);
  assert.equal(zedCopyToClipboardEnabled({}), true);
  assert.equal(zedCopyToClipboardEnabled({ ZED_COPY_TO_CLIPBOARD: "off" }), false);
  assert.equal(zedCopyToClipboardEnabled({ ZED_COPY_TO_CLIPBOARD: "1" }), true);
});

test("the prompt file is always written before any handoff side effect", async t => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "zed-handoff-"));
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(dataDir)), path.resolve(os.tmpdir()));
    await rm(dataDir, { recursive: true, force: true });
  });
  const promptPath = writeZedPrompt("RabiRoute Agent 端适配烟测消息。", dataDir);
  assert.ok(promptPath.startsWith(path.join(dataDir, "zed-prompts")));
  assert.equal(await readFile(promptPath, "utf8"), "RabiRoute Agent 端适配烟测消息。");
});

test("state path lives inside the route data directory", () => {
  assert.equal(zedStatePath("/tmp/route-data"), path.join("/tmp/route-data", "zed", "handoff-state.json"));
});

test("a configured executable wins over platform discovery", () => {
  assert.equal(resolveZedExecutable("  /opt/custom/zed  ", {}, "linux"), "/opt/custom/zed");
});

test("the CLI re-export keeps the GUI binary out of the CLI path", () => {
  assert.equal(isZedCliExecutable("/opt/zed/bin/zed", "linux"), true);
  assert.equal(isZedCliExecutable("C:\\Programs\\Zed\\Zed.exe", "win32"), false);
});

test("a missing workspace fails with the actionable workspace class before any launch", async () => {
  const missing = path.join(os.tmpdir(), `zed-missing-${process.pid}-${Date.now()}`);
  assert.equal(fs.existsSync(missing), false);
  const result = await openZedEditor({ workspace: missing });
  assert.equal(result.ok, false);
  assert.equal(result.code, "workspace-missing");
  assert.ok(result.message.includes("工作目录不存在"));
});

test("clipboard writing is unimplemented on platforms other than Windows and macOS", async () => {
  const result = await copyPromptToClipboard("/nonexistent/prompt.txt", "linux");
  assert.equal(result, false);
});
