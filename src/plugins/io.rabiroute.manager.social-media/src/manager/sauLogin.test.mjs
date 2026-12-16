import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter } from "node:events";
import { createLoginBridge, LOGIN_SETUPS, parseBridgeOutput, qrcodeImage } from "./sauLogin.mjs";

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdout.setEncoding = () => undefined;
  child.stderr.setEncoding = () => undefined;
  child.kill = () => child.emit("close", 0);
  return child;
}

function bridgeWith(child) {
  return createLoginBridge({
    python: "python", cookiesDir: "C:/cookies", startProcess: () => child,
    sessionLifetimeMs: 5000
  });
}

test("every browser-bound platform maps to a real setup entry", () => {
  // Bilibili is deliberately absent: it needs biliup's interactive terminal.
  assert.equal(LOGIN_SETUPS.bilibili, undefined);
  for (const [platform, spec] of Object.entries(LOGIN_SETUPS)) {
    assert.match(spec.module, /^uploader\./, `${platform} uses an uploader module`);
    assert.match(spec.fn, /_setup$/, `${platform} calls a setup function`);
  }
  assert.ok(LOGIN_SETUPS.xiaohongshu);
  assert.ok(LOGIN_SETUPS.douyin);
});

test("the bridge reads the QR event and the final result out of NDJSON", () => {
  const stdout = [
    '{"event":"qrcode","payload":{"image_data_url":"data:image/png;base64,AAA","image_path":"c:/q.png"}}',
    "some unrelated log line",
    '{"event":"result","result":{"success":true,"status":"ok","message":"done","account_file":"c:/a.json"}}'
  ].join("\n");
  const parsed = parseBridgeOutput(stdout);
  assert.equal(parsed.qrcode.image_data_url, "data:image/png;base64,AAA");
  assert.equal(parsed.result.success, true);
  assert.equal(parsed.events, 2, "a non-JSON log line is ignored, not counted");
});

test("the started session reports the QR when the setup emits one", () => {
  const child = fakeChild();
  const bridge = bridgeWith(child);
  const started = bridge.start({ platform: "xiaohongshu", account: "main" });
  assert.equal(started.started, true);
  assert.equal(started.state, "starting");
  child.stdout.emit("data", '{"event":"qrcode","payload":{"image_data_url":"data:image/png;base64,QR"}}\n');
  const status = bridge.status("xiaohongshu:main");
  // A rendered QR moves the session to waiting: `starting` would look like a stuck spinner.
  assert.equal(status.state, "waiting");
  assert.equal(status.qrcode.image_data_url, "data:image/png;base64,QR");
  // The session stays open: the user has not scanned yet.
  assert.equal(bridge.status("xiaohongshu:main").state, "waiting");
  bridge.shutdown();
});

test("a confirmed login moves the session to ready with its account file", () => {
  const child = fakeChild();
  const bridge = bridgeWith(child);
  bridge.start({ platform: "douyin", account: "main" });
  child.stdout.emit("data", '{"event":"qrcode","payload":{"qrcode":"data:image/png;base64,Q"}}\n');
  child.stdout.emit("data", '{"event":"result","result":{"success":true,"status":"ok","message":"登录成功",' +
    '"account_file":"C:/cookies/douyin_main.json"}}\n');
  const status = bridge.status("douyin:main");
  assert.equal(status.state, "ready");
  assert.equal(status.accountFile, "C:/cookies/douyin_main.json");
  assert.match(status.message, /登录成功/);
  bridge.shutdown();
});

test("a failed or timed-out login is reported as failed with its reason, never as ready", () => {
  const child = fakeChild();
  const bridge = bridgeWith(child);
  bridge.start({ platform: "xiaohongshu", account: "main" });
  child.stdout.emit("data", '{"event":"result","result":{"success":false,"status":"timeout",' +
    '"message":"等待小红书扫码登录超时"}}\n');
  const status = bridge.status("xiaohongshu:main");
  assert.equal(status.state, "failed");
  assert.match(status.message, /超时/);
  bridge.shutdown();
});

test("a process that dies without an event is failed, not left waiting", () => {
  const child = fakeChild();
  const bridge = bridgeWith(child);
  bridge.start({ platform: "xiaohongshu", account: "main" });
  child.stderr.emit("data", "ModuleNotFoundError: patchright\n");
  child.emit("close", 1);
  const status = bridge.status("xiaohongshu:main");
  assert.equal(status.state, "failed");
  assert.match(status.message, /patchright/);
  bridge.shutdown();
});

test("a second start for the same platform and account joins the first session", () => {
  let spawned = 0;
  const child = fakeChild();
  const bridge = createLoginBridge({ python: "python", cookiesDir: "C:/cookies", sessionLifetimeMs: 5000,
    startProcess: () => { spawned++; return child; } });
  bridge.start({ platform: "xiaohongshu", account: "main" });
  bridge.start({ platform: "xiaohongshu", account: "main" });
  assert.equal(spawned, 1, "must not run two login browsers for the same account");
  bridge.shutdown();
});

test("cancel stops the process and forgets the session", () => {
  let killed = 0;
  const child = fakeChild();
  child.kill = () => { killed++; child.emit("close", 0); };
  const bridge = createLoginBridge({ python: "python", cookiesDir: "C:/cookies", sessionLifetimeMs: 5000,
    startProcess: () => child });
  bridge.start({ platform: "xiaohongshu", account: "main" });
  assert.equal(bridge.cancel("xiaohongshu:main"), true);
  assert.equal(killed, 1);
  assert.equal(bridge.status("xiaohongshu:main"), undefined);
});

test("a platform without a driver or without an account is refused before any process", () => {
  let spawned = 0;
  const bridge = createLoginBridge({ python: "python", cookiesDir: "C:/cookies",
    startProcess: () => { spawned++; return fakeChild(); } });
  assert.match(bridge.start({ platform: "bilibili", account: "a" }).error, /biliup|没有可驱动/);
  assert.match(bridge.start({ platform: "xiaohongshu" }).error, /account/);
  assert.equal(spawned, 0, "must not start a setup without a platform and account");
});

test("the job carries the account file path and headless flag", () => {
  let job;
  const bridge = createLoginBridge({ python: "python", cookiesDir: "C:/cookies", sessionLifetimeMs: 5000,
    startProcess: (_file, _args, input) => { job = JSON.parse(input); return fakeChild(); } });
  bridge.start({ platform: "xiaohongshu", account: "a" });
  assert.equal(job.accountFile, "C:/cookies/xiaohongshu_a.json");
  assert.equal(job.headless, false);
  assert.equal(job.setup.fn, "xiaohongshu_setup");
  // Headless is refused by the platform's anti-automation check; the caller still sees the flag.
  assert.equal(JSON.parse(JSON.stringify(job)).headless, false);
  bridge.shutdown();
});

test("the QR payload normalises the image field every platform names differently", () => {
  assert.equal(qrcodeImage({ image_data_url: "data:image/png;base64,X" }).dataUrl, "data:image/png;base64,X");
  assert.equal(qrcodeImage({ qr_code: "data:image/png;base64,Y" }).dataUrl, "data:image/png;base64,Y");
  assert.equal(qrcodeImage({ image_path: "c:/q.png" }).imagePath, "c:/q.png");
  // A non-data URL is not pretended to be renderable inline.
  assert.equal(qrcodeImage({ qrcode_data_url: "https://example.test/q.png" }).dataUrl, "");
});

test("a window-login platform is a session too, not one long HTTP call", () => {
  // Zhihu/WeChat/Dayu/Xueqiu open a visible window and return only when the user
  // finishes. Driving them synchronously would hit the 30-second HTTP budget.
  const child = fakeChild();
  const bridge = bridgeWith(child);
  assert.equal(bridge.start({ platform: "youtube", account: "main" }).started, false);
  for (const platform of ["zhihu", "wechat", "dayu", "xueqiu"]) {
    const started = bridge.start({ platform, account: "main" });
    assert.equal(started.started, true, `${platform} must start a session`);
    const status = bridge.status(`${platform}:main`);
    // No QR callback on these: the session must not look like a stuck spinner either.
    assert.equal(status.state, "waiting", `${platform} must report the open window`);
    assert.match(status.message, /浏览器窗口/);
  }
  bridge.shutdown();
});

test("a window-login job carries its kind so the bridge calls the right signature", () => {
  const jobs = [];
  const bridge = createLoginBridge({ python: "python", cookiesDir: "C:/cookies", sessionLifetimeMs: 5000,
    startProcess: (_f, _a, input) => { jobs.push(JSON.parse(input)); return fakeChild(); } });
  bridge.start({ platform: "zhihu", account: "main" });
  bridge.start({ platform: "douyin", account: "main" });
  assert.equal(jobs[0].kind, "window");
  assert.equal(jobs[0].setup.fn, "login_zhihu_account");
  assert.equal(jobs[1].kind, "qr");
  assert.equal(jobs[1].setup.fn, "douyin_setup");
  bridge.shutdown();
});
