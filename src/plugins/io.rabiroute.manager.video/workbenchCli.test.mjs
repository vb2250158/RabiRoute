import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { buildCliImageArgs, createWorkbenchCliCatalog, discoverLocalCli, readCodexDefaultModel, workbuddyChatModels, workbuddyImageModels } from "./workbenchCli.mjs";

test("Codex displays the configured model ahead of the catalog default", async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "workbench-codex-default-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const script = path.join(directory, "app-server.cjs");
  await fs.writeFile(script, `
    const lines = require("node:readline").createInterface({ input: process.stdin });
    lines.on("line", line => {
      const { id, method } = JSON.parse(line);
      if (method === "initialize") console.log(JSON.stringify({ id, result: {} }));
      if (method === "config/read") console.log(JSON.stringify({ id, result: {
        config: { model: process.env.WORKBENCH_TEST_MODEL || null } }
      }));
      if (method === "model/list") console.log(JSON.stringify({ id, result: { data: [
        { model: "first-model" }, { model: "vendor-default", isDefault: true }
      ] } }));
    });
  `);
  const command = { executable: process.execPath, prefix: [script] };
  const options = { cwd: directory, timeout: 5000, signal: new AbortController().signal };
  assert.equal(await readCodexDefaultModel(command, { ...options, env: { ...process.env, WORKBENCH_TEST_MODEL: "configured-model" } }), "configured-model");
  assert.equal(await readCodexDefaultModel(command, { ...options, env: { ...process.env, WORKBENCH_TEST_MODEL: "" } }), "vendor-default");
});

test("retiring a silent Codex model probe closes its response reader and joins the child", { timeout: 20000 }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "workbench-codex-retire-"));
  const controller = new AbortController();
  t.after(async () => {
    controller.abort();
    await fs.rm(directory, { recursive: true, force: true });
  });
  const script = path.join(directory, "silent.cjs");
  await fs.writeFile(script, `
    const lines = require("node:readline").createInterface({ input: process.stdin });
    lines.once("line", line => {
      if (JSON.parse(line).method !== "initialize") throw Error("unexpected request");
      require("node:fs").writeFileSync("ready", String(process.pid));
    });
  `);
  const command = { executable: process.execPath, prefix: [script] };
  const options = { cwd: directory, env: process.env, signal: controller.signal };
  const probe = readCodexDefaultModel(command, { ...options, timeout: 30000 });
  const deadline = Date.now() + 10000;
  let pid;
  while (!pid && Date.now() < deadline) {
    await delay(20);
    pid = Number(await fs.readFile(path.join(directory, "ready"), "utf8").catch(() => ""));
  }
  assert.ok(pid, "the child received initialize");
  controller.abort();
  assert.equal(await probe, undefined);
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  assert.equal(await readCodexDefaultModel(command, { ...options, signal: t.signal, timeout: 200 }), undefined);
});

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

test("the public WorkBuddy catalog shows only account models and keeps private execution compatibility", async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "workbench-authorized-catalog-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const cacheFile = path.join(directory, "catalog.json");
  const base = [
    { id: "codex", installed: true, ready: true, models: [{ id: "codex-model", label: "Codex model" }], imageModels: [] },
    { id: "workbuddy", installed: true, ready: true, models: [
      { id: "startup-only", label: "Startup fallback" },
      { id: "account-model", label: "Account model with workspace support" },
      { id: "custom-local:account-only", label: "Private saved alias" },
    ], imageModels: [{ id: "image-model", label: "Image generation" }] },
  ];
  const account = [{ id: "account-model", label: "Account model" }, { id: "account-only", label: "Account only" }, { id: "auto", label: "Auto" }];
  await fs.writeFile(cacheFile, JSON.stringify({ checkedAt: Date.now(), scope: "machine", providers: base }));
  const auth = {};
  const owner = createWorkbenchCliCatalog({ cacheFile, cacheScope: "machine", workBuddyDesktopAuth: async () => auth,
    readWorkBuddyCatalog: async ({ cli }) => { assert.equal(cli, auth); return account; },
  });
  const list = await owner.list();
  const workbuddy = list.providers.find(row => row.id === "workbuddy");
  assert.deepEqual(workbuddy.models, account.map((model,index) => ({ ...model, desktopAuthorized: true, workspaceAvailable: index === 0 })));
  assert.equal(workbuddy.defaultModel, "auto");
  assert.deepEqual(workbuddy.imageModels, base[1].imageModels);
  assert.deepEqual(list.providers.find(row => row.id === "codex").models, base[0].models);
  assert.deepEqual(JSON.parse(await fs.readFile(cacheFile, "utf8")).providers, base);
  assert.deepEqual(await owner.list(), list);
  const unavailable = createWorkbenchCliCatalog({ cacheFile, cacheScope: "machine", workBuddyDesktopAuth: async () => auth,
    readWorkBuddyCatalog: async () => { throw Error("fixture account unavailable"); },
  });
  assert.deepEqual((await unavailable.list()).providers.find(row => row.id === "workbuddy").models, []);
});

test("CLI file changes refresh and publish without a new list request", async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "workbench-cli-events-"));
  const previous = { PATH: process.env.PATH, APPDATA: process.env.APPDATA, CODEX_HOME: process.env.CODEX_HOME };
  process.env.PATH = directory;
  process.env.APPDATA = directory;
  process.env.CODEX_HOME = directory;
  const changed = Promise.withResolvers();
  const saved = Promise.withResolvers();
  let notifications = 0;
  const catalog = createWorkbenchCliCatalog({
    watchChanges: true,
    validateExecutable() { throw new Error("Do not execute fixture files"); },
    onChanged() { notifications++; changed.resolve(); },
    async writeCache(_file, snapshot) { saved.resolve(snapshot); },
  });
  const deadline = new AbortController();
  t.after(async () => {
    deadline.abort();
    catalog.close();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await fs.rm(directory, { recursive: true, force: true });
  });
  const codex = path.join(directory, process.platform === "win32" ? "codex.exe" : "codex");
  const codexStatus = async () => (await catalog.list()).providers.find(row => row.id === "codex");
  catalog.start();
  assert.equal((await saved.promise).providers.find(row => row.id === "codex").installed, false);
  assert.equal(await discoverLocalCli("unregistered"), undefined);
  await fs.writeFile(path.join(directory, "unrelated.txt"), "ignored");
  await delay(400);
  assert.equal(notifications, 0);
  await fs.writeFile(codex, "CLI fixture");
  await Promise.race([changed.promise, delay(5_000, undefined, { signal: deadline.signal })
    .then(() => assert.fail("CLI update event did not arrive"))]);
  deadline.abort();
  assert.equal((await codexStatus()).installed, true);
  assert.equal(notifications, 1);
  catalog.close();
  await fs.unlink(codex);
  await delay(400);
  assert.equal(notifications, 1);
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

  const cacheFile = path.join(directory, "cli-catalog-v1.json");
  const cacheScope = "fixture-machine";
  const cacheOptions = { cacheFile, cacheScope,
    writeCache: (file, value) => fs.writeFile(file, JSON.stringify(value)),
  };
  const first = createWorkbenchCliCatalog({ ...cacheOptions, validateExecutable() { throw new Error("fixture"); } });
  const saved = await first.list();
  const persisted = JSON.parse(await fs.readFile(cacheFile, "utf8"));
  assert.deepEqual(persisted.providers, saved.providers);
  assert.ok(persisted.providers.every(row => !Object.hasOwn(row, "command")));

  let validations = 0;
  const validate = () => { validations++; throw new Error("fixture"); };
  const reopened = createWorkbenchCliCatalog({ ...cacheOptions, validateExecutable: validate });
  assert.deepEqual(await reopened.list(), saved);
  assert.equal(validations, 0, "first request after restart reuses the on-disk cache");
  await assert.rejects(reopened.resolve({ provider: "codex" }, directory, directory), /无法启动/);
  assert.equal(validations, files.length, "running a CLI still does its own initial inspection");

  const stale = { ...persisted, checkedAt: Date.now() - 6 * 60_000,
    providers: persisted.providers.map(row => ({ ...row, ready: true })),
  };
  await fs.writeFile(cacheFile, JSON.stringify(stale));
  const gate = Promise.withResolvers();
  const revalidating = createWorkbenchCliCatalog({ ...cacheOptions, async validateExecutable() {
    await gate.promise;
    validate();
  } });
  try {
    const previous = await revalidating.list();
    assert.ok(previous.providers.every(row => row.ready), "serve the old snapshot while inspection is blocked");
    const refreshed = Promise.all([revalidating.list(true), revalidating.list(true)]);
    assert.deepEqual(await revalidating.list(), previous);
    gate.resolve();
    assert.deepEqual(await refreshed, [saved, saved]);
    assert.equal(validations, files.length * 2, "parallel reads and forced refreshes share one inspection");
    assert.deepEqual(await revalidating.list(), saved);
  } finally { gate.resolve(); }
});

test("retiring the Workbench catalog cancels the authorized startup probe and joins its exit", { timeout: 8000 }, async () => {
  const began = Promise.withResolvers();
  const exited = Promise.withResolvers();
  const catalog = createWorkbenchCliCatalog({
    validateExecutable() { throw new Error("Do not launch fixture executables"); },
    workBuddyDesktopAuth: async () => ({}),
    readWorkBuddyCatalog: async ({ signal }) => {
      began.resolve(signal);
      await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
      exited.resolve();
      return [];
    },
  });
  catalog.start();
  const signal = await began.promise;
  assert.equal(signal.aborted, false);
  await catalog.close();
  assert.equal(signal.aborted, true);
  await exited.promise;
});

test("retiring the Workbench catalog discards a pending read-only desktop authorization lookup", { timeout: 8000 }, async () => {
  const began = Promise.withResolvers();
  const authorization = Promise.withResolvers();
  let probes = 0;
  const catalog = createWorkbenchCliCatalog({
    validateExecutable() { throw new Error("Do not launch fixture executables"); },
    workBuddyDesktopAuth() { began.resolve(); return authorization.promise; },
    readWorkBuddyCatalog: async () => { probes++; return []; },
  });
  try {
    catalog.start();
    await began.promise;
    await catalog.close();
    authorization.resolve({});
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(probes, 0);
  } finally { authorization.resolve(undefined); }
});
