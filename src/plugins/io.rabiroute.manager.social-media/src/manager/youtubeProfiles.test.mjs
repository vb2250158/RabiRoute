import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setImmediate as tick, setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { createSocialMediaOperations } from "./socialMediaOperations.mjs";
import { findChrome, isYoutubeWindowOpen, openYoutubeWindow, youtubeDirectory, studioHome } from "./youtubeWindow.mjs";
import { parseStudioResult, runStudio } from "./youtubeStudio.mjs";
import { createYoutubeProfiles } from "./youtubeProfiles.mjs";

const first = "UC" + "a".repeat(22);
const second = "UC" + "b".repeat(22);
const video = "a0123456789";
const alias = "creator_1";
const sample = { platform: "youtube", account: alias, kind: "video", title: "Film", file: "film.mp4" };
function fixture(t, opts = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-youtube-"));
  const windows = [];
  const calls = [];
  let outcome = { ok: true, channelId: first };
  const profiles = createYoutubeProfiles({
    dataRoot: root, findChrome: () => "chrome", resolvePython: () => "python",
    openWindow(executable, folder) {
      assert.equal(executable, "chrome");
      fs.mkdirSync(folder, { recursive: true });
      const child = new EventEmitter();
      child.kill = () => assert.fail("the user controls their Chrome window");
      windows.push(child);
      return child;
    },
    async runStudio(python, job, signal) {
      assert.equal(python, "python");
      calls.push({ job, signal });
      return outcome;
    },
    ...opts
  });
  t.after(() => {
    profiles.shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { profiles, root, calls, windows, answer(next) { outcome = next; },
    pin: path.join(youtubeDirectory(root, alias), "channel.json"),
    async close(code = 0) { windows.at(-1).emit("close", code); await tick(); } };
}

test("manual sign-in uses a system Chrome, its own data directory and the Studio homepage", t => {
  const { root } = fixture(t);
  const installed = findChrome({ ProgramFiles: root }, "win32", () => true);
  assert.equal(installed, path.join(root, "Google", "Chrome", "Application", "chrome.exe"));
  assert.equal(findChrome({}, "win32", () => true), undefined);
  const dir = youtubeDirectory(root, "制片-正片");
  assert.notEqual(dir, youtubeDirectory(root, "制片-预告"));
  for (const bad of ["", "../Default", "name:other", "a/b", "a\\b", ".env", "--profile", "a".repeat(65)]) {
    assert.throws(() => youtubeDirectory(root, bad), /别名/);
  }
  assert.throws(() => youtubeDirectory("relative", alias), /数据目录/);
  openYoutubeWindow(installed, dir, (cmd, args, options) => {
    assert.equal(cmd, installed);
    assert.ok(args.includes("--user-data-dir=" + path.join(dir, "browser")));
    assert.equal(args.at(-1), studioHome);
    assert.doesNotMatch(args.join(" "), /remote-debug|automation|headless|load-extension|password|cookie/i);
    assert.equal(options.shell, false);
    assert.equal(options.windowsHide, false);
  });
});

test("the sign-in window is not proof of login, and repeated starts share it", async t => {
  const f = fixture(t);
  const s = f.profiles.start(alias);
  assert.equal(s.state, "waiting");
  assert.equal(s.qrcode, null);
  assert.equal(s.accountFile, "");
  assert.match(s.message, /专属 Chrome/);
  assert.equal(f.profiles.start(alias).sessionId, s.sessionId);
  assert.equal(f.windows.length, 1);
  assert.equal((await f.profiles.check(alias)).reason, "busy");
  assert.equal((await f.profiles.publish(alias, sample)).reason, "busy");
  assert.equal(f.calls.length, 0);
  f.answer({ ok: false, reason: "signin" });
  await f.close();
  assert.equal(f.profiles.status(alias).state, "failed");
  assert.match(f.profiles.status(alias).message, /未登录/);
  assert.equal(fs.existsSync(f.pin), false);
  assert.equal((await f.profiles.publish(alias, sample)).reason, "channel");
  assert.equal(f.calls.length, 1);
});

test("only the verified channel ID and alias are persisted and all operations use the same dedicated profile", async t => {
  const f = fixture(t);
  f.answer({ ok: true, channelId: first, extra: "never-persist" });
  f.profiles.start(alias);
  await f.close();
  assert.equal(f.profiles.status(alias).state, "ready");
  assert.deepEqual(JSON.parse(fs.readFileSync(f.pin, "utf8")), { channelId: first, account: alias });
  assert.equal((await f.profiles.check(alias)).channelId, first);
  f.answer({ ok: true, channelId: first, videoId: video });
  assert.equal((await f.profiles.publish(alias, sample)).videoId, video);
  assert.deepEqual(f.calls.map(({ job }) => job.expected), ["", first, first]);
  assert.equal(new Set(f.calls.map(({ job }) => job.profile)).size, 1);
  assert.deepEqual(f.calls[2].job.post, sample);
  assert.equal(f.profiles.managed("other"), false);
  assert.equal(f.profiles.status("other"), undefined);
  assert.doesNotMatch(JSON.stringify(f.profiles.status(alias)), /never-persist|browser|channel\.json/);
});

test("the catalog recovers only aliases bound to the correct YouTube profile and keeps old profiles read-only", async t => {
  const f = fixture(t);
  f.profiles.start(alias);
  await f.close();
  const savePin = (name, data) => {
    const dir = youtubeDirectory(f.root, name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "channel.json"), data);
  };
  savePin("older", JSON.stringify({ channelId: first }));
  savePin("mismatch", JSON.stringify({ account: "foreign", channelId: first }));
  savePin("invalid", JSON.stringify({ account: "../outside", channelId: first }));
  savePin("broken", "{");
  savePin("wrong", JSON.stringify({ account: "wrong", channelId: "invalid" }));
  const cookiesDir = path.join(f.root, "cookies");
  fs.mkdirSync(cookiesDir);
  fs.writeFileSync(path.join(cookiesDir, "youtube_" + alias + ".json"), "{}");
  const ops = createSocialMediaOperations({ dataRoot: f.root, cookiesDir, locate: () => ({ path: "" }) });
  t.after(() => ops.shutdown());
  const read = ops.find(op => op.contract.operationId === "manager.social-media.capabilities.read");
  const getAccounts = async () => (await read.handler({})).body.platforms.find(p => p.id === "youtube").publishing.accounts;
  assert.deepEqual(await getAccounts(), [alias]);
  fs.unlinkSync(path.join(cookiesDir, "youtube_" + alias + ".json"));
  assert.deepEqual(await getAccounts(), [alias]);
  assert.equal((await f.profiles.check("older")).ok, true);
  assert.deepEqual(await getAccounts(), [alias]);
  f.profiles.start("older");
  await f.close();
  assert.deepEqual(await getAccounts(), [alias, "older"]);
});

test("the wrong channel cannot post or silently replace the binding, even after a restart", async t => {
  const f = fixture(t);
  f.profiles.start(alias);
  await f.close();
  f.profiles.shutdown();
  f.answer({ ok: true, channelId: second, videoId: video });
  assert.equal((await f.profiles.check(alias)).reason, "changed");
  assert.equal((await f.profiles.publish(alias, sample)).reason, "changed");
  assert.equal(JSON.parse(fs.readFileSync(f.pin)).channelId, first);
  f.profiles.start(alias);
  await f.close();
  assert.equal(JSON.parse(fs.readFileSync(f.pin)).channelId, second);
  f.answer({ ok: true, channelId: second });
  assert.equal((await f.profiles.publish(alias, sample)).reason, "uncertain");
  fs.writeFileSync(f.pin, '{"channelId":"wrong"}');
  assert.equal((await f.profiles.publish(alias, sample)).reason, "channel");
});

test("failed launch, cancellation and disposal cannot bind an account or kill Chrome", async t => {
  const f = fixture(t);
  f.profiles.start(alias);
  f.windows[0].emit("error", new Error("hidden details"));
  await f.close();
  assert.equal(f.profiles.status(alias).state, "failed");
  assert.doesNotMatch(f.profiles.status(alias).message, /hidden details/);
  f.profiles.start(alias);
  await f.close(1);
  assert.equal(f.profiles.status(alias).state, "failed");
  f.profiles.start(alias);
  assert.equal(f.profiles.cancel(alias), true);
  await f.close();
  f.profiles.start(alias);
  f.profiles.shutdown();
  await f.close();
  assert.equal(f.calls.length, 0);
  assert.equal(f.profiles.status(alias), undefined);
  assert.equal(fs.existsSync(f.pin), false);
});

test("cancel while probing discards even a valid late result and unlocks that alias", async t => {
  let done, signal;
  const f = fixture(t, { runStudio: (_python, _job, s) => {
    signal = s;
    return new Promise(resolve => { done = resolve; });
  } });
  f.profiles.start(alias);
  await f.close();
  assert.match(f.profiles.status(alias).message, /核对/);
  assert.equal(f.profiles.cancel(alias), true);
  assert.equal(signal.aborted, true);
  assert.throws(() => f.profiles.start(alias), /使用/);
  done({ ok: true, channelId: first });
  await tick();
  assert.equal(fs.existsSync(f.pin), false);
  assert.equal(f.profiles.start(alias).state, "waiting");
});

test("reattaching to an existing Chrome waits for that alias to be released, including after cancellation", async t => {
  let held = true;
  const f = fixture(t, { isWindowOpen: dir => held && dir === path.dirname(f.pin), releaseIntervalMs: 10 });
  fs.mkdirSync(path.join(path.dirname(f.pin), "browser"), { recursive: true });
  const firstWait = f.profiles.start(alias);
  assert.equal(firstWait.reusedWindow, true);
  assert.equal(firstWait.state, "waiting");
  assert.equal(f.windows.length, 0);
  assert.equal(f.profiles.cancel(alias), true);
  await delay(25);
  assert.equal(f.profiles.status(alias), undefined);
  assert.equal(f.calls.length, 0);
  f.profiles.start("other");
  assert.equal(f.windows.length, 1);
  f.profiles.cancel("other");
  assert.equal(f.profiles.start(alias).reusedWindow, true);
  assert.equal(f.windows.length, 1);
  await delay(25);
  assert.equal(f.calls.length, 0);
  held = false;
  await waitForReady(f);
  assert.equal(f.profiles.status(alias).channelId, first);
  assert.equal(f.calls.length, 1);
  held = true;
  assert.equal((await f.profiles.check(alias)).reason, "busy");
  assert.equal((await f.profiles.publish(alias, sample)).reason, "busy");
  assert.equal(f.calls.length, 1);
});

test("the Windows profile check never creates a lock or changes an unlocked file", t => {
  const f = fixture(t);
  const dir = path.dirname(f.pin);
  const browser = path.join(dir, "browser");
  assert.equal(isYoutubeWindowOpen(dir, "win32"), false);
  assert.equal(fs.existsSync(browser), false);
  fs.mkdirSync(browser, { recursive: true });
  const file = path.join(browser, "lockfile");
  fs.writeFileSync(file, "retained");
  assert.equal(isYoutubeWindowOpen(dir, "win32"), false);
  assert.equal(isYoutubeWindowOpen(dir, "linux"), false);
  assert.equal(fs.readFileSync(file, "utf8"), "retained");
});

async function waitForReady(f) {
  const until = Date.now() + 2500;
  while (Date.now() < until && f.profiles.status(alias)?.state === "waiting") await delay(15);
  assert.equal(f.profiles.status(alias)?.state, "ready");
}

test("an early launcher exit while Chrome still owns the profile cannot trigger verification", async t => {
  let held = false;
  const f = fixture(t, { isWindowOpen: () => held, releaseIntervalMs: 10 });
  f.profiles.start(alias);
  held = true;
  await f.close();
  await delay(25);
  assert.equal(f.calls.length, 0);
  assert.equal(f.profiles.status(alias).reusedWindow, true);
  held = false;
  await waitForReady(f);
  assert.equal(f.calls.length, 1);
  assert.equal(f.profiles.status(alias).reusedWindow, undefined);
});

test("retiring the plugin stops watching the previous window without writing a binding", async t => {
  let held = true;
  const f = fixture(t, { isWindowOpen: () => held, releaseIntervalMs: 10 });
  assert.equal(f.profiles.start(alias).reusedWindow, true);
  f.profiles.shutdown();
  held = false;
  await delay(35);
  assert.equal(f.calls.length, 0);
  assert.equal(fs.existsSync(f.pin), false);
});

test("only a bounded Studio receipt is trusted, and an interrupted upload is uncertain", async () => {
  const marker = "RABI_STUDIO_RESULT ";
  const parse = (value, post = false) => parseStudioResult("noise\n" + marker + JSON.stringify(value) + "\n", post);
  const good = { ok: true, channelId: first, videoId: video, private: "ignored" };
  assert.deepEqual(parse(good, true), { ok: true, channelId: first, videoId: video });
  assert.deepEqual(parse(good), { ok: true, channelId: first });
  assert.deepEqual(parse({ ok: false, reason: "signin", data: "hidden" }), { ok: false, reason: "signin" });
  for (const v of [null, {}, { ...good, channelId: [first] }, { ...good, videoId: "" }, { ...good, videoId: "invalid!" }]) {
    assert.deepEqual(parse(v, true), { ok: false, reason: "uncertain" });
  }
  for (const line of ["logged in", marker + "{", marker + JSON.stringify(good) + "\ntrailing noise"]) {
    assert.deepEqual(parseStudioResult(line, true), { ok: false, reason: "uncertain" });
  }
  const noRuntime = await runStudio("", {});
  assert.equal(noRuntime.reason, "runtime");
});

test("manager login, poll, check, publish and cancel use the same YouTube account, never the fallback CLI", async t => {
  const f = fixture(t);
  const cli = [];
  const ops = createSocialMediaOperations({
    dataRoot: f.root, youtubeProfiles: f.profiles, locate: () => ({ path: "sau" }),
    run: async (...args) => { cli.push(args); return { ok: true, stdout: "valid" }; }
  });
  t.after(() => ops.shutdown());
  const call = (key, input) => ops.find(o => o.contract.operationId === "manager.social-media." + key).handler(input);
  const account = { platform: "youtube", account: alias };
  const rejected = await call("login", { body: { ...account, headless: true } });
  assert.equal(rejected.status, 400);
  assert.equal(f.windows.length, 0);
  const login = await call("login", { body: account });
  assert.equal(login.status, 200);
  assert.equal(login.body.state, "waiting");
  const query = { sessionId: login.body.sessionId };
  await f.close();
  assert.equal((await call("login.status.read", { query })).body.state, "ready");
  assert.equal((await call("check", { query: account })).body.valid, true);
  for (const extra of [{ visibility: "other" }, { schedule: "later" }, { account: "../outside" }]) {
    assert.equal((await call("publish", { body: { ...sample, ...extra } })).status, 400);
  }
  f.answer({ ok: true, channelId: first, videoId: video });
  const posted = await call("publish", { body: { ...sample, visibility: "unlisted" } });
  assert.equal(posted.body.output, "https://youtu.be/" + video);
  assert.equal(f.calls.at(-1).job.post.visibility, "unlisted");
  f.answer({ ok: false, reason: "uncertain" });
  assert.equal((await call("publish", { body: sample })).body.uncertain, true);
  assert.equal((await call("login.cancel", { query })).body.cancelled, true);
  assert.equal(cli.length, 0);
  assert.equal((await call("check", { query: { platform: "youtube", account: "legacy" } })).body.valid, true);
  assert.equal(cli.length, 1);
});
