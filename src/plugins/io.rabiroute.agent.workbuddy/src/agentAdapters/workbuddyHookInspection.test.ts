import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { inspectWorkbuddyHooks, type WorkbuddyHookState } from "./workbuddyHookInspection.js";
import {
  preserveOtherHooks, materializeHookDeclaration, workbuddyHookDeclarationPath, workbuddyHookEntryPath, workbuddyHookPackageRoot, type HookDeclaration
} from "./workbuddyHookLayout.js";

async function fixture(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-workbuddy-hook-inspect-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const paths = { installRoot: path.join(root, "Hook files"), settingsPath: path.join(root, "settings.json") };
  // Use the shipped declaration as the fixture's target, not a second list of events.
  const source = await fs.readFile(new URL("../../../rabi-workbuddy-context/hooks/hooks.json", import.meta.url), "utf8");
  const declaration = JSON.parse(source) as { hooks: HookDeclaration };
  const expected = materializeHookDeclaration(declaration.hooks, paths.installRoot);
  const declarationPath = workbuddyHookDeclarationPath(workbuddyHookPackageRoot(root));
  await fs.mkdir(path.dirname(declarationPath), { recursive: true });
  await fs.writeFile(declarationPath, source, "utf8");
  const entry = workbuddyHookEntryPath(paths.installRoot);
  const companionDir = path.join(path.dirname(entry), "lib");
  const executed = path.join(root, "unexpected-execution.txt");
  await fs.mkdir(companionDir, { recursive: true });
  const files = [entry, ...["rabi-manager-client.mjs", "timeout-settings.mjs", "windows-host-discovery.mjs"].map(name => path.join(companionDir, name))];
  for (const file of files) {
    const source = `import fs from "node:fs"; fs.writeFileSync(${JSON.stringify(executed)}, "ran");\n`;
    await fs.writeFile(file, source, "utf8");
    const bundled = path.join(workbuddyHookPackageRoot(root), path.relative(paths.installRoot, file));
    await fs.mkdir(path.dirname(bundled), { recursive: true });
    await fs.writeFile(bundled, source, "utf8");
  }
  return {
    paths, expected, entry, companionDir, executed, declarationPath,
    save: (settings: unknown) => fs.writeFile(paths.settingsPath, JSON.stringify(settings), "utf8"),
    async expect(state: WorkbuddyHookState, signal?: AbortSignal, reason?: string) {
      assert.deepEqual(await inspectWorkbuddyHooks(root, { paths, signal }), { hooks: { state, ...(reason ? { reason } : {}) } });
    }
  };
}

const userHook = { hooks: [{ type: "command", command: "node my-existing-hook.js", timeout: 12 }] };

test("exact WorkBuddy settings and installed scripts are ready without any execution or write", async t => {
  const f = await fixture(t);
  await f.save({ hooks: { ...f.expected, Stop: [...f.expected.Stop, userHook] }, otherSetting: { retained: true } });
  const before = await fs.readFile(f.paths.settingsPath);
  const scriptBefore = await fs.readFile(f.entry);
  await f.expect("ready");
  assert.deepEqual(await fs.readFile(f.paths.settingsPath), before);
  assert.deepEqual(await fs.readFile(f.entry), scriptBefore);
  await assert.rejects(fs.access(f.executed), { code: "ENOENT" });
});

test("absent, partial, or incomplete user-level installation is missing", async t => {
  const f = await fixture(t);
  await f.expect("missing");
  await f.save({ hooks: { Stop: [userHook] } });
  await f.expect("missing");
  await f.save({ hooks: { Stop: [...f.expected.Stop, userHook] } });
  await f.expect("missing");
  await f.save({ hooks: f.expected });
  await fs.unlink(path.join(f.companionDir, "rabi-manager-client.mjs"));
  await f.expect("missing");
});

test("an incidental marker, wrong install path, or duplicate group is not a managed Hook", async t => {
  const f = await fixture(t);
  const [managed] = f.expected.Stop;
  const [command] = managed.hooks!;
  for (const invalidStop of [
    [{ hooks: [{ type: "command", command: "echo rabi-workbuddy-hook.mjs" }] }],
    [{ hooks: [{ ...command, command: command.command!.replace(JSON.stringify(f.paths.installRoot), JSON.stringify("elsewhere")) }] }],
    [{ ...managed, matcher: "SomeTool" }],
    [managed, managed]
  ]) {
    await f.save({ hooks: { ...f.expected, Stop: invalidStop } });
    await f.expect("failed");
  }
});

test("unknown, unreadable, or disabled setup fails without claiming missing", async t => {
  const f = await fixture(t);
  for (const settings of [
    [], { hooks: [] }, { hooks: { Stop: null } }, { hooks: { Stop: [{ hooks: null }] } },
    { hooks: f.expected, disableAllHooks: true }, { enabledPlugins: { "rabi-workbuddy-context@fixture": true } }
  ]) {
    await f.save(settings);
    await f.expect("failed");
  }
  await fs.writeFile(f.paths.settingsPath, "{ invalid json", "utf8");
  await f.expect("failed");
  await fs.writeFile(f.paths.settingsPath, Buffer.alloc(1024 * 1024 + 1));
  await f.expect("failed");
  await f.save({ hooks: f.expected });
  const originalScript = await fs.readFile(f.entry);
  await fs.writeFile(f.entry, "// content different from the bundled entry\n");
  await f.expect("failed", undefined, "script_mismatch");
  await f.save({ hooks: { Stop: f.expected.Stop } });
  await f.expect("failed", undefined, "script_mismatch");
  await fs.writeFile(f.entry, originalScript);
  await fs.unlink(f.declarationPath);
  await f.expect("failed");
  await f.expect("failed", AbortSignal.abort());
});

test("permission errors from the filesystem are not absence", async t => {
  const f = await fixture(t);
  await f.save({ hooks: f.expected });
  const originalOpen = fs.open;
  const stub = t.mock.method(fs, "open", async (...args: Parameters<typeof fs.open>) => {
    if (args[0] === f.paths.settingsPath) throw Object.assign(new Error("fixture access denied"), { code: "EACCES" });
    return originalOpen(...args);
  });
  await f.expect("failed");
  assert.equal(stub.mock.callCount(), 1);
});

test("legacy longer timeouts retain installed status, shorter or invalid values do not", async t => {
  const f = await fixture(t);
  const stop = f.expected.Stop[0].hooks![0];
  const timeout = stop.timeout!;
  for (const value of [timeout + 6, timeout - 1, 0]) {
    stop.timeout = value;
    await f.save({ hooks: f.expected });
    await f.expect(value > timeout ? "ready" : "failed");
  }
});

test("mixed groups report exact managed commands and preserve neighboring hooks on update", async t => {
  const f = await fixture(t);
  const stop = { hooks: [...f.expected.Stop[0].hooks!, ...userHook.hooks] };
  await f.save({ hooks: { ...f.expected, Stop: [stop] } });
  await f.expect("ready");
  assert.deepEqual(preserveOtherHooks([stop]), [userHook]);
  assert.equal(stop.hooks.length, 2);
});
