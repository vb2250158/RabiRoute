import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  copyPromptToClipboard,
  resolveWarpExecutable,
  warpConfiguredExecutable,
  warpCopyToClipboardEnabled,
  warpOpenOnNotify,
  warpStatePath,
  warpWorkspace,
  writeWarpPrompt
} from "./warpHandoff.js";
import { planWarpLaunch, spawnWarpLaunch } from "./warpLaunch.js";

/**
 * The handoff is the only real message path of this adapter. These cases cover the
 * deterministic parts: flag parsing, the prompt file that must always be written, the
 * launch planner, and the actionable workspace failure. Nothing here launches Warp or
 * touches the system clipboard.
 */

test("route toggles parse classic truthy and falsy spellings", () => {
  assert.equal(warpOpenOnNotify({}), true);
  assert.equal(warpOpenOnNotify({ WARP_OPEN_ON_NOTIFY: "0" }), false);
  assert.equal(warpOpenOnNotify({ WARP_OPEN_ON_NOTIFY: "false" }), false);
  assert.equal(warpOpenOnNotify({ WARP_OPEN_ON_NOTIFY: "on" }), true);
  assert.equal(warpCopyToClipboardEnabled({}), true);
  assert.equal(warpCopyToClipboardEnabled({ WARP_COPY_TO_CLIPBOARD: "off" }), false);
  assert.equal(warpCopyToClipboardEnabled({ WARP_COPY_TO_CLIPBOARD: "1" }), true);
});

test("route values are trimmed and empty when unset", () => {
  assert.equal(warpWorkspace({}), "");
  assert.equal(warpWorkspace({ WARP_CWD: "  C:\\work  " }), "C:\\work");
  assert.equal(warpConfiguredExecutable({}), "");
  assert.equal(warpConfiguredExecutable({ WARP_EXE: "  /opt/Warp  " }), "/opt/Warp");
});

test("the prompt file is always written before any handoff side effect", async t => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "warp-handoff-"));
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(dataDir)), path.resolve(os.tmpdir()));
    await rm(dataDir, { recursive: true, force: true });
  });
  const promptPath = writeWarpPrompt("RabiRoute Agent 端适配烟测消息。", dataDir);
  assert.ok(promptPath.startsWith(path.join(dataDir, "warp-prompts")));
  assert.equal(await readFile(promptPath, "utf8"), "RabiRoute Agent 端适配烟测消息。");
});

test("state path lives inside the route data directory", () => {
  assert.equal(warpStatePath("/tmp/route-data"), path.join("/tmp/route-data", "warp", "handoff-state.json"));
});

test("a configured executable wins over platform discovery", () => {
  assert.equal(resolveWarpExecutable("  /opt/custom/Warp  ", "linux"), "/opt/custom/Warp");
  // Windows publishes no executable path, so discovery must stay empty instead of guessing.
  assert.equal(resolveWarpExecutable("", "win32"), "");
});

test("a missing workspace fails with the actionable workspace class before any launch", () => {
  const missing = path.join(os.tmpdir(), `warp-missing-${process.pid}-${Date.now()}`);
  assert.equal(fs.existsSync(missing), false);
  const plan = planWarpLaunch({ workspace: missing, platform: "win32" });
  assert.equal(plan.kind, "invalid-workspace");
  assert.ok(plan.message.includes("工作目录不存在"));
  // A refused plan must never spawn anything.
  spawnWarpLaunch(plan);
});

test("the Windows plan passes the deep link as an argument, not inside the command text", () => {
  const plan = planWarpLaunch({ workspace: os.tmpdir(), platform: "win32" });
  assert.equal(plan.kind, "deep-link");
  if (plan.kind !== "deep-link") return;
  assert.equal(plan.command, "powershell.exe");
  assert.ok(plan.args.includes("Start-Process -FilePath $args[0]"));
  assert.equal(plan.args[plan.args.length - 1], plan.uri);
  // The workspace must travel as the separate last argument, never concatenated.
  assert.equal(plan.args.some(argument => argument.includes(os.tmpdir())), false);
  assert.ok(plan.uri.startsWith("warp://action/new_window?path="));
  assert.equal(/prompt=|command=|cmd=/.test(plan.uri), false);
});

test("macOS and Linux fall back to documented launchers with no prompt argument", () => {
  const mac = planWarpLaunch({ platform: "darwin" });
  assert.equal(mac.kind, "deep-link");
  if (mac.kind === "deep-link") {
    assert.equal(mac.command, "open");
    assert.deepEqual(mac.args, ["-a", "Warp"]);
  }
  const linux = planWarpLaunch({ platform: "linux" });
  assert.equal(linux.kind, "deep-link");
  if (linux.kind === "deep-link") {
    assert.equal(linux.command, "xdg-open");
    assert.deepEqual(linux.args, [linux.uri]);
  }
});

test("an unsupported platform reports instead of launching", () => {
  const plan = planWarpLaunch({ platform: "aix" as NodeJS.Platform });
  assert.equal(plan.kind, "unsupported");
  if (plan.kind === "unsupported") assert.ok(plan.message.includes("请手动打开 Warp"));
  spawnWarpLaunch(plan);
});

test("clipboard writing is unimplemented on platforms other than Windows and macOS", async () => {
  assert.equal(await copyPromptToClipboard("/nonexistent/prompt.txt", "linux"), false);
});
