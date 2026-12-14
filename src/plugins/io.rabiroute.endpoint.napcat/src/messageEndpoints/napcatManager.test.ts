import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { NapcatState } from "../../../../shared/napcatStateContract.js";
import {
  autoLoginNapcatInstancesOnRabiStart,
  ensureNapcatInstanceReady,
  launchNapcatInstance,
  prepareOneBotConfigForLaunch,
  observeNapcatGuardianInstance,
  relaunchNapcatGuardianInstance,
  napcatStatusHasUsableConnection,
  readNapcatLoginPanel,
  resolveNapcatLaunchPlan,
  restartNapcatInstance,
  runNapcatLoginAction,
  testNapcatHealth
} from "./napcatManager.js";

test("prelaunch restores a truncated account from its own protocol and preserves malformed nonempty data", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "napcat-truncated-"));
  const file = path.join(dir, "onebot11_10001.json");
  const peer = path.join(dir, "napcat_protocol_10001.json");
  const sibling = path.join(dir, "napcat_protocol_10002.json");
  t.after(() => {
    for (const entry of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, entry));
    fs.rmdirSync(dir);
  });
  const binding = { id: "test", name: "QQ", enabled: true, gatewayPort: 8777, botUserId: "10001", httpUrl: "http://127.0.0.1:3001" };
  const start = () => prepareOneBotConfigForLaunch(binding, { found: true, configPath: path.join(dir, "webui.json") });
  fs.writeFileSync(file, "");
  fs.writeFileSync(peer, JSON.stringify({ enable: true, network: { websocketServers: [{ name: "mine" }] } }));
  fs.writeFileSync(sibling, "{}");
  start();
  const { network } = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(network.httpServers[0].port, 3001);
  assert.equal(network.websocketClients[0].url, "ws://127.0.0.1:8777");
  assert.equal(network.websocketServers[0].name, "mine");
  fs.writeFileSync(peer, " ");
  start();
  assert.equal(fs.readdirSync(dir).filter(name => name.endsWith(".damaged")).length, 1);
  assert.equal(JSON.parse(fs.readFileSync(peer, "utf8")).network.websocketServers[0].name, "mine");
  fs.writeFileSync(file, "{");
  assert.throws(start, SyntaxError);
  assert.equal(fs.readFileSync(file, "utf8"), "{");
  assert.equal(fs.readFileSync(sibling, "utf8"), "{}");
});

function interruptedAccount(t: test.TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "napcat-interrupted-"));
  const file = path.join(dir, "onebot11_10001.json");
  const protocol = path.join(dir, "napcat_protocol_10001.json");
  const webui = path.join(dir, "webui.json");
  const sibling = path.join(dir, "onebot11_10002.json");
  const instance = { id: "test", name: "QQ", enabled: true, workingDir: dir, gatewayPort: 8777,
    botUserId: "10001", httpUrl: "http://127.0.0.1:3001" };
  const prepare = (guard?: () => void) => prepareOneBotConfigForLaunch(instance, { found: true, configPath: webui }, guard);
  const archives = () => fs.readdirSync(dir).filter(name => name.endsWith(".damaged")).map(name => fs.readFileSync(path.join(dir, name)));
  t.after(() => {
    for (const entry of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, entry));
    fs.rmdirSync(dir);
  });
  fs.writeFileSync(webui, "{}");
  fs.writeFileSync(file, Buffer.from([123, 34, 0xe6, 0x9c]));
  fs.writeFileSync(protocol, JSON.stringify({ network: { websocketServers: [{ name: "mine" }] } }));
  fs.writeFileSync(sibling, "unchanged");
  return { file, protocol, sibling, instance, webui, prepare, archives };
}

test("bound repair preserves partial UTF-8 exactly and is idempotent across launches", t => {
  const f = interruptedAccount(t);
  const damaged = fs.readFileSync(f.file);
  f.prepare();
  assert.deepEqual(f.archives(), [damaged]);
  const network = JSON.parse(fs.readFileSync(f.file, "utf8")).network;
  assert.equal(network.websocketServers[0].name, "mine");
  assert.equal(network.websocketClients[0].url, "ws://127.0.0.1:8777");
  assert.equal(JSON.parse(fs.readFileSync(f.protocol, "utf8")).network.httpServers[0].port, 3001);
  const first = fs.statSync(f.file).ino;
  f.prepare();
  assert.equal(fs.statSync(f.file).ino, first);
  assert.equal(f.archives().length, 1);
  assert.equal(fs.readFileSync(f.sibling, "utf8"), "unchanged");
});

test("two damaged documents regenerate only the bound account's settings", t => {
  const f = interruptedAccount(t);
  fs.writeFileSync(f.protocol, "null");
  f.prepare();
  assert.equal(f.archives().length, 2);
  assert.equal(JSON.parse(fs.readFileSync(f.protocol, "utf8")).network.httpServers[0].port, 3001);
  assert.equal(fs.readFileSync(f.sibling, "utf8"), "unchanged");
});

test("disk full leaves the originals in place and the next attempt repairs without user action", t => {
  const f = interruptedAccount(t);
  const original = fs.readFileSync(f.file);
  const before = fs.readFileSync(f.protocol);
  const open = fs.openSync;
  const stub = t.mock.method(fs, "openSync", (name: string, flags: string, mode?: number) => {
    if (String(name).includes(".damaged.") && flags === "wx") throw Object.assign(new Error("full"), { code: "ENOSPC" });
    return open(name, flags, mode);
  });
  try { assert.throws(() => f.prepare(), { code: "ENOSPC" }); }
  finally { stub.mock.restore(); }
  assert.deepEqual(fs.readFileSync(f.file), original);
  assert.deepEqual(fs.readFileSync(f.protocol), before);
  f.prepare();
  assert.deepEqual(f.archives(), [original]);
  assert.equal(JSON.parse(fs.readFileSync(f.file, "utf8")).network.httpServers[0].port, 3001);
});

test("an account change, a foreign directory or a concurrent writer fences repair", t => {
  const f = interruptedAccount(t);
  const original = fs.readFileSync(f.file);
  let calls = 0;
  assert.throws(() => f.prepare(() => { if (++calls === 2) f.instance.botUserId = "10002"; }), /account changed/);
  f.instance.botUserId = "10001";
  const other = interruptedAccount(t);
  const root = f.instance.workingDir;
  f.instance.workingDir = other.instance.workingDir;
  assert.throws(() => f.prepare(), /outside/);
  f.instance.workingDir = root;
  assert.deepEqual(fs.readFileSync(f.file), original);
  calls = 0;
  assert.throws(() => f.prepare(() => { if (++calls === 3) fs.writeFileSync(f.file, '{"other":true}'); }), /configuration changed/);
  assert.equal(fs.readFileSync(f.file, "utf8"), '{"other":true}');
  assert.equal(fs.readFileSync(f.sibling, "utf8"), "unchanged");
});

test("a failed second write resumes from the committed account and keeps the original archive", t => {
  const f = interruptedAccount(t);
  const damaged = fs.readFileSync(f.file);
  const peer = fs.readFileSync(f.protocol);
  const open = fs.openSync;
  const stub = t.mock.method(fs, "openSync", (name: string, flags: string, mode?: number) => {
    if (String(name).includes(".napcat_protocol_10001.json.") && flags === "wx") {
      throw Object.assign(new Error("full"), { code: "ENOSPC" });
    }
    return open(name, flags, mode);
  });
  try { assert.throws(() => f.prepare(), { code: "ENOSPC" }); }
  finally { stub.mock.restore(); }
  const committed = fs.readFileSync(f.file);
  assert.deepEqual(fs.readFileSync(f.protocol), peer);
  f.prepare();
  assert.deepEqual(fs.readFileSync(f.file), committed);
  assert.deepEqual(f.archives(), [damaged]);
  assert.equal(JSON.parse(fs.readFileSync(f.protocol, "utf8")).network.httpServers[0].port, 3001);
});

async function listen(server: http.Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("test server did not bind a TCP port");
  return address.port;
}

async function close(server: http.Server): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

function createOuterShellFixture(): { root: string; shellDir: string; launcher: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-napcat-"));
  const shellDir = path.join(root, "NapCat.44498.Shell");
  const innerDir = path.join(shellDir, "versions", "9.9.26-44498", "resources", "app", "napcat");
  fs.mkdirSync(innerDir, { recursive: true });
  fs.writeFileSync(path.join(shellDir, "napcat.bat"), "@echo off\r\nNapCatWinBootMain.exe\r\n", "utf8");
  fs.writeFileSync(path.join(shellDir, "NapCatWinBootMain.exe"), "", "utf8");
  const launcher = path.join(innerDir, "launcher-user.bat");
  fs.writeFileSync(launcher, "@echo off\r\n", "utf8");
  return { root, shellDir, launcher };
}

test("NapCat scan does not treat a configured bot id as a live OneBot connection", () => {
  assert.equal(napcatStatusHasUsableConnection({
    napcatInstances: {
      qq: { connected: false, botUserId: "10000" }
    }
  }), false);
  assert.equal(napcatStatusHasUsableConnection({
    napcatInstances: {
      qq: { connected: true, online: true, good: true, botUserId: "10000" }
    }
  }), true);
  assert.equal(napcatStatusHasUsableConnection({
    napcat: { connected: true, online: false, botUserId: "10000" }
  }), false);
});

test("NapCat health and login panel keep account identity and offline state from the bound endpoint", async () => {
  let userId = "20000";
  let online = false;
  const server = http.createServer((request, response) => {
    response.setHeader("content-type", "application/json");
    const data = request.url === "/get_status" ? { online, good: true } : { user_id: userId, nickname: `Account ${userId}` };
    response.end(JSON.stringify({ status: "ok", retcode: 0, data }));
  });
  const port = await listen(server);
  const instance = { id: "bot", botUserId: "10000", gatewayPort: 8789,
    httpUrl: `http://127.0.0.1:${port}`, webuiUrl: `http://127.0.0.1:${port}/webui`, webuiToken: "test-only" };
  const context = { rootDir: process.cwd(), getRuntimes: () => [{ definition: { id: "route", gatewayPort: 8789, napcatInstances: [instance] } }],
    normalizeNapCatInstances: () => [instance], appendLog: () => undefined, checkHttpEndpoint: async () => false };
  const request = { gatewayId: "route", instanceId: "bot", inspectProcesses: false, readWebuiLoginInfo: false };
  try {
    let result = await testNapcatHealth(context, { ...request, httpUrl: "http://invalid.test", botUserId: "20000" });
    assert.equal(result.ok, false);
    assert.equal(result.state, "account-mismatch");
    assert.match(String(result.message), /10000.*20000/);
    let panel = await readNapcatLoginPanel(context, request);
    assert.equal(panel.state, "account-mismatch");
    assert.equal(panel.loggedIn, false);
    assert.equal(panel.managementAvailable, false);
    assert.equal((panel.currentAccount as { userId: string }).userId, "20000");
    userId = "10000";
    result = await testNapcatHealth(context, request);
    assert.equal(result.state, "offline");
    assert.equal(result.ok, false);
    panel = await readNapcatLoginPanel(context, request);
    assert.equal(panel.state, NapcatState.Offline);
    online = true;
    panel = await readNapcatLoginPanel(context, request);
    assert.equal(panel.state, NapcatState.LoggedIn);
    assert.equal(panel.health.state, NapcatState.Ready);
    assert.equal(panel.loggedIn, true);
    assert.equal((panel.health as { ok: boolean }).ok, true);
    assert.equal(panel.qrCodeDataUrl, "");
  } finally { await close(server); }
});

test("NapCat launch plan redirects outer Shell to inner launcher with bot quick login", () => {
  const fixture = createOuterShellFixture();
  try {
    const plan = resolveNapcatLaunchPlan({
      id: "bot",
      name: "QQ bot",
      gatewayPort: 8789,
      httpUrl: "http://127.0.0.1:3001",
      webuiUrl: "http://127.0.0.1:6099/webui",
      launchCommand: "napcat.bat",
      workingDir: fixture.shellDir,
      botUserId: "10000"
    }, fixture.root);

    assert.equal(plan.redirectedFromOuterShell, true);
    assert.equal(plan.commandPath, fixture.launcher);
    assert.deepEqual(plan.args, ["-q", "10000"]);
    assert.match(plan.commandLine, /launcher-user\.bat/);
    assert.match(plan.commandLine, /10000/);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("a complete OneKey package launches its bundled QQ instead of the system QQ launcher", () => {
  const fixture = createOuterShellFixture();
  try {
    fs.writeFileSync(path.join(fixture.shellDir, "QQ.exe"), "fixture");
    const plan = resolveNapcatLaunchPlan({ id: "bot", gatewayPort: 8789, httpUrl: "http://127.0.0.1:3000",
      workingDir: fixture.shellDir, launchCommand: "napcat.bat", botUserId: "10000" }, fixture.root);
    assert.equal(plan.commandPath, path.join(fixture.shellDir, "NapCatWinBootMain.exe"));
    assert.deepEqual(plan.args, ["10000"]);
    assert.equal(plan.redirectedFromOuterShell, false);
  } finally { fs.rmSync(fixture.root, { recursive: true, force: true }); }
});

test("all NapCat mutation entrypoints reject a removed or disabled binding before performing work", async () => {
  for (const definition of [
    { id: "route", gatewayPort: 8789, messageAdapters: ["heartbeat"], napcatInstances: [{ id: "bot", gatewayPort: 8789, httpUrl: "http://invalid.test" }] },
    { id: "route", enabled: false, gatewayPort: 8789, napcatInstances: [{ id: "bot", gatewayPort: 8789, httpUrl: "http://invalid.test" }] },
    { id: "route", gatewayPort: 8789, napcatInstances: [] }
  ]) {
    const ctx = { rootDir: process.cwd(), getRuntimes: () => [{ definition }], normalizeNapCatInstances: () => definition.napcatInstances,
      appendLog: () => undefined, checkHttpEndpoint: async () => { throw new Error("must not probe"); } };
    const request = { gatewayId: "route", instanceId: "bot" };
    await assert.rejects(launchNapcatInstance(ctx, request), /未绑定/);
    await assert.rejects(restartNapcatInstance(ctx, request), /未绑定/);
    await assert.rejects(ensureNapcatInstanceReady(ctx, request), /未绑定/);
    await assert.rejects(runNapcatLoginAction(ctx, { ...request, action: "refresh-qr" }), /未绑定/);
  }
});

test("login rejects a different QQ before contacting NapCat", async () => {
  const definition = { id: "route", gatewayPort: 8789, messageAdapters: ["napcat"],
    napcatInstances: [{ id: "bot", botUserId: "10000", gatewayPort: 8789, httpUrl: "http://invalid.test" }] };
  const ctx = { rootDir: process.cwd(), getRuntimes: () => [{ definition }], normalizeNapCatInstances: () => definition.napcatInstances,
    appendLog: () => undefined, checkHttpEndpoint: async () => { throw new Error("must not probe"); } };
  await assert.rejects(runNapcatLoginAction(ctx, { gatewayId: "route", instanceId: "bot", action: "quick-login", userId: "20000" }),
    (error: any) => error.state === "account-mismatch");
});

test("NapCat launch plan keeps existing quick login argument when redirecting", () => {
  const fixture = createOuterShellFixture();
  try {
    const plan = resolveNapcatLaunchPlan({
      id: "bot",
      gatewayPort: 8789,
      httpUrl: "http://127.0.0.1:3001",
      launchCommand: "napcat.bat -q 10000",
      workingDir: fixture.shellDir,
      botUserId: "10000"
    }, fixture.root);

    assert.equal(plan.commandPath, fixture.launcher);
    assert.deepEqual(plan.args, ["-q", "10000"]);
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("NapCat login panel proxies all three login modes without exposing the WebUI credential", async () => {
  let loggedIn = false;
  const calls: Array<{ pathname: string; body: Record<string, unknown> }> = [];
  const webui = http.createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = raw ? JSON.parse(raw) as Record<string, unknown> : {};
    response.setHeader("content-type", "application/json; charset=utf-8");
    response.setHeader("connection", "close");
    if (request.url === "/api/auth/login") {
      response.end(JSON.stringify({ code: 0, data: { Credential: "private-webui-credential" } }));
      return;
    }
    calls.push({ pathname: String(request.url), body });
    if (request.url === "/api/QQLogin/CheckLoginStatus") {
      response.end(JSON.stringify({ code: 0, data: { isLogin: loggedIn, qrcodeurl: "https://example.test/qq-login" } }));
      return;
    }
    if (request.url === "/api/QQLogin/GetQQLoginInfo") {
      response.end(JSON.stringify({ code: 0, data: loggedIn ? { uin: "10000", nick: "Bot", online: true } : {} }));
      return;
    }
    if (request.url === "/api/QQLogin/GetQuickLoginListNew") {
      response.end(JSON.stringify({ code: 0, data: [{ uin: "10000", nickName: "Bot", isQuickLogin: true }] }));
      return;
    }
    response.end(JSON.stringify({ code: 0, data: null }));
  });
  const webuiPort = await listen(webui);
  const instance = {
    id: "bot",
    gatewayPort: 8789,
    httpUrl: `http://127.0.0.1:${webuiPort}`,
    webuiUrl: `http://127.0.0.1:${webuiPort}/webui`,
    webuiToken: "secret",
    botUserId: "10000"
  };
  const runtime = { definition: { id: "route", gatewayPort: 8789, napcatInstances: [instance] } };
  const context = {
    rootDir: process.cwd(),
    getRuntimes: () => [runtime],
    normalizeNapCatInstances: () => [instance],
    appendLog: () => undefined,
    checkHttpEndpoint: async () => true
  };
  try {
    const panel = await readNapcatLoginPanel(context, { gatewayId: "route", instanceId: "bot" });
    assert.equal(panel.state, "login-required");
    assert.equal(Array.isArray(panel.quickAccounts), true);
    assert.match(String(panel.qrCodeDataUrl), /^data:image\/png;base64,/);
    assert.equal(JSON.stringify(panel).includes("private-webui-credential"), false);
    loggedIn = true;
    const signedInPanel = await readNapcatLoginPanel(context, { gatewayId: "route", instanceId: "bot" });
    assert.equal(signedInPanel.loggedIn, true);
    assert.equal(signedInPanel.state, "logged-in");
    assert.equal(signedInPanel.qrCodeDataUrl, "");

    await runNapcatLoginAction(context, {
      gatewayId: "route",
      instanceId: "bot",
      action: "quick-login",
      userId: "10000"
    });
    await runNapcatLoginAction(context, {
      gatewayId: "route",
      instanceId: "bot",
      action: "password-login",
      userId: "10000",
      password: "test-only-password"
    });
    const passwordCall = calls.find((item) => item.pathname === "/api/QQLogin/PasswordLogin");
    assert.equal(passwordCall?.body.uin, "10000");
    assert.equal(passwordCall?.body.passwordMd5, "e057768c2e575d28b5a1586e9da816dd");
    assert.equal(JSON.stringify(calls).includes("test-only-password"), false);
  } finally {
    await close(webui);
  }
});

test("ensure ready automatically quick-logs the bound QQ and waits for OneBot", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-napcat-quick-login-"));
  let ready = false;
  let quickLoginCount = 0;
  const onebot = http.createServer(async (request, response) => {
    for await (const _chunk of request) { /* drain request body */ }
    response.setHeader("content-type", "application/json; charset=utf-8");
    response.setHeader("connection", "close");
    if (!ready) {
      response.statusCode = 502;
      response.end(JSON.stringify({ status: "failed", retcode: 1400 }));
      return;
    }
    if (request.url === "/get_status") {
      response.end(JSON.stringify({ status: "ok", retcode: 0, data: { online: true, good: true } }));
      return;
    }
    response.end(JSON.stringify({ status: "ok", retcode: 0, data: { user_id: 10000, nickname: "Bot" } }));
  });
  const webui = http.createServer(async (request, response) => {
    for await (const _chunk of request) { /* drain request body */ }
    response.setHeader("content-type", "application/json; charset=utf-8");
    response.setHeader("connection", "close");
    if (request.url === "/api/auth/login") {
      response.end(JSON.stringify({ code: 0, data: { Credential: "credential" } }));
      return;
    }
    if (request.url === "/api/QQLogin/GetQQLoginInfo") {
      response.end(JSON.stringify({ code: 0, data: ready ? { uin: "10000", nick: "Bot", online: true } : {} }));
      return;
    }
    if (request.url === "/api/QQLogin/CheckLoginStatus") {
      response.end(JSON.stringify({ code: 0, data: { isLogin: ready, loginError: "" } }));
      return;
    }
    if (request.url === "/api/QQLogin/GetQuickLoginListNew") {
      response.end(JSON.stringify({ code: 0, data: [{ uin: "10000", nickName: "Bot", isQuickLogin: true }] }));
      return;
    }
    if (request.url === "/api/QQLogin/SetQuickLogin") {
      quickLoginCount += 1;
      ready = true;
      response.end(JSON.stringify({ code: 0, data: null }));
      return;
    }
    response.end("{}");
  });
  const onebotPort = await listen(onebot);
  const webuiPort = await listen(webui);
  const instance = {
    id: "bot",
    name: "QQ bot",
    gatewayPort: 8789,
    httpUrl: `http://127.0.0.1:${onebotPort}`,
    webuiUrl: `http://127.0.0.1:${webuiPort}/webui`,
    webuiToken: "secret",
    launchCommand: "unused.exe",
    botUserId: "10000"
  };
  const runtime = { definition: { id: "route", gatewayPort: 8789, napcatInstances: [instance] } };
  try {
    const result = await ensureNapcatInstanceReady({
      rootDir: root,
      getRuntimes: () => [runtime],
      normalizeNapCatInstances: () => [instance],
      appendLog: () => undefined,
      checkHttpEndpoint: async (url) => url === instance.webuiUrl
    }, { gatewayId: "route", instanceId: "bot" });

    assert.equal(result.ok, true);
    assert.equal(result.state, "ready");
    assert.equal(quickLoginCount, 1);
    assert.equal(result.openUrl, undefined);
    assert.doesNotMatch(JSON.stringify(result), /secret/);
  } finally {
    await Promise.all([close(onebot), close(webui)]);
  }
});

test("ensure ready returns an already healthy OneBot without probing WebUI login", async () => {
  let webuiAuthCount = 0;
  const onebot = http.createServer(async (request, response) => {
    for await (const _chunk of request) { /* drain request body */ }
    response.setHeader("content-type", "application/json; charset=utf-8");
    response.setHeader("connection", "close");
    if (request.url === "/get_status") {
      response.end(JSON.stringify({ status: "ok", retcode: 0, data: { online: true, good: true } }));
      return;
    }
    response.end(JSON.stringify({ status: "ok", retcode: 0, data: { user_id: 10000, nickname: "Bot" } }));
  });
  const webui = http.createServer(async (request, response) => {
    for await (const _chunk of request) { /* drain request body */ }
    response.setHeader("content-type", "application/json; charset=utf-8");
    response.setHeader("connection", "close");
    if (request.url === "/api/auth/login") webuiAuthCount += 1;
    response.end(JSON.stringify({ code: 0, data: { Credential: "credential" } }));
  });
  const onebotPort = await listen(onebot);
  const webuiPort = await listen(webui);
  const instance = {
    id: "bot",
    name: "QQ bot",
    gatewayPort: 8789,
    httpUrl: `http://127.0.0.1:${onebotPort}`,
    webuiUrl: `http://127.0.0.1:${webuiPort}/custom-console?theme=dark`,
    webuiToken: "secret",
    launchCommand: "unused.exe",
    botUserId: "10000"
  };
  const runtime = { definition: { id: "route", gatewayPort: 8789, napcatInstances: [instance] } };
  try {
    const result = await ensureNapcatInstanceReady({
      rootDir: process.cwd(),
      getRuntimes: () => [runtime],
      normalizeNapCatInstances: () => [instance],
      appendLog: () => undefined,
      checkHttpEndpoint: async (url) => url === instance.webuiUrl
    }, { gatewayId: "route", instanceId: "bot" });

    assert.equal(result.ok, true);
    assert.equal(result.state, "ready");
    assert.equal(webuiAuthCount, 0);
    assert.equal(result.openUrl, undefined);
    assert.doesNotMatch(JSON.stringify(result), /secret/);
  } finally {
    await Promise.all([close(onebot), close(webui)]);
  }
});

test("ensure ready preserves an already-online QQ owner instead of quick-logging a duplicate instance", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-napcat-owner-"));
  let quickLoginCount = 0;
  const ownerOneBot = http.createServer(async (request, response) => {
    for await (const _chunk of request) { /* drain request body */ }
    response.setHeader("content-type", "application/json; charset=utf-8");
    response.setHeader("connection", "close");
    if (request.url === "/get_status") {
      response.end(JSON.stringify({ status: "ok", retcode: 0, data: { online: true, good: true } }));
      return;
    }
    response.end(JSON.stringify({
      status: "ok",
      retcode: 0,
      data: { user_id: 10000, nickname: "Online Bot" }
    }));
  });
  const targetOneBot = http.createServer(async (request, response) => {
    for await (const _chunk of request) { /* drain request body */ }
    response.statusCode = 502;
    response.setHeader("content-type", "application/json; charset=utf-8");
    response.setHeader("connection", "close");
    response.end(JSON.stringify({ status: "failed", retcode: 1400 }));
  });
  const targetWebui = http.createServer(async (request, response) => {
    for await (const _chunk of request) { /* drain request body */ }
    response.setHeader("content-type", "application/json; charset=utf-8");
    response.setHeader("connection", "close");
    if (request.url === "/api/auth/login") {
      response.end(JSON.stringify({ code: 0, data: { Credential: "credential" } }));
      return;
    }
    if (request.url === "/api/QQLogin/GetQQLoginInfo") {
      response.end(JSON.stringify({ code: 0, data: {} }));
      return;
    }
    if (request.url === "/api/QQLogin/CheckLoginStatus") {
      response.end(JSON.stringify({ code: 0, data: { isLogin: false, loginError: "" } }));
      return;
    }
    if (request.url === "/api/QQLogin/GetQuickLoginListNew") {
      response.end(JSON.stringify({
        code: 0,
        data: [{ uin: "10000", nickName: "Bot", isQuickLogin: true }]
      }));
      return;
    }
    if (request.url === "/api/QQLogin/SetQuickLogin") {
      quickLoginCount += 1;
      response.end(JSON.stringify({ code: 0, data: null }));
      return;
    }
    response.end("{}");
  });
  const ownerPort = await listen(ownerOneBot);
  const targetOneBotPort = await listen(targetOneBot);
  const targetWebuiPort = await listen(targetWebui);
  const ownerConfigDir = path.join(root, "data", "napcat", "legacy", "NapCat.Shell", "napcat", "config");
  fs.mkdirSync(ownerConfigDir, { recursive: true });
  fs.writeFileSync(path.join(ownerConfigDir, "webui.json"), JSON.stringify({
    host: "::",
    port: 6100,
    token: "owner-secret"
  }), "utf8");
  fs.writeFileSync(path.join(ownerConfigDir, "onebot11_10000.json"), JSON.stringify({
    network: {
      httpServers: [{
        enable: true,
        host: "127.0.0.1",
        port: ownerPort,
        token: ""
      }],
      websocketClients: [{
        enable: true,
        url: "ws://127.0.0.1:8789"
      }]
    }
  }), "utf8");
  const targetConfigDir = path.join(root, "target", "napcat", "config");
  fs.mkdirSync(targetConfigDir, { recursive: true });
  fs.writeFileSync(path.join(targetConfigDir, "webui.json"), JSON.stringify({
    host: "::",
    port: targetWebuiPort,
    token: "target-secret"
  }), "utf8");
  const instance = {
    id: "target",
    name: "Target Bot",
    gatewayPort: 8789,
    httpUrl: `http://127.0.0.1:${targetOneBotPort}`,
    webuiUrl: `http://127.0.0.1:${targetWebuiPort}/webui`,
    webuiToken: "target-secret",
    launchCommand: "unused.exe",
    workingDir: path.join(root, "target"),
    botUserId: "10000"
  };
  const runtime = { definition: { id: "route", gatewayPort: 8789, napcatInstances: [instance] } };
  try {
    const result = await ensureNapcatInstanceReady({
      rootDir: root,
      getRuntimes: () => [runtime],
      normalizeNapCatInstances: () => [instance],
      appendLog: () => undefined,
      checkHttpEndpoint: async (url) => url === instance.webuiUrl
    }, { gatewayId: "route", instanceId: "target" });

    assert.equal(result.ok, false);
    assert.equal(result.state, "account-online-elsewhere");
    assert.equal(result.needsUserAction, true);
    assert.equal(quickLoginCount, 0);
    assert.equal((result.accountOwner as { userId?: string }).userId, "10000");
    assert.equal((result.accountOwner as { httpUrl?: string }).httpUrl, `http://127.0.0.1:${ownerPort}`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    await Promise.all([close(ownerOneBot), close(targetOneBot), close(targetWebui)]);
  }
});

test("direct launch also refuses to start a duplicate account owner", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-napcat-launch-owner-"));
  const ownerOneBot = http.createServer(async (request, response) => {
    for await (const _chunk of request) { /* drain request body */ }
    response.setHeader("content-type", "application/json; charset=utf-8");
    response.setHeader("connection", "close");
    if (request.url === "/get_status") {
      response.end(JSON.stringify({ status: "ok", retcode: 0, data: { online: true, good: true } }));
      return;
    }
    response.end(JSON.stringify({
      status: "ok",
      retcode: 0,
      data: { user_id: 10000, nickname: "Online Bot" }
    }));
  });
  const ownerPort = await listen(ownerOneBot);
  const ownerConfigDir = path.join(root, "data", "napcat", "legacy", "NapCat.Shell", "napcat", "config");
  fs.mkdirSync(ownerConfigDir, { recursive: true });
  fs.writeFileSync(path.join(ownerConfigDir, "webui.json"), JSON.stringify({
    host: "::",
    port: 6100,
    token: "owner-secret"
  }), "utf8");
  fs.writeFileSync(path.join(ownerConfigDir, "onebot11_10000.json"), JSON.stringify({
    network: {
      httpServers: [{ enable: true, host: "127.0.0.1", port: ownerPort, token: "" }],
      websocketClients: [{ enable: true, url: "ws://127.0.0.1:8789" }]
    }
  }), "utf8");
  const instance = {
    id: "target",
    name: "Target Bot",
    gatewayPort: 8789,
    httpUrl: "http://127.0.0.1:39991",
    webuiUrl: "http://127.0.0.1:39992/webui",
    launchCommand: "this-command-must-never-run.exe",
    workingDir: path.join(root, "target"),
    botUserId: "10000"
  };
  const runtime = { definition: { id: "route", gatewayPort: 8789, napcatInstances: [instance] } };
  try {
    const result = await launchNapcatInstance({
      rootDir: root,
      getRuntimes: () => [runtime],
      normalizeNapCatInstances: () => [instance],
      appendLog: () => undefined,
      checkHttpEndpoint: async () => false
    }, { gatewayId: "route", instanceId: "target" });

    assert.equal(result.ok, false);
    assert.equal(result.state, "account-online-elsewhere");
    assert.match(String(result.message), /没有启动重复实例/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    await close(ownerOneBot);
  }
});

test("concurrent direct launches for one QQ execute one process launch and reuse the ready instance", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-napcat-single-launch-"));
  let ready = false;
  let launchCount = 0;
  const onebot = http.createServer(async (request, response) => {
    for await (const _chunk of request) { /* drain request body */ }
    response.setHeader("content-type", "application/json; charset=utf-8");
    response.setHeader("connection", "close");
    if (!ready) {
      response.statusCode = 502;
      response.end(JSON.stringify({ status: "failed", retcode: 1400 }));
      return;
    }
    if (request.url === "/get_status") {
      response.end(JSON.stringify({ status: "ok", retcode: 0, data: { online: true, good: true } }));
      return;
    }
    response.end(JSON.stringify({ status: "ok", retcode: 0, data: { user_id: 10000, nickname: "Bot" } }));
  });
  const onebotPort = await listen(onebot);
  const instance = {
    id: "bot",
    name: "QQ bot",
    gatewayPort: 8789,
    httpUrl: `http://127.0.0.1:${onebotPort}`,
    launchCommand: "unused.exe",
    botUserId: "10000"
  };
  const runtime = { definition: { id: "route", gatewayPort: 8789, napcatInstances: [instance] } };
  const context = {
    rootDir: root,
    getRuntimes: () => [runtime],
    normalizeNapCatInstances: () => [instance],
    appendLog: () => undefined,
    checkHttpEndpoint: async () => false,
    // The fixture's HTTP listener stands in for the future NapCat process, so
    // do not let the Windows port preflight mistake it for a live process tree.
    findNapcatInstanceProcessPids: async () => ready ? ["4242"] : [],
    launchNapcatProcess: () => {
      launchCount += 1;
      ready = true;
    }
  };
  try {
    const [first, second] = await Promise.all([
      launchNapcatInstance(context, { gatewayId: "route", instanceId: "bot" }),
      launchNapcatInstance(context, { gatewayId: "route", instanceId: "bot" })
    ]);

    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    assert.equal(launchCount, 1);
    assert.ok([first.state, second.state].includes("already-running"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    await close(onebot);
  }
});

test("launch suppresses a duplicate process tree when both configured endpoints are unreachable", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-napcat-existing-process-"));
  let launchCount = 0;
  const instance = {
    id: "bot",
    name: "QQ bot",
    gatewayPort: 8789,
    httpUrl: "http://127.0.0.1:39991",
    webuiUrl: "http://127.0.0.1:39992/webui",
    launchCommand: "must-not-run.exe",
    workingDir: path.join(root, "NapCat.Shell"),
    botUserId: "10000"
  };
  const runtime = { definition: { id: "route", gatewayPort: 8789, napcatInstances: [instance] } };
  try {
    const result = await launchNapcatInstance({
      rootDir: root,
      getRuntimes: () => [runtime],
      normalizeNapCatInstances: () => [instance],
      appendLog: () => undefined,
      checkHttpEndpoint: async () => false,
      findNapcatInstanceProcessPids: async () => ["4242"],
      launchNapcatProcess: () => { launchCount += 1; }
    }, { gatewayId: "route", instanceId: "bot" });

    assert.equal(result.ok, false);
    assert.equal(result.state, "process-or-port-already-present");
    assert.equal(launchCount, 0);
    assert.match(String(result.message), /避免重复启动/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("launch records instance PIDs before and after a failed OneBot readiness check", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-napcat-webui-only-"));
  let launchCount = 0;
  let pidQueryCount = 0;
  const recordedPidSnapshots: string[][] = [];
  const lifecycleEvents: string[] = [];
  const instance = {
    id: "bot",
    name: "QQ bot",
    gatewayPort: 8789,
    httpUrl: "http://127.0.0.1:39991",
    webuiUrl: "http://127.0.0.1:39992/webui",
    launchCommand: "unused.exe",
    botUserId: "10000"
  };
  const runtime = { definition: { id: "route", gatewayPort: 8789, napcatInstances: [instance] } };
  try {
    const result = await launchNapcatInstance({
      rootDir: root,
      getRuntimes: () => [runtime],
      normalizeNapCatInstances: () => [instance],
      appendLog: () => undefined,
      checkHttpEndpoint: async (url) => {
        if (launchCount > 0) lifecycleEvents.push("health");
        return url === instance.webuiUrl;
      },
      findNapcatInstanceProcessPids: async () => {
        pidQueryCount += 1;
        if (launchCount === 0) return [];
        lifecycleEvents.push("pid-query");
        return pidQueryCount === 2 ? ["4242"] : ["4242", "4343"];
      },
      launchNapcatProcess: () => {
        launchCount += 1;
        lifecycleEvents.push("launch");
      },
      recordNapcatLaunchPids: (_request, pids) => {
        recordedPidSnapshots.push([...pids]);
        lifecycleEvents.push(`record:${pids.join(",")}`);
      }
    }, { gatewayId: "route", instanceId: "bot" });

    assert.equal(result.ok, false);
    assert.equal(result.state, "onebot-not-ready");
    assert.equal(result.needsUserAction, true);
    assert.equal(launchCount, 1);
    assert.equal(pidQueryCount, 3);
    assert.deepEqual(recordedPidSnapshots, [["4242"], ["4242", "4343"]]);
    assert.deepEqual(lifecycleEvents, [
      "launch",
      "pid-query",
      "record:4242",
      "health",
      "pid-query",
      "record:4242,4343"
    ]);
    assert.match(String(result.message), /OneBot 尚未就绪/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("restart stops its owned process before relaunching even when WebUI is unavailable", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-napcat-webui-refused-"));
  let ready = false;
  let launchCount = 0;
  const onebot = http.createServer(async (request, response) => {
    for await (const _chunk of request) { /* drain request body */ }
    response.setHeader("content-type", "application/json; charset=utf-8");
    response.setHeader("connection", "close");
    if (!ready) {
      response.statusCode = 502;
      response.end(JSON.stringify({ status: "failed", retcode: 1400 }));
      return;
    }
    if (request.url === "/get_status") {
      response.end(JSON.stringify({ status: "ok", retcode: 0, data: { online: true, good: true } }));
      return;
    }
    response.end(JSON.stringify({ status: "ok", retcode: 0, data: { user_id: 10000, nickname: "Bot" } }));
  });
  const onebotPort = await listen(onebot);
  const instance = {
    id: "bot",
    name: "QQ bot",
    gatewayPort: 8789,
    httpUrl: `http://127.0.0.1:${onebotPort}`,
    webuiUrl: "http://127.0.0.1:39992/webui",
    launchCommand: "unused.exe",
    botUserId: "10000"
  };
  const runtime = { definition: { id: "route", gatewayPort: 8789, napcatInstances: [instance] } };
  try {
    const result = await restartNapcatInstance({
      rootDir: root,
      getRuntimes: () => [runtime],
      normalizeNapCatInstances: () => [instance],
      appendLog: () => undefined,
      checkHttpEndpoint: async () => false,
      findNapcatInstanceProcessPids: async () => [],
      stopOwnedInstanceForRestart: async () => undefined,
      launchNapcatProcess: () => {
        launchCount += 1;
        ready = true;
      }
    }, { gatewayId: "route", instanceId: "bot" });

    assert.equal(result.ok, true);
    assert.equal(launchCount, 1);
    assert.match((result.steps as string[]).join("\n"), /核对实例归属并停止/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    await close(onebot);
  }
});

test("ensure ready reports an expired quick-login identity as a distinct quick-login state", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-napcat-expired-"));
  const onebot = http.createServer(async (request, response) => {
    for await (const _chunk of request) { /* drain request body */ }
    response.statusCode = 502;
    response.setHeader("content-type", "application/json; charset=utf-8");
    response.setHeader("connection", "close");
    response.end(JSON.stringify({ status: "failed", retcode: 1400 }));
  });
  const webui = http.createServer(async (request, response) => {
    for await (const _chunk of request) { /* drain request body */ }
    response.setHeader("content-type", "application/json; charset=utf-8");
    response.setHeader("connection", "close");
    if (request.url === "/api/auth/login") {
      response.end(JSON.stringify({ code: 0, data: { Credential: "credential" } }));
      return;
    }
    if (request.url === "/api/QQLogin/GetQQLoginInfo") {
      response.end(JSON.stringify({ code: 0, data: {} }));
      return;
    }
    if (request.url === "/api/QQLogin/CheckLoginStatus") {
      response.end(JSON.stringify({ code: 0, data: { isLogin: false, loginError: "" } }));
      return;
    }
    if (request.url === "/api/QQLogin/GetQuickLoginListNew") {
      response.end(JSON.stringify({
        code: 0,
        data: [{ uin: "10000", nickName: "Bot", isQuickLogin: true }]
      }));
      return;
    }
    if (request.url === "/api/QQLogin/SetQuickLogin") {
      response.end(JSON.stringify({ code: 1, message: "登录态已失效，请重新登录。" }));
      return;
    }
    response.end("{}");
  });
  const onebotPort = await listen(onebot);
  const webuiPort = await listen(webui);
  const configDir = path.join(root, "target", "napcat", "config");
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, "webui.json"), JSON.stringify({
    host: "::",
    port: webuiPort,
    token: "secret"
  }), "utf8");
  const instance = {
    id: "bot",
    name: "QQ bot",
    gatewayPort: 8789,
    httpUrl: `http://127.0.0.1:${onebotPort}`,
    webuiUrl: `http://127.0.0.1:${webuiPort}/webui`,
    webuiToken: "secret",
    launchCommand: "unused.exe",
    workingDir: path.join(root, "target"),
    botUserId: "10000"
  };
  const runtime = { definition: { id: "route", gatewayPort: 8789, napcatInstances: [instance] } };
  try {
    const result = await ensureNapcatInstanceReady({
      rootDir: root,
      getRuntimes: () => [runtime],
      normalizeNapCatInstances: () => [instance],
      appendLog: () => undefined,
      checkHttpEndpoint: async (url) => url === instance.webuiUrl
    }, { gatewayId: "route", instanceId: "bot" });

    assert.equal(result.ok, false);
    assert.equal(result.state, "quick-login-invalid");
    assert.equal(result.needsUserAction, true);
    assert.match(String(result.message), /扫码/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    await Promise.all([close(onebot), close(webui)]);
  }
});

test("ensure ready ignores other QQ quick-login entries and requests a QR login for the bound account", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-napcat-qr-required-"));
  let quickLoginCount = 0;
  const onebot = http.createServer(async (request, response) => {
    for await (const _chunk of request) { /* drain request body */ }
    response.statusCode = 502;
    response.setHeader("content-type", "application/json; charset=utf-8");
    response.setHeader("connection", "close");
    response.end(JSON.stringify({ status: "failed", retcode: 1400 }));
  });
  const webui = http.createServer(async (request, response) => {
    for await (const _chunk of request) { /* drain request body */ }
    response.setHeader("content-type", "application/json; charset=utf-8");
    response.setHeader("connection", "close");
    if (request.url === "/api/auth/login") {
      response.end(JSON.stringify({ code: 0, data: { Credential: "credential" } }));
      return;
    }
    if (request.url === "/api/QQLogin/GetQQLoginInfo") {
      response.end(JSON.stringify({ code: 0, data: {} }));
      return;
    }
    if (request.url === "/api/QQLogin/CheckLoginStatus") {
      response.end(JSON.stringify({
        code: 0,
        data: { isLogin: false, loginError: "二维码已过期，请刷新" }
      }));
      return;
    }
    if (request.url === "/api/QQLogin/GetQuickLoginListNew") {
      response.end(JSON.stringify({
        code: 0,
        data: [{ uin: "20000", nickName: "Other Bot", isQuickLogin: true }]
      }));
      return;
    }
    if (request.url === "/api/QQLogin/SetQuickLogin") {
      quickLoginCount += 1;
      response.end(JSON.stringify({ code: 0, data: null }));
      return;
    }
    response.end("{}");
  });
  const onebotPort = await listen(onebot);
  const webuiPort = await listen(webui);
  const configDir = path.join(root, "target", "napcat", "config");
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, "webui.json"), JSON.stringify({
    host: "::",
    port: webuiPort,
    token: "secret"
  }), "utf8");
  const instance = {
    id: "bot",
    name: "QQ bot",
    gatewayPort: 8789,
    httpUrl: `http://127.0.0.1:${onebotPort}`,
    webuiUrl: `http://127.0.0.1:${webuiPort}/webui`,
    webuiToken: "secret",
    launchCommand: "unused.exe",
    workingDir: path.join(root, "target"),
    botUserId: "10000"
  };
  const runtime = { definition: { id: "route", gatewayPort: 8789, napcatInstances: [instance] } };
  try {
    const result = await ensureNapcatInstanceReady({
      rootDir: root,
      getRuntimes: () => [runtime],
      normalizeNapCatInstances: () => [instance],
      appendLog: () => undefined,
      checkHttpEndpoint: async (url) => url === instance.webuiUrl
    }, { gatewayId: "route", instanceId: "bot" });

    assert.equal(result.ok, false);
    assert.equal(result.state, "qr-login-required");
    assert.equal(result.needsUserAction, true);
    const health = result.health as Record<string, unknown>;
    assert.equal(health.state, "qr-login-required");
    assert.equal(health.needsUserAction, true);
    assert.equal(quickLoginCount, 0);
    assert.match(String(result.message), /扫码/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    await Promise.all([close(onebot), close(webui)]);
  }
});

test("Rabi startup auto login runs enabled NapCat instances by default and skips opted-out instances", async () => {
  const calls: string[] = [];
  const logs: string[] = [];
  let releaseChecks!: () => void;
  const checksReleased = new Promise<void>((resolve) => { releaseChecks = resolve; });
  const enabledInstances = [{
    id: "default-on",
    enabled: true,
    gatewayPort: 8789,
    httpUrl: "http://127.0.0.1:3000"
  }, {
    id: "explicit-on",
    enabled: true,
    autoLoginOnRabiStart: true,
    gatewayPort: 8791,
    httpUrl: "http://127.0.0.1:3001"
  }, {
    id: "explicit-off",
    enabled: true,
    autoLoginOnRabiStart: false,
    gatewayPort: 8792,
    httpUrl: "http://127.0.0.1:3002"
  }, {
    id: "disabled-instance",
    enabled: false,
    gatewayPort: 8793,
    httpUrl: "http://127.0.0.1:3003"
  }];
  const runtimes = [{
    definition: {
      id: "enabled-route",
      enabled: true,
      messageAdapters: ["napcat"],
      gatewayPort: 8789,
      napcatInstances: enabledInstances
    }
  }, {
    definition: {
      id: "disabled-route",
      enabled: false,
      messageAdapters: ["napcat"],
      gatewayPort: 8800,
      napcatInstances: [{
        id: "disabled-route-instance",
        gatewayPort: 8800,
        httpUrl: "http://127.0.0.1:3010"
      }]
    }
  }];

  const pendingResults = autoLoginNapcatInstancesOnRabiStart({
    rootDir: process.cwd(),
    getRuntimes: () => runtimes,
    normalizeNapCatInstances: (definition) => definition.napcatInstances ?? [],
    appendLog: (_runtime, line) => logs.push(line),
    checkHttpEndpoint: async () => false
  }, async (_ctx, request) => {
    calls.push(`${request.gatewayId}/${request.instanceId}`);
    await checksReleased;
    return { ok: true, state: "ready" };
  });

  while (calls.length < 2) await new Promise<void>((resolve) => setImmediate(resolve));

  assert.deepEqual(calls, [
    "enabled-route/default-on",
    "enabled-route/explicit-on"
  ]);
  releaseChecks();
  const results = await pendingResults;
  assert.equal(results.length, 2);
  assert.equal(logs.length, 2);
  assert.match(logs[0] ?? "", /startup auto login.*default-on.*ready/i);
});

test("Rabi startup auto login keeps the same QQ serialized while other accounts run concurrently", async () => {
  const calls: string[] = [];
  let releaseFirstAccount!: () => void;
  const firstAccountReleased = new Promise<void>((resolve) => { releaseFirstAccount = resolve; });
  const instances = [{
    id: "same-qq-first",
    botUserId: "10000",
    gatewayPort: 8789,
    httpUrl: "http://127.0.0.1:3000"
  }, {
    id: "same-qq-second",
    botUserId: "10000",
    gatewayPort: 8791,
    httpUrl: "http://127.0.0.1:3001"
  }, {
    id: "other-qq",
    botUserId: "20000",
    gatewayPort: 8792,
    httpUrl: "http://127.0.0.1:3002"
  }];
  const runtime = {
    definition: {
      id: "route",
      enabled: true,
      messageAdapters: ["napcat"],
      gatewayPort: 8789,
      napcatInstances: instances
    }
  };

  const pending = autoLoginNapcatInstancesOnRabiStart({
    rootDir: process.cwd(),
    getRuntimes: () => [runtime],
    normalizeNapCatInstances: () => instances,
    appendLog: () => undefined,
    checkHttpEndpoint: async () => false
  }, async (_ctx, request) => {
    calls.push(String(request.instanceId));
    if (request.instanceId === "same-qq-first") await firstAccountReleased;
    return { ok: true, state: "ready" };
  });

  while (calls.length < 2) await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, ["same-qq-first", "other-qq"]);
  releaseFirstAccount();
  await pending;
  assert.deepEqual(calls, ["same-qq-first", "other-qq", "same-qq-second"]);
});

test("Rabi startup auto login stops a same-QQ serial queue after abort", async () => {
  const controller = new AbortController();
  const calls: string[] = [];
  let releaseFirst!: () => void;
  let markFirstStarted!: () => void;
  const firstReleased = new Promise<void>((resolve) => { releaseFirst = resolve; });
  const firstStarted = new Promise<void>((resolve) => { markFirstStarted = resolve; });
  const instances = [{
    id: "same-qq-first",
    botUserId: "10000",
    gatewayPort: 8789,
    httpUrl: "http://127.0.0.1:3000"
  }, {
    id: "same-qq-second",
    botUserId: "10000",
    gatewayPort: 8791,
    httpUrl: "http://127.0.0.1:3001"
  }];
  const runtime = {
    definition: {
      id: "route",
      enabled: true,
      messageAdapters: ["napcat"],
      gatewayPort: 8789,
      napcatInstances: instances
    }
  };

  const pending = autoLoginNapcatInstancesOnRabiStart({
    rootDir: process.cwd(),
    getRuntimes: () => [runtime],
    normalizeNapCatInstances: () => instances,
    appendLog: () => undefined,
    checkHttpEndpoint: async () => false
  }, async (_ctx, request) => {
    calls.push(String(request.instanceId));
    if (request.instanceId === "same-qq-first") {
      markFirstStarted();
      await firstReleased;
    }
    return { ok: true, state: "ready" };
  }, controller.signal);

  await firstStarted;
  controller.abort();
  releaseFirst();

  const results = await pending;
  assert.deepEqual(calls, ["same-qq-first"]);
  assert.deepEqual(results.map((result) => result.instanceId), ["same-qq-first"]);
});

test("guardian repairs logged-in QQ transport through ensure-ready and never logs in another QQ", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-guardian-repair-"));
  const configDir = path.join(root, "config");
  fs.mkdirSync(configDir);
  let httpReady = false;
  let wsConnected = false;
  let userId = "10000";
  const calls: string[] = [];
  const server = http.createServer(async (request, response) => {
    for await (const _chunk of request) { /* drain mock request */ }
    const url = String(request.url);
    calls.push(url);
    response.setHeader("content-type", "application/json");
    let body: unknown;
    if (url === "/get_status" || url === "/get_login_info") {
      response.statusCode = httpReady ? 200 : 503;
      body = httpReady ? { status: "ok", retcode: 0, data: url === "/get_status"
        ? { online: true, good: true } : { user_id: userId } } : { status: "failed", retcode: 1400 };
    } else if (url === "/api/auth/login") {
      body = { code: 0, data: { Credential: "mock-private-credential" } };
    } else if (url === "/api/QQLogin/GetQQLoginInfo") {
      body = { code: 0, data: { uin: userId, online: true } };
    } else if (url === "/api/OB11Config/SetConfig") {
      httpReady = true;
      wsConnected = true;
      body = { code: 0, data: null };
    } else {
      response.statusCode = 404;
      body = { code: -1 };
    }
    response.end(JSON.stringify(body));
  });
  const port = await listen(server);
  fs.writeFileSync(path.join(configDir, "webui.json"), JSON.stringify({ port, token: "mock-only" }));
  const instance = { id: "bot", botUserId: "10000", gatewayPort: 8789, workingDir: root,
    httpUrl: `http://127.0.0.1:${port}`, webuiUrl: `http://127.0.0.1:${port}/webui`, webuiToken: "mock-only" };
  let leaseId = "current";
  const ctx = { rootDir: root,
    getRuntimes: () => [{ definition: { id: "route", gatewayPort: 8789, napcatInstances: [instance] },
      status: { pid: 4242, startedAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:01:00.000Z",
        gatewayGenerationId: "gateway",
        gatewayStatusSnapshot: { state: "ready", fresh: true, refreshedAt: "2026-01-01T00:01:00.000Z" },
        napcatInstances: { bot: { connected: wsConnected, gatewayGenerationId: "gateway", listenerLeaseId: leaseId }, other: { connected: true } } } }],
    readBoundWsListener: (gatewayId: string, instanceId: string) => ({
      gatewayId, gatewayGenerationId: "gateway", pid: 4242, listenerId: instanceId, leaseId: "current",
      protocol: "onebot-v11-reverse-websocket", address: { protocol: "http" as const, port: 8789 }, assertCurrent() {}
    }),
    normalizeNapCatInstances: () => [instance], appendLog: () => {}, checkHttpEndpoint: async () => true,
    launchNapcatProcess: () => { throw new Error("must not launch a logged-in process"); },
    stopOwnedInstanceForRestart: async () => { throw new Error("must not kill a process"); } };
  const request = { gatewayId: "route", instanceId: "bot" };
  try {
    const skipped = await testNapcatHealth(ctx, { ...request, inspectProcesses: false, readWebuiLoginInfo: false });
    assert.equal(skipped.state, NapcatState.OnebotNotReady);
    assert.equal(skipped.needsUserAction, false);
    const observation = await observeNapcatGuardianInstance(ctx, request);
    assert.equal(observation.state, NapcatState.OnebotNotReady);
    assert.equal(observation.needsUserAction, false);
    const damaged = path.join(configDir, "onebot11_10000.json");
    fs.writeFileSync(damaged, '{"network":');
    const [result, concurrent] = await Promise.all([
      relaunchNapcatGuardianInstance(ctx, request), relaunchNapcatGuardianInstance(ctx, request)
    ]);
    assert.equal(result.ok, true, JSON.stringify({ result, calls }));
    assert.equal(JSON.parse(fs.readFileSync(damaged, "utf8")).network.httpServers[0].port, port);
    assert.equal(concurrent.ok, true);
    assert.equal(calls.filter(url => url === "/api/OB11Config/SetConfig").length, 1);
    assert.equal(result.state, NapcatState.Ready);
    assert.ok(calls.includes("/api/OB11Config/SetConfig"));
    assert.equal(calls.some(url => /SetQuickLogin|Password|QrCode|Restart/.test(url)), false);
    wsConnected = false;
    const disconnected = await observeNapcatGuardianInstance(ctx, request);
    assert.equal(disconnected.healthy, false);
    assert.equal(disconnected.state, NapcatState.OnebotNotReady);
    wsConnected = true;
    assert.equal((await observeNapcatGuardianInstance(ctx, request)).healthy, true);
    leaseId = "retired";
    assert.equal((await observeNapcatGuardianInstance(ctx, request)).healthy, false);
    leaseId = "current";
    httpReady = false;
    const configFile = path.join(configDir, "webui.json");
    fs.writeFileSync(configFile, JSON.stringify({ port, disableWebUI: true }));
    const unrepaired = await relaunchNapcatGuardianInstance(ctx, request);
    assert.equal(unrepaired.state, NapcatState.OnebotNotReady);
    assert.equal(unrepaired.needsUserAction, false, "failed transport repair is not a QR login stop");
    httpReady = true;
    userId = "20000";
    const count = calls.filter(url => url === "/api/OB11Config/SetConfig").length;
    const mismatch = await relaunchNapcatGuardianInstance(ctx, request);
    assert.equal(mismatch.state, NapcatState.AccountMismatch);
    assert.equal(mismatch.needsUserAction, true);
    assert.equal(calls.filter(url => url === "/api/OB11Config/SetConfig").length, count);
  } finally {
    await close(server);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("transient login query failure is unknown, never evidence for a human login stop", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-guardian-login-unknown-"));
  let mode: "failure" | "empty" | "failed-response" | "quick" | "offline-quick" | "logged-in" | "qr" | "conflict" | "mismatch" = "failure";
  const actions: string[] = [];
  const server = http.createServer(async (request, response) => {
    for await (const _chunk of request) { /* drain mock request */ }
    const url = String(request.url);
    response.setHeader("content-type", "application/json");
    let body: unknown = { code: 0, data: {} };
    if (mode === "offline-quick" && url === "/get_status") {
      body = { status: "ok", retcode: 0, data: { online: false, good: false } };
    } else if (mode === "offline-quick" && url === "/get_login_info") {
      body = { status: "ok", retcode: 0, data: { user_id: 10000 } };
    } else if (url === "/get_status" || url === "/get_login_info") {
      response.statusCode = 503;
      body = { status: "failed", retcode: 1400 };
    } else if (url === "/api/auth/login") {
      body = { code: 0, data: { Credential: "mock-only" } };
    } else if (url === "/api/QQLogin/GetQQLoginInfo") {
      if (mode === "failure") { request.socket.destroy(); return; }
      if (mode === "logged-in" || mode === "mismatch" || mode === "offline-quick") {
        body = { code: 0, data: { uin: mode === "mismatch" ? "20000" : "10000", online: mode !== "offline-quick" } };
      }
    } else if (url === "/api/QQLogin/CheckLoginStatus") {
      body = mode === "failed-response" ? { code: 1, data: { isLogin: false, loginError: "请扫码登录" } }
        : { code: 0, data: { isLogin: false, loginError: mode === "qr" ? "请扫码登录" : mode === "conflict" ? "当前账号(10000)已登录" : "" } };
    } else if (url === "/api/QQLogin/GetQuickLoginListNew") {
      body = mode === "empty" || mode === "failed-response" ? { code: 1 } : { code: 0, data: mode === "quick" || mode === "offline-quick" || mode === "qr" ? [{ uin: "10000", isQuickLogin: true }] : [] };
    } else { actions.push(url); body = { code: 1 }; }
    response.end(JSON.stringify(body));
  });
  const port = await listen(server);
  const instance = { id: "bot", botUserId: "10000", gatewayPort: 8789, workingDir: root,
    httpUrl: `http://127.0.0.1:${port}`, webuiUrl: `http://127.0.0.1:${port}/webui`, webuiToken: "mock-only" };
  const ctx = { rootDir: root, getRuntimes: () => [{ definition: { id: "route", gatewayPort: 8789, napcatInstances: [instance] } }],
    normalizeNapCatInstances: () => [instance], appendLog: () => {}, checkHttpEndpoint: async () => true,
    launchNapcatProcess: () => { throw new Error("must not launch"); },
    stopOwnedInstanceForRestart: async () => { throw new Error("must not stop"); } };
  const request = { gatewayId: "route", instanceId: "bot" };
  try {
    for (const failingMode of ["failure", "empty", "failed-response"] as const) {
      mode = failingMode;
      const health = await testNapcatHealth(ctx, { ...request, inspectProcesses: false });
      assert.equal(health.needsUserAction, false, "missing login evidence must not invent a manual login");
      assert.equal(health.state, NapcatState.OnebotNotReady);
      assert.equal(health.webui?.loginInfo, null);
      assert.match(String(health.message), /未知|读取.*失败/);
      const observation = await observeNapcatGuardianInstance(ctx, request);
      assert.equal(observation.needsUserAction, false);
      assert.notEqual((observation as { boundAccountLoggedIn?: boolean }).boundAccountLoggedIn, true);
      const recovery = await relaunchNapcatGuardianInstance(ctx, request);
      assert.equal(recovery.needsUserAction, false, "recovery must not latch a failed login query either");
      assert.equal(recovery.state, NapcatState.OnebotNotReady);
      assert.deepEqual(actions, [], "unknown login never submits login, QR, config or restart actions");
    }
    mode = "quick";
    assert.equal((await observeNapcatGuardianInstance(ctx, request)).state, NapcatState.QuickLoginAvailable);
    mode = "offline-quick";
    assert.equal((await observeNapcatGuardianInstance(ctx, request)).state, NapcatState.QuickLoginAvailable);
    await relaunchNapcatGuardianInstance(ctx, request);
    assert.deepEqual(actions.splice(0), ["/api/QQLogin/SetQuickLogin"]);
    mode = "logged-in";
    const loggedIn = await observeNapcatGuardianInstance(ctx, request);
    assert.equal(loggedIn.state, NapcatState.OnebotNotReady);
    assert.equal((loggedIn as { boundAccountLoggedIn?: boolean }).boundAccountLoggedIn, true);
    for (const humanMode of ["qr", "conflict", "mismatch"] as const) {
      mode = humanMode;
      const observation = await observeNapcatGuardianInstance(ctx, request);
      assert.equal(observation.needsUserAction, true);
      assert.equal(observation.state, { qr: NapcatState.QrLoginRequired, conflict: NapcatState.LoginConflict, mismatch: NapcatState.AccountMismatch }[humanMode]);
      assert.notEqual((observation as { boundAccountLoggedIn?: boolean }).boundAccountLoggedIn, true);
    }
  } finally { await close(server); fs.rmSync(root, { recursive: true, force: true }); }
});

test("guardian process absence requires a successful scoped probe, not just unreachable HTTP", async () => {
  const instance = { id: "bot", botUserId: "10000", gatewayPort: 8789,
    httpUrl: "http://invalid.test", webuiUrl: "http://invalid.test/webui" };
  const ctx = { rootDir: process.cwd(), getRuntimes: () => [{ definition: { id: "route", gatewayPort: 8789, napcatInstances: [instance] } }],
    normalizeNapCatInstances: () => [instance], appendLog: () => {}, checkHttpEndpoint: async () => false };
  const request = { gatewayId: "route", instanceId: "bot" };
  assert.equal((await observeNapcatGuardianInstance({ ...ctx, findNapcatInstanceProcessPids: async () => [] }, request)).processAbsent, true);
  assert.equal((await observeNapcatGuardianInstance({ ...ctx, findNapcatInstanceProcessPids: async () => ["4242"] }, request)).processAbsent, false);
  assert.equal((await observeNapcatGuardianInstance({ ...ctx, findNapcatInstanceProcessPids: async () => { throw new Error("probe failed"); } }, request)).processAbsent, undefined);
});

test("launch does not accept HTTP 200 empty or explicitly failed OneBot status as ready", async () => {
  let statusBody: unknown = {};
  const server = http.createServer((request, response) => {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(request.url === "/get_status" ? statusBody : { status: "ok", retcode: 0, data: { user_id: "10000" } }));
  });
  const port = await listen(server);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-guardian-empty-status-"));
  const instance = { id: "bot", botUserId: "10000", gatewayPort: 8789, launchCommand: "unused.exe",
    httpUrl: `http://127.0.0.1:${port}`, webuiUrl: `http://127.0.0.1:${port}/webui` };
  let launches = 0;
  const ctx = { rootDir: root, getRuntimes: () => [{ definition: { id: "route", gatewayPort: 8789, napcatInstances: [instance] } }],
    normalizeNapCatInstances: () => [instance], appendLog: () => {}, checkHttpEndpoint: async () => true,
    findNapcatInstanceProcessPids: async () => [], launchNapcatProcess: () => { launches++; } };
  try {
    for (const body of [{}, { status: "failed", retcode: 0, data: { online: true, good: true } }]) {
      statusBody = body;
      const result = await launchNapcatInstance(ctx, { gatewayId: "route", instanceId: "bot" });
      assert.equal(result.ok, false);
      assert.equal(result.state, NapcatState.OnebotNotReady);
    }
    assert.equal(launches, 2);
  } finally { await close(server); fs.rmSync(root, { recursive: true, force: true }); }
});

test("Linux launch plan wraps QQ binary with sandbox flag and quick login while Windows plan is unchanged", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "napcat-linux-plan-"));
  try {
    const instance = { id: "bot", gatewayPort: 8789, httpUrl: "http://127.0.0.1:3000", launchCommand: "/opt/QQ/qq", workingDir: root, botUserId: "10000" };
    const linux = resolveNapcatLaunchPlan(instance, root, "linux");
    assert.ok(linux.args.includes("--no-sandbox"));
    assert.deepEqual(linux.args.slice(-2), ["-q", "10000"]);
    const win = resolveNapcatLaunchPlan(instance, root, "win32");
    assert.deepEqual(win.args, []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
