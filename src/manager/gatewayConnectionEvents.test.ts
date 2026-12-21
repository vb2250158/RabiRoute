import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { watchGatewayConnection } from "./gatewayConnectionEvents.js";

test("idle drop and recovery publish connection changes after the status file is replaced, without depending on messages", { timeout: 5_000 }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-gateway-connection-test-"));
  const events = new EventEmitter();
  const errors: unknown[] = [];
  const statusFile = path.join(dir, "gateway-status.json");
  const writes = (connected: boolean, lastMessageAt: string) =>
    JSON.stringify({ napcatInstances: { qq: { id: "qq", connected, online: connected, lastMessageAt } } });

  await fs.writeFile(statusFile, writes(true, "initial"));
  const signals: AbortSignal[] = [];
  const published: number[] = [];
  // The watcher and its debounce timer let an idle process exit. Keep the test alive like the running Manager.
  const keepAlive = setInterval(() => {}, 10_000);
  const first = once(events, "change");
  const stop = watchGatewayConnection(dir, {
    async load(file, signal) {
      signals.push(signal);
      const snapshot = JSON.parse(await fs.readFile(file, { encoding: "utf8", signal }));
      events.emit("loaded", snapshot);
      return snapshot;
    },
    async changed() {
      published.push(published.length + 1);
      events.emit("change");
    },
    onError(error) { errors.push(error); }
  });
  const temporary = path.join(dir, "status-next.json");
  t.after(async () => {
    stop();
    clearInterval(keepAlive);
    await fs.rm(temporary, { force: true });
    await fs.rm(statusFile, { force: true });
    await fs.rmdir(dir);
  });

  await first;
  const counterRead = once(events, "loaded");
  await fs.writeFile(temporary, writes(true, "message-only"));
  await fs.rename(temporary, statusFile);
  await counterRead;
  assert.deepEqual(published, [1]);

  const lost = once(events, "change");
  await fs.writeFile(temporary, writes(false, "message-only"));
  await fs.rename(temporary, statusFile);
  await lost;
  const restored = once(events, "change");
  await fs.writeFile(temporary, writes(true, "message-only"));
  await fs.rename(temporary, statusFile);
  await restored;
  assert.deepEqual(published, [1, 2, 3]);
  assert.deepEqual(errors, []);
  stop();
  assert.ok(signals.length && signals.every(signal => signal.aborted));
});

test("transient busy, timeout and torn JSON recover the last write without another notification", { timeout: 8_000 }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-connection-retry-"));
  const errors: unknown[] = [];
  const events = new EventEmitter();
  const loaded: string[] = [];
  const pending = once(events, "published");
  const keepAlive = setInterval(() => {}, 10_000);
  let published = 0;
  const stop = watchGatewayConnection(dir, {
    async load(file) {
      loaded.push(file);
      if (loaded.length === 1) throw Object.assign(new Error("busy"), { code: "busy" });
      if (loaded.length === 2) throw Object.assign(new Error("Unexpected end of JSON input"), { code: "worker_failed" });
      if (loaded.length === 3) throw Object.assign(new Error("timeout"), { code: "timeout" });
      return { napcat: { connected: true } };
    },
    async changed() { published++; events.emit("published"); },
    onError(error) { errors.push(error); }
  });
  t.after(async () => { stop(); clearInterval(keepAlive); await fs.rmdir(dir); });
  await pending;
  assert.equal(loaded.length, 4);
  assert.equal(published, 1);
  assert.deepEqual(errors, []);
});

test("shutdown cancels retries and a failed publisher does not replay a notification", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-connection-close-"));
  const errors: unknown[] = [];
  let loads = 0;
  const stop = watchGatewayConnection(dir, {
    async load() { loads++; throw Object.assign(new Error("busy"), { code: "busy" }); },
    async changed() { assert.fail(); }, onError(error) { errors.push(error); }
  });
  await delay(1);
  stop();
  const failure = Object.assign(new Error("delivery"), { code: "timeout" });
  const stopPublisher = watchGatewayConnection(dir, {
    async load() { loads++; return {}; },
    async changed() { throw failure; }, onError(error) { errors.push(error); }
  });
  t.after(async () => { stopPublisher(); await fs.rmdir(dir); });
  await delay(200);
  assert.equal(loads, 2);
  assert.deepEqual(errors, [failure]);
});
