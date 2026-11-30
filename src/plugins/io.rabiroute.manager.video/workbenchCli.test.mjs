import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildCliImageArgs, createWorkbenchCliCatalog, workbuddyChatModels, workbuddyImageModels } from "./workbenchCli.mjs";

test("a WorkBuddy text node uses the trusted desktop owner and disables tools", async () => {
  const command = { executable: process.execPath, prefix: ["trusted-workbuddy"], bundled: true };
  const auth = { resolveLauncher: async () => command, desktopAuth: async launcher => {
    assert.equal(launcher, command);
    return "fixture-authorization-value";
  } };
  const readWorkBuddyCatalog = async ({cli}) => {
    assert.equal(cli, auth);
    return [{id:"fixture-model",label:"Fixture model"}];
  };
  const owner = createWorkbenchCliCatalog({workBuddyDesktopAuth:async()=>auth,readWorkBuddyCatalog});
  const launch = await owner.resolve({provider:"workbuddy",model:"fixture-model"},process.cwd(),process.cwd(),{textOnly:true});
  assert.equal(launch.textOnly,true);
  assert.equal(launch.argv[launch.argv.indexOf("--tools")+1],"");
  assert.ok(launch.argv.includes("--strict-mcp-config"));
  assert.equal(launch.env.CODEBUDDY_AUTH_TOKEN,"fixture-authorization-value");
  assert.equal(launch.env.NODE_OPTIONS,undefined);
  await assert.rejects(owner.resolve({provider:"workbuddy",model:"other-model"},process.cwd(),process.cwd(),{textOnly:true}),/模型列表/);
  const selection = { provider: "workbuddy", model: "fixture-model" };
  const nativeInLegacyWorkspace = await owner.resolve(selection, process.cwd(), process.cwd(), { textOnly: true, legacyPanelAuth: true });
  assert.equal(nativeInLegacyWorkspace.env.CODEBUDDY_AUTH_TOKEN, "fixture-authorization-value");
  let authorizationLookups = 0;
  const blockedLegacy = createWorkbenchCliCatalog({
    workBuddyDesktopAuth: async () => { authorizationLookups++; return auth; },
    readWorkBuddyCatalog,
    validateExecutable: async () => { throw Error("fixture blocks legacy launcher"); },
  });
  for (const [choice, options] of [
    [selection, { textOnly: false }],
    [selection, { textOnly: true, allowShell: true }],
    [{ ...selection, model: "custom-local:fixture-model" }, { textOnly: true }],
    [{ provider: "workbuddy" }, { textOnly: true }],
  ]) {
    await assert.rejects(blockedLegacy.resolve(choice, process.cwd(), process.cwd(), { ...options, legacyPanelAuth: true }), /未安装或无法启动/);
  }
  assert.equal(authorizationLookups, 0);
});

test("the WorkBuddy model catalog takes precedence over incomplete help output", async () => {
  const help = "--model <model> supported: (auto, old-model, custom-local:example)";
  const command = { executable: "fixture", prefix: [] };
  const rows = [{ id: "auto", label: "Auto" }, { id: "invalid id", label: "Invalid" },
    { id: "example", label: "Example" }, { id: "custom-local:example", label: "Private connection" },
    { id: "example", label: "Duplicate" }];
  const models = await workbuddyChatModels(command, help, async options => {
    assert.equal(options.executable, command);
    assert.equal(options.prompt, undefined);
    return rows;
  });
  assert.deepEqual(models, [rows[0], rows[2], rows[3]]);
});

test("older WorkBuddy releases can still list models through help", async () => {
  const models = await workbuddyChatModels({}, "--model <model> supported: (legacy-model)", async () => {
    throw new Error("Unsupported catalog protocol");
  });
  assert.deepEqual(models, [{ id: "legacy-model", label: "legacy-model" }]);
});

test("WorkBuddy image discovery keeps enabled text-to-image IDs and excludes edit and chat IDs", () => {
  const product = { productFeatures: { ImageGen: true }, models: [
    { id: "sample-image", name: "Sample Image", tags: ["text-to-image"] },
    { id: "sample-edit", tags: ["image-to-image"] },
    { id: "sample-chat", tags: ["chat"] },
    { id: "unavailable-image", tags: ["text-to-image"], disabled: true },
  ] };
  assert.deepEqual(workbuddyImageModels(product), [{ id: "sample-image", label: "Sample Image" }]);
  assert.deepEqual(workbuddyImageModels({ ...product, productFeatures: {} }), []);
});

test("image CLI commands isolate settings, hooks, extensions, and shell", () => {
  const get = (argv, option) => argv[argv.indexOf(option) + 1];
  const cwd = path.join(os.tmpdir(), "private image");
  const codex = buildCliImageArgs("codex", "default", cwd);
  assert.equal(get(codex, "--sandbox"), "read-only");
  assert.equal(get(codex, "--cd"), cwd);
  assert.equal(codex.at(-1), "-");
  assert.ok(codex.includes("--ignore-user-config") && codex.includes("--ignore-rules"));
  assert.deepEqual(codex.flatMap((arg, index) => arg === "--disable" ? [codex[index + 1]] : []),
    ["shell_tool", "plugins", "hooks", "multi_agent"]);
  assert.ok(codex.includes("mcp_servers={}"));

  const workbuddy = buildCliImageArgs("workbuddy", "sample-image", cwd);
  assert.equal(get(workbuddy, "--tools"), "ImageGen");
  assert.equal(get(workbuddy, "--allowedTools"), "ImageGen");
  assert.equal(get(workbuddy, "--setting-sources"), "none");
  assert.equal(get(workbuddy, "--permission-mode"), "dontAsk");
  assert.equal(JSON.parse(get(workbuddy, "--settings")).disableAllHooks, true);
  assert.ok(workbuddy.includes("--strict-mcp-config"));
  assert.equal(get(workbuddy, "--text-to-image-model"), "sample-image");
});

test("CLI discovery validates each detected executable before probing it", async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "workbench-cli-"));
  const previousPath = process.env.PATH;
  t.after(async () => {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    await fs.rm(directory, { recursive: true, force: true });
  });
  const files = ["codebuddy", "codex"].map(name =>
    path.join(directory, process.platform === "win32" ? `${name}.exe` : name));
  await Promise.all(files.map(file => fs.writeFile(file, "probe fixture")));
  process.env.PATH = directory;
  const validated = new Set();
  const catalog = createWorkbenchCliCatalog({
    validateExecutable(file) {
      validated.add(file);
      throw new Error("Not on a local execution drive");
    },
  });
  const { providers } = await catalog.list();
  assert.deepEqual(validated, new Set(await Promise.all(files.map(file => fs.realpath(file)))));
  assert.equal(providers.length, files.length);
  assert.ok(providers.every(provider => provider.installed && !provider.ready));
  await assert.rejects(catalog.resolve({ provider: "codex" }, directory, directory), /无法启动/);
});
