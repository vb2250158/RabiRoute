import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import nativeFs from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { ManagerPluginRouteRegistry } from "@rabiroute/host-api/manager/managerPluginRouteRegistry";
import { weixinLoginEvents } from "../login-events.mjs";

test("Weixin route SSE observes QR transitions without leaking other runtime data or emitting on unrelated writes", { timeout: 10_000 }, async t => {
  const root = await fs.mkdtemp(join(tmpdir(), "weixin-login-events-"));
  const routeId = "example";
  const folder = join(root, "route-data");
  const otherFolder = join(root, "other-route-data");
  const statusFile = join(folder, "gateway-status.json");
  const owner = new AbortController();
  const watchEvents = new EventEmitter();
  const activeWatchers = new Map();
  const originalWatch = nativeFs.watch;
  const watchMock = t.mock.method(nativeFs, "watch", (directory, ...args) => {
    const watcher = originalWatch(directory, ...args);
    activeWatchers.set(watcher, directory);
    watcher.once("close", () => {
      activeWatchers.delete(watcher);
      watchEvents.emit("changed");
    });
    watchEvents.emit("changed");
    return watcher;
  });
  syncBuiltinESMExports();
  async function expectWatchers(paths) {
    while (JSON.stringify([...activeWatchers.values()]) !== JSON.stringify(paths)) {
      await once(watchEvents, "changed", { signal: t.signal });
    }
  }
  let access = true;
  const operation = weixinLoginEvents({
    access: () => access,
    readRoute: id => [routeId, "other"].includes(id) ? { messageAdapters: ["weixin"] } : undefined,
    routeDataDir: id => id === routeId ? folder : otherFolder
  }, owner.signal);
  const registry = new ManagerPluginRouteRegistry();
  const registration = await registry.registerOperationsAsync("manager:weixin-events-fixture", [operation], owner.signal);
  const server = http.createServer((request, response) => {
    if (!registry.handle(request, new URL(request.url, "http://localhost"), response)) response.writeHead(404).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    owner.abort();
    await registration.dispose();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(root, { recursive: true, force: true });
    watchMock.mock.restore();
    syncBuiltinESMExports();
  });
  const base = `http://127.0.0.1:${server.address().port}/api/message/weixin/routes/`;
  const subscribe = id => fetch(base + id + "/login/events", { signal: AbortSignal.timeout(6000) });
  access = false;
  assert.equal((await subscribe(routeId)).status, 403);
  access = true;
  assert.equal((await subscribe("unrelated")).status, 404);

  const original = await subscribe(routeId);
  assert.match(original.headers.get("cache-control"), /no-store/);
  assert.match(original.headers.get("content-type"), /^text\/event-stream/);
  const reader = original.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  async function next() {
    while (!buffer.includes("\n\n")) {
      const value = await reader.read();
      if (value.done) return undefined;
      buffer += value.value;
    }
    const end = buffer.indexOf("\n\n");
    const frame = buffer.slice(0, end);
    buffer = buffer.slice(end + 2);
    assert.match(frame, /^event: weixin_login_status$/m);
    assert.ok(!frame.includes("fixture-private"));
    return JSON.parse(frame.split("\n").find(line => line.startsWith("data: ")).slice(6));
  }

  assert.deepEqual(await next(), { routeId, state: null });
  await expectWatchers([root]);
  await fs.mkdir(folder);
  let observed = next();
  async function publish(state, unrelated) {
    await fs.writeFile(statusFile + ".tmp", JSON.stringify({
      messageAdapters: { weixin: { ...state, unrelated, qrCode: "fixture-private-raw-code", qrCodeImageContent: "fixture-private-raw-image" },
        qqbot: { token: "fixture-private-qq-token" } }
    }));
    await fs.rename(statusFile + ".tmp", statusFile);
  }
  const challenge = { loggedIn: false, loginRequired: true, qrCodeDataUrl: "data:image/png;base64,fixture", qrStatus: "wait", loginAttemptId: "original-attempt" };
  await publish(challenge, "initial");
  assert.deepEqual(await observed, { routeId, state: { ...challenge, credentialsRetained: false } });
  await expectWatchers([folder]);
  observed = next();
  await fs.mkdir(otherFolder);
  await fs.writeFile(join(otherFolder, "gateway-status.json"), JSON.stringify({ messageAdapters: { weixin: { loggedIn: true } } }));
  await publish(challenge, "message-count-only");
  assert.equal(await Promise.race([observed, delay(140, "no-frame")]), "no-frame");
  await publish({ ...challenge, qrStatus: "need_verifycode" }, "pin");
  assert.equal((await observed).state.loginAttemptId, "original-attempt");
  const ready = next();
  await publish({ loggedIn: true, credentialsRetained: true, qrCodeDataUrl: "", loginAttemptId: "", qrStatus: "confirmed" }, "confirmed");
  assert.equal((await ready).state.loggedIn, true);
  const logout = next();
  await fs.writeFile(statusFile, JSON.stringify({ messageAdapters: { weixin: { loggedIn: false, loginRequired: true } } }));
  assert.equal((await logout).state.loginRequired, true);
  await expectWatchers([folder]);
  const end = next();
  access = false;
  await publish({ loggedIn: true }, "denied");
  assert.equal(await end, undefined);
  await expectWatchers([]);

  access = true;
  const reopened = await subscribe(routeId);
  assert.equal(reopened.status, 200);
  await expectWatchers([folder]);
  await reopened.body.cancel();
  await expectWatchers([]);
});
