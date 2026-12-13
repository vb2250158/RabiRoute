import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DshConnectionStore } from "../dshConnectionStore.js";
import { inspectDshHook } from "./dshHookInspection.js";

const active = { moduleName: "rabi-dsh-context", enabled: true, fiberPhase: "active", diagnostic: "fixture-private-owner-data" };
const plugins = "/api/pluginManager/listPlugins";

test("DSH setup inspection reads only the exact saved owner's inventory", { skip: process.platform !== "win32" }, async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "rabi-dsh-setup-"));
  const savedEnvironment = { ...process.env };
  type FixtureRequest = { type: string; rpcId: string; method: string; payload: { args: unknown } };
  const calls: { url: string; cookie?: string; method?: string; request?: FixtureRequest }[] = [];
  let reply: (call: typeof calls[number], res: http.ServerResponse) => void;
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const text = Buffer.concat(chunks).toString();
    const call = { url: req.url!, cookie: req.headers.cookie, method: req.method, request: text ? JSON.parse(text) : undefined };
    calls.push(call);
    reply(call, res);
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    for (const key of ["RABIROUTE_STATE_ROOT", "DSH_WEB_URL", "DSH_HOME"]) {
      if (savedEnvironment[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnvironment[key];
    }
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    await rm(root, { recursive: true, force: true });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  process.env.RABIROUTE_STATE_ROOT = root;
  process.env.DSH_HOME = root;
  process.env.DSH_WEB_URL = origin;
  const store = new DshConnectionStore();
  const credential = { cookie: "dsh-auth-fixture=private-fixture", expiresAt: Date.now() + 60_000 };
  const inspect = (signal = new AbortController().signal, assertAuthorized?: () => void) => inspectDshHook({ signal, assertAuthorized });
  const respond = (pluginRows: unknown, wrongId = false) => {
    reply = (call, res) => res.end(JSON.stringify({ rpcId: wrongId ? "other-request" : call.request?.rpcId,
      result: { ok: true, value: pluginRows } }));
  };

  respond([active]);
  assert.deepEqual(await inspect(), { hooks: { state: "failed", reason: "authorization_required" } });
  assert.equal(calls.length, 0, "no login and no legacy token exchange");
  store.connect(origin, credential, 0);
  assert.deepEqual(await inspect(), { installed: true, hooks: { state: "ready" } });
  assert.deepEqual(calls.map(({ url, cookie, method, request }) => ({ url, cookie, method, rpc: request?.method, args: request?.payload.args })), [
    { url: plugins, cookie: credential.cookie, method: "POST", rpc: "pluginManager/listPlugins", args: {} }
  ]);
  respond([null, active]);
  assert.deepEqual(await inspect(), { installed: true, hooks: { state: "ready" } }, "unrelated malformed rows do not hide a positive match");
  for (const [pluginRows, reason] of [
    [[{ ...active, moduleName: "rabi-dsh-context-lookalike" }], "not_loaded"],
    [[{ ...active, enabled: false, fiberPhase: null }], "disabled"],
    [[{ ...active, fiberPhase: "failed" }], "load_failed"],
    [[active, active], "ambiguous"], [[null], "inventory_failed"], [[], "not_loaded"], [null, "inventory_failed"]
  ] as const) {
    respond(pluginRows);
    calls.length = 0;
    assert.deepEqual(await inspect(), { ...(reason === "inventory_failed" ? {} : { installed: true }), hooks: { state: "failed", reason } });
    assert.deepEqual(calls.map(call => call.url), [plugins]);
  }
  respond([active], true);
  assert.deepEqual(await inspect(), { hooks: { state: "failed", reason: "inventory_failed" } });
  for (const status of [401, 403, 404, 307, 500]) {
    calls.length = 0;
    reply = (_call, res) => res.writeHead(status, { location: "/sensitive-fixture", "set-cookie": "dsh-auth-fixture=must-not-save" }).end("private-upstream-response");
    const reason = status === 401 ? "authorization_required" : status === 403 ? "access_denied" : "inventory_failed";
    assert.deepEqual(await inspect(), { hooks: { state: "failed", reason } });
    assert.deepEqual(calls.map(call => call.url), [plugins]);
    assert.equal(store.readMetadata().revision, 1, "read must not invalidate or refresh credentials");
  }
  reply = (call, res) => res.end(JSON.stringify({ rpcId: call.request?.rpcId, result: { ok: false, error: { message: "fixture-private-error" } } }));
  assert.deepEqual(await inspect(), { hooks: { state: "failed", reason: "inventory_failed" } });
  calls.length = 0;
  process.env.DSH_WEB_URL = "http://127.0.0.1:1";
  assert.deepEqual(await inspect(), { hooks: { state: "failed", reason: "authorization_required" } });
  process.env.DSH_WEB_URL = origin;
  assert.equal(calls.length, 0, "never reuse a different owner's cookie");

  const controller = new AbortController();
  let dispatch!: () => void;
  const reached = new Promise<void>(resolve => { dispatch = resolve; });
  reply = (_call, _res) => dispatch();
  const pending = inspect(controller.signal);
  await reached;
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.deepEqual(calls.map(call => call.url), [plugins]);
  await assert.rejects(inspect(controller.signal), { name: "AbortError" });
  await assert.rejects(inspect(undefined, () => { throw new Error("lease revoked"); }), /lease revoked/);
  assert.equal(calls.length, 1);
  const snapshot = await readFile(store.filePath, "utf8");
  const expired = JSON.parse(snapshot);
  expired.connections[0].expiresAt = 0;
  await writeFile(store.filePath, JSON.stringify(expired));
  assert.deepEqual(await inspect(), { hooks: { state: "failed", reason: "authorization_required" } });
  assert.equal(calls.length, 1, "expired authorization does not exchange a token or dispatch");
  await writeFile(store.filePath, snapshot);
  store.disconnect(origin, 1);
  assert.deepEqual(await inspect(), { hooks: { state: "failed", reason: "authorization_required" } });
  assert.equal(calls.length, 1);
});
