import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import type { NativeOwnerDelivery } from "@rabiroute/host-api/agentRequests/nativeOwnerDelivery";
import { executeDsBotRequestOnOwner, executeEndpointOnOwner } from "./agentAdapters/dshOwnerExecution.js";
import { DshConnectionStore } from "./dshConnectionStore.js";
import { resolveDshBaseUrl } from "./dshDiscovery.js";
import { movedDshOwner } from "./dshHttpAuth.js";
import { notifyDshSession, resolveDshSession, sendMovedDshTask } from "./dshSessionBridge.js";

const sessionId = "session-00000000-0000-4000-8000-000000000001";
const deliveryId = "00000000-0000-4000-8000-000000000002";

async function listen(t: TestContext, handler: http.RequestListener) {
  const server = http.createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return `http://127.0.0.1:${address.port}`;
}

async function fixture(t: TestContext, append = true) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-dsh-port-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const key of ["RABIROUTE_STATE_ROOT", "DSH_HOME", "DSH_WEB_URL", "RABI_DSH_AUTH_FILE",
    "RABI_DSH_LOCAL_OWNER_URL", "DSH_MODEL", "DSH_MODEL_PROVIDER"]) {
    const prior = process.env[key];
    delete process.env[key];
    t.after(() => {
      if (prior === undefined) delete process.env[key];
      else process.env[key] = prior;
    });
  }
  process.env.RABIROUTE_STATE_ROOT = root;
  process.env.DSH_HOME = path.join(root, "home");
  const store = new DshConnectionStore();
  assert.ok(store.filePath.startsWith(root + path.sep));
  const log = path.join(process.env.DSH_HOME, "logs", "web-host.stdout.log");
  fs.mkdirSync(path.dirname(log), { recursive: true });

  const oldWrites: string[] = [];
  const old = await listen(t, (req, res) => {
    if (req.method === "POST" || req.headers.cookie || req.url?.includes("token=")) oldWrites.push(req.url!);
    res.writeHead(404).end();
  });
  const state = { cwd: root, id: sessionId, logins: 0, dropReply: false, reads: 0 };
  const writes: { sessionId: string; requestId: string }[] = [];
  const current = await listen(t, async (req, res) => {
    if (req.url === "/?token=fixture-current") {
      state.logins++;
      res.writeHead(303, { location: "/", "set-cookie": `${cookie}; Path=/; HttpOnly; SameSite=Strict; Max-Age=3600` }).end();
      return;
    }
    if (req.headers.cookie !== cookie) return void res.writeHead(401).end();
    let body = "";
    for await (const part of req) body += part;
    const { rpcId, payload } = JSON.parse(body);
    const reply = (value: unknown) => res.end(JSON.stringify({ rpcId, result: { ok: true, value } }));
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/session/list") {
      state.reads++;
      reply({ items: [{ sessionId: state.id, cwd: state.cwd, running: false, updatedAt: 1000 }] });
    } else if (req.url === "/api/session/prompt") {
      writes.push(payload.args.request);
      if (state.dropReply) res.destroy();
      else reply({ accepted: true });
    } else res.writeHead(404).end();
  });
  const cookie = `dsh-auth-${createHash("sha256").update(new URL(current).host).digest("base64url")}=v1.fixture.sig`;
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (input: string | URL | Request, init?: RequestInit) => {
    const origin = new URL(input instanceof Request ? input.url : input).origin;
    assert.ok(origin === old || origin === current, "unexpected DSH origin outside the fixture");
    return realFetch(input, init);
  });
  const auth = path.join(path.dirname(path.dirname(store.filePath)), "auth.json");
  fs.mkdirSync(path.dirname(auth), { recursive: true });
  fs.writeFileSync(auth, JSON.stringify({ endpoints: [{ baseUrl: old, launchLogPath: log }] }));
  if (append) fs.writeFileSync(log, `dsh web: ${old}/?token=fixture-retired\n`);
  fs.appendFileSync(log, `dsh web: ${current}/?token=fixture-current\n`);
  const binding = { dshBaseUrl: old, dshCwd: root, dshSessionId: sessionId };
  const notify = () => notifyDshSession("fixture notification", [], binding);
  const execute = () => executeEndpointOnOwner({
    target: { sessionId }, executionOptions: { cwd: root }, prompt: "fixture endpoint", deliveryId
  } as NativeOwnerDelivery, binding, () => {});
  return { old, current, state, store, oldWrites, writes, notify, execute };
}

test("DSH uses the latest launch banner and authenticates the new port before notifying the bound session", async t => {
  const f = await fixture(t);
  assert.equal(resolveDshBaseUrl(), f.current);
  assert.deepEqual(await f.notify(), { sessionId });
  assert.deepEqual(f.writes.map(w => w.sessionId), [sessionId]);
  assert.ok(f.state.logins > 0);
  assert.deepEqual(f.oldWrites, []);
});

test("DSH endpoint verifies the original session after log rotation and keeps the delivery ID", async t => {
  const f = await fixture(t, false);
  await f.execute();
  assert.ok(f.state.reads > 0);
  assert.deepEqual(f.writes.map(w => [w.sessionId, w.requestId]), [[sessionId, deliveryId]]);
  assert.deepEqual(f.oldWrites, []);
});

test("a moved DSH session in a different workspace cannot receive the bound notification", async t => {
  const f = await fixture(t);
  f.state.cwd = path.join(f.state.cwd, "other");
  await assert.rejects(f.notify());
  assert.ok(f.state.reads > 0);
  assert.deepEqual(f.writes, []);
});

for (const endpoint of ["old", "current"] as const) {
  test(`DSH port recovery respects an explicit disconnect at the ${endpoint} address`, async t => {
    const f = await fixture(t);
    f.store.disconnect(f[endpoint], 0);
    await assert.rejects(f.execute());
    assert.equal(f.state.logins, 0);
    assert.deepEqual(f.writes, []);
  });
}

test("lost DSH prompt receipt after a port change never replays the write", async t => {
  const f = await fixture(t);
  f.state.dropReply = true;
  await assert.rejects(f.execute(), /unknown|receipt/i);
  assert.deepEqual(f.writes.map(w => w.requestId), [deliveryId]);
  assert.deepEqual(f.oldWrites, []);
});

test("a rotated port cannot substitute an unrelated session or create a replacement", async t => {
  const f = await fixture(t, false);
  f.state.id = "session-00000000-0000-4000-8000-000000000009";
  await assert.rejects(f.execute());
  assert.deepEqual(await resolveDshSession({
    title: "same-title", cwd: f.state.cwd, baseUrl: f.old, sessionId, createIfMissing: true, replaceMissingBinding: true
  }), { kind: "missing" });
  assert.deepEqual(f.oldWrites, []);
  assert.deepEqual(f.writes, []);
});

test("DSH local overrides and distinct hostnames keep their explicit owners", async t => {
  const f = await fixture(t);
  assert.equal(movedDshOwner(f.old.replace("127.0.0.1", "localhost")), undefined);
  assert.equal(movedDshOwner(f.old.replace("http:", "https:")), undefined);
  for (const key of ["DSH_WEB_URL", "RABI_DSH_LOCAL_OWNER_URL", "RABI_DSH_AUTH_FILE"]) {
    process.env[key] = f.old;
    assert.equal(movedDshOwner(f.old), undefined);
    delete process.env[key];
  }
});

test("remote task verifies the native session before writing to a moved port", async t => {
  const f = await fixture(t);
  await sendMovedDshTask(f.current, sessionId, "fixture task");
  assert.deepEqual(f.writes.map(w => w.sessionId), [sessionId]);
  assert.deepEqual(f.oldWrites, []);
});

test("DSBot verifies scope and bot on the new port, then checks the original receipt", async t => {
  const f = await fixture(t);
  const calls: string[] = [];
  let scope = "other";
  const send = () => executeDsBotRequestOnOwner({
    agentAdapter: "dsh", action: "ds_bot_deliver", deliveryId, dsBot: { botScopeId: "scope", botId: "bot" }, prompt: "fixture"
  }, { baseUrl: f.old, request: async (endpoint, _body, options) => {
    assert.equal(options?.baseUrl, f.current);
    calls.push(endpoint);
    return (endpoint === "rabi-automation-catalog" ? { botScopeId: scope, bots: [{ botId: "bot" }] } : { state: "accepted" }) as never;
  } });
  await assert.rejects(send(), /destination/);
  assert.deepEqual(calls, ["rabi-automation-catalog"]);
  scope = "scope";
  await send();
  assert.deepEqual(calls.slice(1), ["rabi-automation-catalog", "rabi-automation-reconcile"]);
});
