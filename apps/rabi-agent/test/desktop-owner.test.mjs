import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { __test } from "../rabi-agent.mjs";

const packageRoot = fileURLToPath(new URL("..", import.meta.url));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function waitFor(check, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { if (await check()) return; await delay(50); }
  throw new Error("Desktop fixture timed out.");
}
function launch(executable, args, options = {}) {
  const child = spawn(executable, args, { cwd: packageRoot, windowsHide: true, stdio: ["pipe", "pipe", "pipe"], ...options });
  let output = ""; let errors = "";
  child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
  child.stdout.on("data", value => { output += value; });
  child.stderr.on("data", value => { errors += value; });
  const closed = new Promise((resolve, reject) => { child.once("error", reject); child.once("close", resolve); });
  return { child, closed, output: () => output, errors: () => errors };
}

test("public runtime snapshots exclude credentials and message content; reconnect preserves task ownership", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-public-state-"));
  const runtime = new __test.RabiAgentRuntime({ managerUrl: "http://manager.invalid", nodeCredential: "private-fixture-value",
    nodeId: "fixture", agents: [{ agentId: "fixture", provider: "codex", sessionId: "bound-task", workspace: root }] }, path.join(root, "config.json"));
  try {
    const before = JSON.stringify(runtime.publishDesktop());
    assert.doesNotMatch(before, /private-fixture-value|nodeCredential|workspace/);
    runtime.taskByThread.set("bound-task", "task-one");
    let closed = false; let connected = false;
    runtime.socket = { close: () => { closed = true; } };
    runtime.connect = () => { connected = true; };
    runtime.reconnect();
    assert.equal(closed, true); assert.equal(connected, true);
    assert.equal(runtime.taskByThread.get("bound-task"), "task-one");
    assert.equal(runtime.publishDesktop().busy, true);
  } finally { runtime.stop(); fs.rmSync(root, { recursive: true, force: true }); }
});

test("a child mode without the main-program IPC cannot start an independent connector", async () => {
  const child = launch(process.execPath, [path.join(packageRoot, "rabi-agent.mjs"), "--run"], {
    env: { ...process.env, RABI_AGENT_SUPERVISED: "1", RABI_AGENT_UPDATE_CANDIDATE: "0" }
  });
  assert.equal(await child.closed, 1);
  assert.match(child.errors(), /requires the main program IPC/);
});

test("native tray renders owner snapshots and exits when its owner pipe closes", { skip: process.platform !== "win32" }, async t => {
  const executable = path.join(packageRoot, "dist", "native", "RabiAgent.Tray.exe");
  assert.equal(fs.existsSync(executable), true, "build native assets before Windows acceptance");
  const ui = launch(executable, []);
  t.after(() => { if (alive(ui.child.pid)) ui.child.kill(); });
  await waitFor(() => ui.output().includes('"type":"ready"'));
  ui.child.stdin.write(`${JSON.stringify({ type: "snapshot", summary: "已连接主机", nodeLabel: "测试主机 A", running: true, busy: false, startup: true, details: "无凭据状态记录" })}\n`);
  await waitFor(() => ui.output().includes('"type":"rendered"'));
  const rendered = ui.output().trim().split("\n").map(JSON.parse).find(item => item.type === "rendered");
  assert.equal(rendered.summary, "已连接主机"); assert.equal(rendered.nodeLabel, "测试主机 A"); assert.equal(rendered.startup, true); assert.equal(rendered.visible, true);
  ui.child.stdin.end();
  assert.equal(await ui.closed, 0, ui.errors());
});

async function ownerFixture(t, { instance, appData } = {}) {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-desktop-owner-"));
  const root = instance ? path.join(temporary, "instances", instance) : temporary;
  fs.mkdirSync(root, { recursive: true });
  const config = path.join(root, "config.json"); const entry = path.join(root, "worker.mjs");
  const configBytes = JSON.stringify({ nodeId: "fixture", nodeCredential: "private-fixture-value", agents: [] });
  fs.writeFileSync(config, configBytes);
  fs.writeFileSync(entry, `
process.send({type:'desktopSnapshot', summary:'已连接主机',version:'fixture',agents:'codex: bound-task',task:'',busy:false,managerOrigin:'http://manager.invalid',nodeCredential:'private-fixture-value'});
process.on('message', m=>{if(m.type==='desktopReconnect')process.send({type:'desktopSnapshot',summary:'已重新连接主机',busy:false});});
process.on('message', m=>{if(m.type==='desktopCheckUpdate')process.send({type:'desktopSnapshot',summary:'正在检查程序更新',busy:true,event:'fixture: 已收到检查/更新程序请求'});});
process.on('disconnect',()=>process.exit(0));
setInterval(()=>{},1000);
`);
  if (process.platform === "win32") {
    fs.mkdirSync(path.join(root, "desktop"));
    fs.copyFileSync(path.join(packageRoot, "desktop", "tray.ps1"), path.join(root, "desktop", "tray.ps1"));
    fs.copyFileSync(path.join(packageRoot, "desktop", "rabi-agent.ico"), path.join(root, "desktop", "rabi-agent.ico"));
    const native = path.join(packageRoot, "dist", "native", "RabiAgent.Tray.exe");
    if (fs.existsSync(native)) {
      fs.mkdirSync(path.join(root, "dist", "native"), { recursive: true });
      fs.copyFileSync(native, path.join(root, "dist", "native", "RabiAgent.Tray.exe"));
    }
  }
  __test.writeCurrentRelease(config, entry, "a".repeat(64));
  const pointerBytes = fs.readFileSync(path.join(root, "current-release.json"));
  const launcher = __test.writeLauncher(config);
  const owner = launch(process.execPath, [launcher, "--config", config], {
    env: { ...process.env, APPDATA: appData || path.join(root, "appdata"), USERPROFILE: root }
  });
  const children = new Set();
  const command = async action => {
    const client = launch(process.execPath, [launcher, "--config", config, "--command", action]);
    const code = await client.closed;
    assert.equal(code, 0, client.errors());
    const receipt = JSON.parse(client.output());
    if (receipt.workerPid) children.add(receipt.workerPid);
    if (receipt.trayPid) children.add(receipt.trayPid);
    return receipt;
  };
  t.after(async () => {
    if (alive(owner.child.pid)) owner.child.kill();
    await owner.closed;
    await waitFor(() => [...children].every(pid => !alive(pid)));
    assert.equal(fs.readFileSync(config, "utf8"), configBytes);
    assert.deepEqual(fs.readFileSync(path.join(root, "current-release.json")), pointerBytes);
    await fs.promises.rm(temporary, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  let state;
  await waitFor(async () => { try { state = await command("status"); return state.summary === "已连接主机"; } catch { return false; } });
  return { root, owner, command, state, launcher, config };
}

test("two installed nodes own separate trays and login entries in the same Windows profile", { skip: process.platform !== "win32" }, async t => {
  const first = await ownerFixture(t, { instance: "host-a" });
  const second = await ownerFixture(t, { instance: "host-b", appData: path.join(first.root, "appdata") });
  assert.ok(first.state.trayPid && second.state.trayPid);
  assert.notEqual(first.state.trayPid, second.state.trayPid);
  assert.notEqual(first.state.workerPid, second.state.workerPid);

  await first.command("enable-startup");
  assert.equal((await first.command("status")).startup, true);
  assert.equal((await second.command("status")).startup, false);
  await second.command("enable-startup");
  await first.command("disable-startup");
  assert.equal((await first.command("status")).startup, false);
  assert.equal((await second.command("status")).startup, true);

  await first.command("pause");
  const after = await second.command("status");
  assert.equal(after.workerPid, second.state.workerPid);
  assert.equal(after.trayPid, second.state.trayPid);
  assert.equal(after.running, true);
});

test("one owner retains its tray across pause, start, restart and reconnect; stop waits for all children", async t => {
  const f = await ownerFixture(t);
  const first = f.state;
  assert.doesNotMatch(JSON.stringify(first), /private-fixture-value|nodeCredential/);
  const paused = await f.command("pause");
  assert.equal(paused.pid, first.pid); assert.equal(paused.trayPid, first.trayPid); assert.equal(paused.running, false);
  assert.equal(alive(first.workerPid), false);
  const started = await f.command("start");
  assert.equal(started.pid, first.pid); assert.notEqual(started.workerPid, first.workerPid);
  const restarted = await f.command("restart");
  assert.equal(restarted.pid, first.pid); assert.equal(restarted.trayPid, first.trayPid);
  assert.notEqual(restarted.workerPid, started.workerPid); assert.equal(alive(started.workerPid), false);
  await f.command("reconnect");
  await waitFor(async () => (await f.command("status")).summary === "已重新连接主机");
  const duplicate = launch(process.execPath, [f.launcher, "--config", f.config]);
  assert.equal(await duplicate.closed, 1); assert.match(duplicate.errors(), /ownership is busy/);
  const stop = launch(process.execPath, [f.launcher, "--config", f.config, "--stop"]);
  assert.equal(await stop.closed, 0, stop.errors()); assert.equal(await f.owner.closed, 0);
  assert.equal(alive(restarted.workerPid), false);
  if (first.trayPid) assert.equal(alive(first.trayPid), false);
});

test("abrupt main-program death releases both worker and native presentation", async t => {
  const f = await ownerFixture(t);
  f.owner.child.kill("SIGKILL"); await f.owner.closed;
  await waitFor(() => !alive(f.state.workerPid) && (!f.state.trayPid || !alive(f.state.trayPid)));
});

test("startup settings use the main owner and preserve foreign startup files", { skip: process.platform !== "win32" }, async t => {
  const f = await ownerFixture(t);
  const startup = path.join(f.root, "appdata", "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "RabiAgent.vbs");
  assert.equal((await f.command("enable-startup")).startup, true);
  const bytes = fs.readFileSync(startup);
  assert.equal((await f.command("disable-startup")).startup, false);
  assert.deepEqual(fs.readFileSync(path.join(f.root, "startup-before-change.vbs")), bytes);
  fs.writeFileSync(startup, "foreign startup");
  await assert.rejects(() => f.command("disable-startup"));
  assert.equal(fs.readFileSync(startup, "utf8"), "foreign startup");
});

test("native menu actions submit commands and checked state only changes after owner readback", { skip: process.platform !== "win32" }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-tray-menu-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = fs.readFileSync(path.join(packageRoot, "desktop", "tray.ps1"), "utf8");
  fs.copyFileSync(path.join(packageRoot, "desktop", "rabi-agent.ico"), path.join(root, "rabi-agent.ico"));
  const harness = source.replace("[RabiAgentPresentation]::Run()", `
$ui = New-Object RabiAgentPresentation
$flags = [System.Reflection.BindingFlags]'Instance,NonPublic'
$tray = $ui.GetType().GetField('tray',$flags).GetValue($ui)
$window = $ui.GetType().GetField('window',$flags).GetValue($ui)
$expected = New-Object System.Drawing.Icon([RabiAgentPresentation]::IconPath)
$expectedSmall = New-Object System.Drawing.Icon($expected, [System.Windows.Forms.SystemInformation]::SmallIconSize)
function IconDigest($icon) {
  $stream = New-Object IO.MemoryStream
  try { $icon.Save($stream); return [Convert]::ToBase64String($stream.ToArray()) } finally { $stream.Dispose() }
}
$trayMatches = (IconDigest $tray.Icon) -eq (IconDigest $expectedSmall)
$windowMatches = (IconDigest $window.Icon) -eq (IconDigest $expected)
[Console]::WriteLine('{"type":"branded-icons","tray":'+$trayMatches.ToString().ToLower()+',"window":'+$windowMatches.ToString().ToLower()+'}')
$expectedSmall.Dispose(); $expected.Dispose()
$data = New-Object 'System.Collections.Generic.Dictionary[string,object]'
$data.Add('summary','已连接主机'); $data.Add('running',$true); $data.Add('busy',$false); $data.Add('startup',$true)
$parameters = New-Object object[] 1
$parameters.SetValue($data,0)
$ui.GetType().GetMethod('Render',$flags).Invoke($ui,$parameters) | Out-Null
foreach($name in @('start','pause','reconnect','checkUpdate','startup','exit')){ $ui.GetType().GetField($name,$flags).GetValue($ui).PerformClick() }
$checked = $ui.GetType().GetField('startup',$flags).GetValue($ui).Checked
[Console]::WriteLine('{"type":"checked-after-click","value":'+$checked.ToString().ToLower()+'}')
$ui.GetType().GetMethod('ExitThreadCore',$flags).Invoke($ui,@()) | Out-Null
`);
  const script = path.join(root, "menu.ps1");
  fs.writeFileSync(script, harness.startsWith("\ufeff") ? harness : `\ufeff${harness}`);
  const ui = launch("powershell.exe", ["-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass", "-File", script]);
  assert.equal(await ui.closed, 0, ui.errors());
  const events = ui.output().trim().split("\n").map(JSON.parse);
  assert.deepEqual(events.find(event => event.type === "branded-icons"), { type: "branded-icons", tray: true, window: true });
  assert.equal(events.find(event => event.type === "rendered").checkUpdate, true);
  assert.deepEqual(events.filter(event => event.type === "command").map(event => event.action), ["pause", "reconnect", "check-update", "startup", "exit"]);
  assert.equal(events.find(event => event.action === "startup").enabled, false);
  assert.equal(events.find(event => event.type === "checked-after-click").value, true);
});

test("check-update reaches the worker and publishes a deterministic desktop state", async t => {
  const f = await ownerFixture(t);
  await f.command("check-update");
  await waitFor(async () => (await f.command("status")).summary === "正在检查程序更新");
});

test("manual check/update refuses without a Manager connection and reports why", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-check-update-"));
  const runtime = new __test.RabiAgentRuntime({ managerUrl: "http://manager.invalid", nodeCredential: "private-fixture-value", nodeId: "fixture", agents: [] }, path.join(root, "config.json"));
  try {
    let starts = 0;
    runtime.update = async () => { starts++; return { status: "updated", version: "fixture" }; };
    await runtime.checkAndUpdate();
    assert.equal(starts, 0);
    assert.match(runtime.desktopSummary, /无法检查更新/);
  } finally { runtime.stop(); fs.rmSync(root, { recursive: true, force: true }); }
});

test("manual check/update reports an explicit up-to-date result", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-check-update-"));
  const runtime = new __test.RabiAgentRuntime({ managerUrl: "http://manager.invalid", nodeCredential: "private-fixture-value", nodeId: "fixture", agents: [] }, path.join(root, "config.json"));
  try {
    runtime.connected = true;
    runtime.update = async () => ({ status: "up-to-date", version: "0.4.2" });
    await runtime.checkAndUpdate();
    assert.match(runtime.desktopSummary, /已是最新版本 0\.4\.2/);
  } finally { runtime.stop(); fs.rmSync(root, { recursive: true, force: true }); }
});

test("Windows Start menu opens the current node without duplicating the owner or enabling startup", { skip: process.platform !== "win32" }, async t => {
  const f = await ownerFixture(t, { instance: "host-b" });
  const programs = path.join(f.root, "Start Menu", "Programs");
  const install = () => __test.installWindowsApplication(f.config, path.join(f.root, "worker.mjs"), programs);
  const link = await install();
  assert.equal(path.basename(link), "Rabi 节点端 - host-b.lnk");
  const before = fs.readFileSync(link);
  assert.equal(await install(), link);
  assert.deepEqual(fs.readFileSync(link), before);
  const vbs = fs.readFileSync(path.join(f.root, "RabiAgent.vbs"), "utf16le");
  assert.match(vbs, /--open/);
  assert.doesNotMatch(vbs, /private-fixture-value|nodeCredential/);
  const open = launch("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", [
    "$ErrorActionPreference='Stop'",
    "$link=(New-Object -ComObject WScript.Shell).CreateShortcut($env:TEST_LINK)",
    "if ($link.TargetPath -notlike '*wscript.exe') { throw 'Unexpected target' }",
    "$p=Start-Process -FilePath $link.TargetPath -ArgumentList $link.Arguments -WindowStyle Hidden -Wait -PassThru",
    "if ($p.ExitCode -ne 0) { throw $p.ExitCode }",
    "for ($i=0;$i -lt 50;$i++) { if ((Get-Process -Id $env:TEST_TRAY).MainWindowHandle -ne 0) {exit 0}; Start-Sleep -Milliseconds 100 }",
    "throw 'The existing tray did not show the node window.'"
  ].join("\n")], { env: { ...process.env, TEST_LINK: link, TEST_TRAY: String(f.state.trayPid) } });
  assert.equal(await open.closed, 0, open.errors());
  const state = await f.command("status");
  assert.equal(state.pid, f.state.pid);
  assert.equal(state.workerPid, f.state.workerPid);
  assert.equal(state.trayPid, f.state.trayPid);
  assert.equal(state.startup, false);
  assert.ok(state.details.includes("托盘 PID：" + state.trayPid));
});
