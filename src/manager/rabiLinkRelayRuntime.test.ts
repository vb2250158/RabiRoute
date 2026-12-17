import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import http from "node:http";
import test from "node:test";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { RabiLinkRelayRuntime } from "./rabiLinkRelayRuntime.js";
import { isFetchBlockedPort, listen } from "./rabiLinkTestServer.js";
import { createHash } from 'node:crypto';
import { validateInternalManagerHop } from '../shared/internalManagerHop.js';
import { COMPUTER_WEBGUI_HEADER } from '../shared/peerTunnelContract.js';

for (const behavior of ['success', 'disconnect', 'body-stall'] as const) {
  test(`message history uses one remaining deadline through ${behavior} and preserves authenticated identity`, async t => {
    let claims = 0, claimed = false, completed = false, scope = '';
    let finished: { statusCode?: number; bodyBase64?: string } = {};
    const local = http.createServer((req, res) => {
      if (!req.url?.startsWith('/api/roles/fixture/message-endpoint-history?')) { res.end('{}'); return; }
      claims++;
      const proof = validateInternalManagerHop(req, { generation: 'history-generation', scope });
      assert.equal(proof?.deviceId, 'fixture-eye'); assert.equal(proof?.target, req.url);
      const url = new URL(req.url, 'http://fixture');
      assert.equal(url.searchParams.get('query'), '测试 query');
      assert.ok(Number(url.searchParams.get('budgetMs')) <= 600);
      if (behavior === 'disconnect') { req.socket.destroy(); return; }
      res.writeHead(200, { 'content-type': 'application/json' });
      if (behavior === 'body-stall') { res.write('{'); return; }
      res.end('{"entries":[]}');
    });
    const localPort = await listen(local); t.after(() => close(local));
    const relay = http.createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://fixture');
      if (url.pathname === '/api/rabilink/events') { openRelayEvents(res); return; }
      if (url.pathname === '/worker/webgui-requests') {
        const requests = claimed ? [] : [{ id: 'history-' + behavior, publicApiTransport: true, remainingBudgetMs: 700,
          connectionIdentity: { appId: 'fixture-app', deviceId: 'fixture-eye' }, method: 'GET',
          path: '/api/roles/fixture/message-endpoint-history?query=%E6%B5%8B%E8%AF%95%20query&budgetMs=1500' }];
        claimed = true; res.end(JSON.stringify({ ok: true, requests })); return;
      }
      if (req.method === 'POST' && url.pathname.endsWith('/response')) {
        let raw = ''; req.on('data', chunk => raw += chunk); req.on('end', () => {
          finished = JSON.parse(raw); completed = true; res.end('{"ok":true}');
        }); return;
      }
      res.writeHead(404).end();
    });
    const relayPort = await listen(relay); t.after(() => close(relay));
    scope = createHash('sha256').update(`http://127.0.0.1:${relayPort}\nfixture-history-token`).digest('hex');
    const runtime = new RabiLinkRelayRuntime({ localRequestAttempts: 3 }); t.after(() => runtime.stop());
    const start = performance.now();
    runtime.sync({ enabled: true, url: `http://127.0.0.1:${relayPort}`, token: 'fixture-history-token', deviceId: 'fixture-pc', deviceGuid: 'fixture-guid', deviceName: 'Fixture', claimWaitMs: 60000,
      applicationGenerationId: 'history-generation', localWebguiUrl: `http://127.0.0.1:${localPort}`, localSpeechUrl: () => { throw Object.assign(new Error('managed Speech not ready'), { status: 409 }); } });
    await waitForRelayRuntime(runtime, 'history completion', () => completed, () => ({ claims, completed }), 2500);
    assert.equal(claims, 1); assert.ok(performance.now() - start < 2000);
    assert.equal(finished.statusCode, behavior === 'success' ? 200 : 503);
    if (behavior !== 'success') assert.equal(JSON.parse(Buffer.from(finished.bodyBase64!, 'base64').toString()).errorCode,
      behavior === 'body-stall' ? 'SEARCH_DEADLINE_EXCEEDED' : 'SEARCH_TRANSPORT_ERROR');
  });
}


function close(server: http.Server): Promise<void> {
  server.closeAllConnections();
  return new Promise((resolve) => server.close(() => resolve()));
}

async function waitForRelayRuntime(
  runtime: RabiLinkRelayRuntime,
  description: string,
  predicate: () => boolean,
  details: () => Record<string, unknown>,
  timeoutMs = 10_000
): Promise<void> {
  const startedAt = Date.now();
  while (!predicate()) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error([
        `Timed out waiting for ${description}.`,
        `relayStatus=${JSON.stringify(runtime.status())}`,
        `details=${JSON.stringify(details())}`
      ].join(" "));
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function openRelayEvents(response: http.ServerResponse, extra = ""): void {
  response.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-store",
    connection: "keep-alive"
  });
  response.write("event: ready\ndata: {}\n\n");
  if (extra) response.write(extra);
}

for (const condition of ["unsupported", "half-open"] as const) {
  test(`old Relay ${condition} optional history invalidation does not delay Manager events`, { timeout: 8000 }, async t => {
    const received: string[] = [];
    let localSubscriptions = 0;
    const local = http.createServer((request, response) => {
      if (request.url === "/api/events") {
        const extra = ++localSubscriptions === 1
          ? 'event: persona_chat_history_changed\ndata: {"roleId":"fixture"}\n\nevent: gateway_status\ndata: {"phase":"after"}\n\n'
          : "";
        openRelayEvents(response, extra);
      } else response.writeHead(404).end();
    });
    const localPort = await listen(local);
    t.after(() => close(local));
    const relay = http.createServer((request, response) => {
      const route = new URL(request.url || "/", "http://fixture").pathname;
      if (route === "/api/rabilink/events") { openRelayEvents(response); return; }
      if (route === "/worker/webgui-requests" || route === "/worker/speech-requests") {
        response.end('{"requests":[]}'); return;
      }
      if (route !== "/worker/webgui-events") { response.writeHead(404).end(); return; }
      let raw = "";
      request.on("data", part => { raw += part; });
      request.on("end", () => {
        const { eventType } = JSON.parse(raw);
        received.push(eventType);
        if (eventType === "persona_chat_history_invalidated") {
          if (condition === "half-open") { response.writeHead(200).write("{"); return; }
          response.writeHead(404).end("{}");
        } else response.end("{}");
      });
    });
    const relayPort = await listen(relay);
    t.after(() => close(relay));
    const runtime = new RabiLinkRelayRuntime({ relayWriteAttempts: 1, relayWriteTimeoutMs: 4000 });
    t.after(() => runtime.stop());
    await runtime.sync({ enabled: true, url: `http://127.0.0.1:${relayPort}`, token: randomUUID(),
      deviceId: "fixture-pc", deviceGuid: "fixture-guid", deviceName: "Fixture", claimWaitMs: 0,
      localWebguiUrl: `http://127.0.0.1:${localPort}`, localSpeechUrl: "" });
    await waitForRelayRuntime(runtime, "independent primary history and next Manager event",
      () => ["persona_chat_history_changed", "gateway_status", "persona_chat_history_invalidated"].every(event => received.includes(event)),
      () => ({ received, localSubscriptions }), 1200);
    assert.equal(localSubscriptions, 1);
  });
}

for (const stalledOwner of ["local response", "Relay receipt"] as const) {
  test(`Relay can retire and reconnect while reading a stalled ${stalledOwner}`, async t => {
    let stalled!: http.ServerResponse;
    let wroteHeaders!: () => void;
    const partialResponse = new Promise<void>(resolve => { wroteHeaders = resolve; });
    const stall = (response: http.ServerResponse) => {
      stalled = response;
      response.writeHead(200, { "content-type": "application/json" });
      response.write("{");
      wroteHeaders();
    };
    let claimed = false;
    const local = http.createServer((request, response) => {
      if (stalledOwner === "local response" && request.url === "/fixture") stall(response);
      else response.end("{}");
    });
    const localPort = await listen(local);
    t.after(() => close(local));
    const relay = http.createServer((request, response) => {
      const path = new URL(request.url || "/", "http://fixture").pathname;
      if (path === "/api/rabilink/events") { openRelayEvents(response); return; }
      if (path === "/worker/webgui-requests") {
        response.end(JSON.stringify({ requests: claimed ? [] : [{ id: "fixture", method: "GET", path: "/fixture" }] }));
        claimed = true;
        return;
      }
      if (path === "/worker/webgui-requests/fixture/response") {
        request.resume();
        request.once("end", () => stall(response));
        return;
      }
      if (path === "/worker/speech-requests") { response.end('{"requests":[]}'); return; }
      response.writeHead(404).end();
    });
    const relayPort = await listen(relay);
    t.after(() => close(relay));
    const runtime = new RabiLinkRelayRuntime({ localRequestTimeoutMs: 10_000, relayWriteTimeoutMs: 10_000 });
    const config = { enabled: true, url: `http://127.0.0.1:${relayPort}`, token: "fixture", deviceId: "pc", deviceGuid: "guid",
      deviceName: "Fixture", claimWaitMs: 0, localWebguiUrl: `http://127.0.0.1:${localPort}`, localSpeechUrl: "" };
    t.after(() => runtime.stop());
    await runtime.sync(config);
    await partialResponse;
    // Let undici consume the headers and enter the body read before retirement.
    await delay(50);
    const transportClosed = once(stalled, "close");
    const retired = runtime.stop();
    try {
      assert.equal(await Promise.race([retired.then(() => true), delay(1000, false, { ref: false })]), true);
      await transportClosed;
    } finally {
      stalled.destroy();
      await retired;
    }
    await runtime.sync(config);
    await waitForRelayRuntime(runtime, "reconnect after retiring partial response", () => runtime.status().state === "online", () => runtime.status());
  });
}

test("Relay reconnects on stream loss and ignores late drain success until the next ready event", { timeout: 10_000 }, async t => {
  let oldStream: http.ServerResponse;
  let oldClaim: http.ServerResponse;
  let claims = 0;
  let accepts = 0;
  let sawClaim!: () => void;
  let sawDisconnect!: () => void;
  let sawReconnect!: () => void;
  let sawSecondClaim!: () => void;
  const claiming = new Promise<void>(resolve => { sawClaim = resolve; });
  const disconnected = new Promise<void>(resolve => { sawDisconnect = resolve; });
  const reconnected = new Promise<void>(resolve => { sawReconnect = resolve; });
  const secondClaim = new Promise<void>(resolve => { sawSecondClaim = resolve; });
  const statuses: { state: string; streams: number }[] = [];
  const relay = http.createServer((request, response) => {
    const path = new URL(request.url || "/", "http://fixture").pathname;
    if (path === "/api/rabilink/events") {
      if (++accepts === 1) oldStream = response;
      openRelayEvents(response);
      return;
    }
    if (path === "/worker/webgui-requests" && ++claims === 1) {
      oldClaim = response;
      sawClaim();
      return;
    }
    if (path === "/worker/webgui-requests" || path === "/worker/speech-requests") {
      if (path === "/worker/webgui-requests") sawSecondClaim();
      response.end('{"requests":[]}');
      return;
    }
    response.writeHead(404).end();
  });
  const relayPort = await listen(relay);
  t.after(() => close(relay));
  const runtime = new RabiLinkRelayRuntime({ onStatus: status => {
    statuses.push({ state: status.state, streams: accepts });
    if (status.state === "error") sawDisconnect();
    if (status.state === "online" && accepts === 2) sawReconnect();
  } });
  t.after(() => runtime.stop());
  const url = `http://127.0.0.1:${relayPort}`;
  await runtime.sync({ enabled: true, url, token: "fixture", deviceId: "pc", deviceGuid: "guid",
    deviceName: "Fixture", claimWaitMs: 0, localWebguiUrl: url, localSpeechUrl: "" });
  await claiming;
  oldStream!.end();
  await disconnected;
  oldClaim!.end('{"requests":[]}');
  await Promise.all([reconnected, secondClaim]);
  const lossIndex = statuses.findIndex(status => status.state === "error");
  assert.ok(statuses.slice(lossIndex + 1).every(status => status.state !== "online" || status.streams === 2));
  assert.equal(claims, 2);
});

test("an older Relay reconnect wakes the next drain while the previous empty claim is still settling", { timeout: 10_000 }, async t => {
  let stream: http.ServerResponse;
  let previousClaim: http.ServerResponse;
  let streams = 0, claims = 0;
  let startClaim!: () => void, secondReady!: () => void, nextClaim!: () => void;
  const claiming = new Promise<void>(resolve => { startClaim = resolve; });
  const reconnected = new Promise<void>(resolve => { secondReady = resolve; });
  const draining = new Promise<void>(resolve => { nextClaim = resolve; });
  const relay = http.createServer((request, response) => {
    const path = new URL(request.url || "/", "http://fixture").pathname;
    if (path === "/api/rabilink/events") {
      if (++streams === 1) stream = response;
      openRelayEvents(response, ": heartbeat\n\n");
    } else if (path === "/worker/webgui-requests") {
      if (++claims === 1) {
        previousClaim = response;
        startClaim();
      } else {
        response.end('{"requests":[]}');
        nextClaim();
      }
    } else if (path === "/worker/speech-requests") response.end('{"requests":[]}');
    else response.writeHead(404).end();
  });
  const relayPort = await listen(relay);
  t.after(() => close(relay));
  const runtime = new RabiLinkRelayRuntime({
    onStatus: status => { if (status.state === "online" && streams > 1) secondReady(); }
  });
  t.after(() => runtime.stop());
  const url = `http://127.0.0.1:${relayPort}`;
  await runtime.sync({ enabled: true, url, token: randomUUID(), deviceId: "legacy", deviceGuid: "legacy-guid",
    deviceName: "Fixture", claimWaitMs: 0, localWebguiUrl: url, localSpeechUrl: "" });
  await claiming;
  stream!.end();
  await reconnected;
  previousClaim!.end('{"requests":[]}');
  assert.equal(await Promise.race([draining.then(() => true), delay(1000, false, { ref: false })]), true);
  assert.equal(claims, 2);
});

test("a Relay identity change retires the old claim before subscribing under the new device and token", { timeout: 10_000 }, async t => {
  const oldToken = randomUUID(), newToken = randomUUID();
  const observations: { token: string | undefined; deviceId: string | null; guid: string | null }[] = [];
  let claimStarted!: () => void, oldClaimClosed!: () => void, newClaim!: () => void;
  const claiming = new Promise<void>(resolve => { claimStarted = resolve; });
  const retired = new Promise<void>(resolve => { oldClaimClosed = resolve; });
  const claimingAfter = new Promise<void>(resolve => { newClaim = resolve; });
  const relay = http.createServer((request, response) => {
    const path = new URL(request.url || "/", "http://fixture");
    if (path.pathname === "/api/rabilink/events" || path.pathname === "/worker/webgui-requests") {
      const token = request.headers["x-rabilink-token"];
      observations.push({ token: typeof token === "string" ? token : undefined,
        deviceId: path.searchParams.get("deviceId"), guid: path.searchParams.get("deviceGuid") });
      if (path.pathname === "/api/rabilink/events") { openRelayEvents(response); return; }
      if (token === oldToken) {
        response.writeHead(200, { "content-type": "application/json" });
        response.write("{");
        response.once("close", oldClaimClosed);
        claimStarted();
        return;
      }
      response.end('{"requests":[]}');
      newClaim();
    } else if (path.pathname === "/worker/speech-requests") response.end('{"requests":[]}');
    else response.writeHead(404).end();
  });
  const relayPort = await listen(relay);
  t.after(() => close(relay));
  const runtime = new RabiLinkRelayRuntime({ relayWriteTimeoutMs: 9000 });
  t.after(() => runtime.stop());
  const url = `http://127.0.0.1:${relayPort}`;
  const config = { enabled: true, url, token: oldToken, deviceId: "old-device", deviceGuid: "old-guid",
    deviceName: "Fixture", claimWaitMs: 0, localWebguiUrl: url, localSpeechUrl: "" };
  await runtime.sync(config);
  await claiming;
  await runtime.sync({ ...config, token: newToken, deviceId: "new-device", deviceGuid: "new-guid" });
  await Promise.all([retired, claimingAfter]);
  assert.deepEqual(observations, [
    { token: oldToken, deviceId: "old-device", guid: "old-guid" },
    { token: oldToken, deviceId: "old-device", guid: "old-guid" },
    { token: newToken, deviceId: "new-device", guid: "new-guid" },
    { token: newToken, deviceId: "new-device", guid: "new-guid" }
  ]);
});

test("test HTTP server helper excludes WHATWG Fetch blocked ports", async () => {
  assert.equal(isFetchBlockedPort(0), true);
  assert.equal(isFetchBlockedPort(5060), true);
  assert.equal(isFetchBlockedPort(10080), true);
  assert.equal(isFetchBlockedPort(24001), false);

  const server = http.createServer((_request, response) => response.end("ok"));
  const port = await listen(server);
  try {
    assert.equal(isFetchBlockedPort(port), false);
  } finally {
    await close(server);
  }
});

test("Relay forwards all public model and message APIs to the authoritative Manager", async (t) => {
  let forwarded = 0;
  const local = http.createServer((request, response) => {
    if (!["/api/events", "/api/speech/events"].includes(request.url || "")) forwarded += 1;
    response.end("test response");
  });
  const localPort = await listen(local);
  t.after(() => close(local));
  const paths = ["/api/speech/model-management/settings", "/api/speech/model-management/../model-management/settings?x=1", "/api/speech/model-management/%73ettings",
    "/api/agent/qq/history?routeId=test", "/api/agent/qq/messages/123", "/api/agent/qq/messages/123/attachments/0",
    "/api%2fagent%2fqq%2fhistory", "/api/%2561gent/qq/messages/123", "/api/other/../agent/qq/history"];
  const completed = new Set<string>();
  let claimed = false;
  const relay = http.createServer((request, response) => {
    const url = new URL(request.url || "/", "http://127.0.0.1");
    if (url.pathname === "/api/rabilink/events") { openRelayEvents(response); return; }
    if (url.pathname === "/worker/webgui-requests") {
      const requests = claimed ? [] : paths.map((path, index) => ({ id: `private-${index}`, method: index === 1 ? "PATCH" : "GET", path }));
      claimed = true;
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, requests }));
      return;
    }
    if (request.method === "POST" && url.pathname.endsWith("/response")) {
      request.resume();
      request.on("end", () => { completed.add(url.pathname); response.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}'); });
      return;
    }
    response.writeHead(404).end();
  });
  const relayPort = await listen(relay);
  t.after(() => close(relay));
  const runtime = new RabiLinkRelayRuntime();
  t.after(() => runtime.stop());
  runtime.sync({ enabled: true, url: `http://127.0.0.1:${relayPort}`, token: "test-only-token", deviceId: "test-pc", deviceGuid: "test-guid", deviceName: "Test PC", claimWaitMs: 60000,
    localWebguiUrl: `http://127.0.0.1:${localPort}`, localSpeechUrl: "" });
  await waitForRelayRuntime(runtime, "settings forwarding", () => completed.size === paths.length, () => ({ completed: completed.size }));
  assert.equal(forwarded, paths.length);
});

test("generic public API transport protects credentials and forwards a write even when the Relay clock is ahead", async t => {
  const headers: Array<http.IncomingHttpHeaders> = [];
  const principals: Array<ReturnType<typeof validateInternalManagerHop>> = [];
  const admittedRequests: http.IncomingMessage[] = [];
  const authenticatedAt = Date.now() + 60_000;
  let scope = '';
  const local = http.createServer((request, response) => {
    if (request.url === '/api/future') {
      headers.push(request.headers);
      admittedRequests.push(request);
      principals.push(validateInternalManagerHop(request, { generation: 'fixture-generation', scope }));
    }
    response.end('{}');
  });
  const localPort = await listen(local); t.after(() => close(local));
  let claimed = false, completed = 0;
  const relay = http.createServer((request, response) => {
    const url = new URL(request.url || '/', 'http://localhost');
    if (url.pathname === '/api/rabilink/events') { openRelayEvents(response); return; }
    if (url.pathname === '/worker/webgui-requests') {
      const requests = claimed ? [] : [true, false].map((publicApiTransport, index) => ({ id: 'headers-' + index, publicApiTransport,
        connectionIdentity: { appId: 'fixture-app', deviceId: 'device-one', authenticatedAt }, method: publicApiTransport ? 'POST' : 'GET', path: '/api/future', headers: { 'x-rabiroute-future-contract': 'v2', authorization: 'forged', cookie: 'forged', 'x-rabiroute-relay-proxy': 'forged', 'x-forwarded-for': 'forged', 'x-rabilink-tunnel-local': 'forged', 'x-rabilink-tunnel-device-id': 'forged' } }));
      claimed = true; response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, requests })); return;
    }
    if (request.method === 'POST' && url.pathname.endsWith('/response')) {
      request.resume(); request.on('end', () => { completed++; response.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}'); }); return;
    }
    response.writeHead(404).end();
  });
  const relayPort = await listen(relay); t.after(() => close(relay));
  const runtime = new RabiLinkRelayRuntime(); t.after(() => runtime.stop());
  scope = createHash('sha256').update(`http://127.0.0.1:${relayPort}\nsynthetic-test-token`).digest('hex');
  runtime.sync({ enabled: true, url: `http://127.0.0.1:${relayPort}`, token: 'synthetic-test-token', deviceId: 'fixture-pc', deviceGuid: 'fixture-guid', deviceName: 'Fixture', claimWaitMs: 60000,
    applicationGenerationId: 'fixture-generation', localWebguiUrl: `http://127.0.0.1:${localPort}`, localSpeechUrl: '' });
  await waitForRelayRuntime(runtime, 'generic header forwarding', () => completed === 2, () => ({ completed }));
  assert.equal(admittedRequests[0]?.method, 'POST');
  assert.equal(headers[0]?.['x-rabiroute-future-contract'], 'v2'); assert.equal(headers[1]?.['x-rabiroute-future-contract'], undefined);
  assert.equal(headers[0]?.['x-rabilink-tunnel-local'], 'fixture-generation'); assert.equal(headers[0]?.['x-rabilink-tunnel-device-id'], 'device-one');
  assert.equal(headers[1]?.['x-rabilink-tunnel-local'], 'fixture-generation'); assert.equal(headers[1]?.['x-rabilink-tunnel-device-id'], '$application');
  assert.equal(principals[0]?.deviceId, 'device-one');
  assert.equal(principals[0]?.authenticatedAt, authenticatedAt, 'queue authentication time is MAC-bound without refreshing it');
  assert.equal(principals[1]?.deviceId, '$application');
  for (const row of headers) { assert.equal(row.authorization, undefined); assert.equal(row.cookie, undefined); assert.equal(row['x-forwarded-for'], undefined); assert.equal(row['x-rabiroute-relay-proxy'], '1'); }
  await runtime.stop();
  assert.equal(validateInternalManagerHop(admittedRequests[0]!, { generation: 'fixture-generation', scope }), null,
    'an admitted request loses its owned transport guard when the Relay runtime stops');
});

test("Relay issues a fresh authenticated main-process hop for each HTTP retry and signs the actual wire target", async t => {
  const proofs: Array<ReturnType<typeof validateInternalManagerHop>> = [];
  let scope = '', claimed = false, completed = false;
  const local = http.createServer((request, response) => {
    if (request.url?.startsWith('/api/future?')) {
      proofs.push(validateInternalManagerHop(request, { generation: 'retry-generation', scope }));
      if (proofs.length === 1) { request.socket.destroy(); return; }
    }
    response.end('{}');
  });
  const localPort = await listen(local); t.after(() => close(local));
  const relay = http.createServer((request, response) => {
    const url = new URL(request.url || '/', 'http://localhost');
    if (url.pathname === '/api/rabilink/events') { openRelayEvents(response); return; }
    if (url.pathname === '/worker/webgui-requests') {
      const requests = claimed ? [] : [{ id: 'retry-hop', publicApiTransport: true, connectionIdentity: { appId: 'fixture-app', deviceId: 'eye' },
        method: 'GET', path: '/api/future?q=测试', headers: { 'x-rabilink-internal-hop': 'forged', 'x-rabiroute-peer-proxy': 'forged' } }];
      claimed = true; response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, requests })); return;
    }
    if (request.method === 'POST' && url.pathname.endsWith('/response')) {
      request.resume(); request.on('end', () => { completed = true; response.writeHead(200).end('{"ok":true}'); }); return;
    }
    response.writeHead(404).end();
  });
  const relayPort = await listen(relay); t.after(() => close(relay));
  scope = createHash('sha256').update(`http://127.0.0.1:${relayPort}\nfixture-token`).digest('hex');
  const runtime = new RabiLinkRelayRuntime({ localRequestAttempts: 2 }); t.after(() => runtime.stop());
  await runtime.sync({ enabled: true, url: `http://127.0.0.1:${relayPort}`, token: 'fixture-token', deviceId: 'pc', deviceGuid: 'pc-guid', deviceName: 'Fixture', claimWaitMs: 60000,
    applicationGenerationId: 'retry-generation', localWebguiUrl: `http://127.0.0.1:${localPort}`, localSpeechUrl: '' });
  await waitForRelayRuntime(runtime, 'fresh authenticated HTTP retry', () => completed, () => ({ completed, proofs: proofs.length }));
  assert.equal(proofs.length, 2);
  assert.equal(proofs.every(value => value?.kind === 'relay' && value.deviceId === 'eye' && value.target === '/api/future?q=%E6%B5%8B%E8%AF%95'), true);
  assert.notEqual(proofs[0]!.nonce, proofs[1]!.nonce);
});

test("account Relay forwards an external model key only to inference over a signed hop", async t => {
  const authorization = "Bearer rrm_" + "a".repeat(32) + "." + "b".repeat(64);
  const modelPath = "/api/model-inference/v1/models";
  const forwarded: Array<{ url: string | undefined; headers: http.IncomingHttpHeaders; signed: boolean; callerIp?: string }> = [];
  const finished = new Map<string, { statusCode: number; bodyBase64: string }>();
  let claimed = false, scope = "";
  const local = http.createServer((req, res) => {
    if (req.url === modelPath || req.url === "/api/model-services/api-management") {
      const hop = validateInternalManagerHop(req, { generation: "model-generation", scope });
      forwarded.push({ url: req.url, headers: req.headers, signed: Boolean(hop), callerIp: hop?.externalModelCallerIp });
    }
    res.writeHead(200, { "content-type": "application/json" }).end('{"models":[]}');
  });
  const localPort = await listen(local); t.after(() => close(local));
  const relay = http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://fixture");
    if (url.pathname === "/api/rabilink/events") { openRelayEvents(res); return; }
    if (url.pathname === "/worker/webgui-requests") {
      const requests = claimed ? [] : [modelPath, "/api/model-services/api-management"].map((path, id) => ({
        id: String(id), path, method: "GET", externalModelAuthorization: authorization,
        externalModelCallerIp: "192.0.2.42", headers: { cookie: "ignored", "x-rabilink-model-caller-ip": "198.51.100.50" }
      }));
      claimed = true;
      res.end(JSON.stringify({ ok: true, requests }));
      return;
    }
    if (req.method === "POST" && url.pathname.endsWith("/response")) {
      const parts: Buffer[] = [];
      req.on("data", part => parts.push(part));
      req.on("end", () => {
        finished.set(url.pathname.split("/").at(-2)!, JSON.parse(Buffer.concat(parts).toString("utf8")));
        res.end('{"ok":true}');
      });
      return;
    }
    res.writeHead(404).end();
  });
  const relayPort = await listen(relay); t.after(() => close(relay));
  const relayUrl = `http://127.0.0.1:${relayPort}`;
  const token = "synthetic-model-host-token";
  scope = createHash("sha256").update(relayUrl + "\n" + token).digest("hex");
  const runtime = new RabiLinkRelayRuntime(); t.after(() => runtime.stop());
  await runtime.sync({ enabled: true, url: relayUrl, token, deviceId: "model-host", deviceGuid: "fixture-guid", deviceName: "Model host",
    claimWaitMs: 60000, accountTunnel: true, applicationGenerationId: "model-generation",
    localWebguiUrl: `http://127.0.0.1:${localPort}`, localSpeechUrl: "" });
  await waitForRelayRuntime(runtime, "external model API", () => finished.size === 2, () => ({ completed: finished.size }));
  assert.equal(forwarded.length, 1);
  assert.equal(forwarded[0].url, modelPath);
  assert.equal(forwarded[0].headers.authorization, authorization);
  assert.equal(forwarded[0].callerIp, "192.0.2.42");
  assert.equal(forwarded[0].headers["x-rabilink-model-caller-ip"], undefined);
  assert.equal(forwarded[0].headers.cookie, undefined);
  assert.equal(forwarded[0].headers[COMPUTER_WEBGUI_HEADER], undefined);
  assert.equal(forwarded[0].signed, true);
  assert.equal(finished.get("0")?.statusCode, 200);
  assert.equal(finished.get("1")?.statusCode, 502);
});

test("Relay rejects retired persona synchronization paths before local fetch", async (t) => {
  const paths = [
    "/api/persona-sync", "/api/persona-sync/", "/api/persona-sync/manifest?roleId=test",
    "/api/other/../persona-sync/files/test", "/api/%70ersona-sync/merge",
    "/api%2fpersona-sync%2fmanifest", "/api/%2570ersona-sync/manifest",
    "/api%252fpersona-sync%252fmanifest", "/api/%2e%2e/api/persona-sync/manifest",
    "/api%5cpersona-sync%5cmanifest", "/api//persona-sync/manifest",
    "/api/persona-sync%3fignored", "/api/persona-sync%23ignored",
    "/API/PERSONA-SYNC/manifest", "/api/%ZZ",
    "/%E6%B5%8B/%252e%252e/api/%2570ersona-sync/manifest"
  ];
  const forwarded: string[] = [];
  const local = http.createServer((request, response) => {
    if (!["/api/events", "/api/speech/events"].includes(request.url || "")) forwarded.push(request.url || "");
    response.end("test response");
  });
  const localPort = await listen(local);
  t.after(() => close(local));
  const completed = new Map<string, Record<string, unknown>>();
  let claimed = false;
  const relay = http.createServer((request, response) => {
    const url = new URL(request.url || "/", "http://127.0.0.1");
    if (url.pathname === "/api/rabilink/events") { openRelayEvents(response); return; }
    if (url.pathname === "/worker/webgui-requests") {
      const requests = claimed ? [] : paths.map((path, index) => ({ id: `retired-${index}`, method: index % 2 ? "POST" : "GET", path }));
      claimed = true;
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ requests }));
      return;
    }
    if (request.method === "POST" && url.pathname.endsWith("/response")) {
      const chunks: Buffer[] = [];
      request.on("data", chunk => chunks.push(Buffer.from(chunk)));
      request.on("end", () => {
        completed.set(url.pathname, JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>);
        response.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
      });
      return;
    }
    response.writeHead(200, { "content-type": "application/json" }).end('{"requests":[]}');
  });
  const relayPort = await listen(relay);
  t.after(() => close(relay));
  const runtime = new RabiLinkRelayRuntime();
  t.after(() => runtime.stop());
  await runtime.sync({ enabled: true, url: `http://127.0.0.1:${relayPort}`, token: "test-only-token",
    deviceId: "test-pc", deviceGuid: "test-guid", deviceName: "Test PC", claimWaitMs: 60000,
    localWebguiUrl: `http://127.0.0.1:${localPort}`, localSpeechUrl: "" });
  await waitForRelayRuntime(runtime, "retired path rejection", () => completed.size === paths.length, () => ({ completed: completed.size }));
  assert.deepEqual(forwarded, []);
  for (const [path, receipt] of completed) {
    assert.equal(receipt.ok, false, path);
    assert.equal(receipt.statusCode, 502, path);
    assert.match(String(receipt.error), /removed|URI malformed/, path);
  }
});

test("global Relay runtime registers the PC and proxies remote WebGUI requests", async (t) => {
  const localWebgui = http.createServer((request, response) => {
    response.writeHead(request.url === "/meta" ? 200 : 404, { "content-type": "application/json" });
    response.end(JSON.stringify({ local: request.url === "/meta" }));
  });
  const localPort = await listen(localWebgui);
  t.after(() => close(localWebgui));

  let claimCount = 0;
  let speechClaimCount = 0;
  let claimedIdentity: Record<string, string> = {};
  let eventCapabilities = "";
  const relayState: { finishedBody?: Record<string, unknown> } = {};
  const relay = http.createServer((request, response) => {
    const url = new URL(request.url || "/", "http://127.0.0.1");
    if (request.method === "GET" && url.pathname === "/api/rabilink/events") {
      eventCapabilities = url.searchParams.get("capabilities") || "";
      openRelayEvents(
        response,
        "event: outbox_receipt\ndata: {\"deliveryId\":\"delivery-a\",\"deviceId\":\"phone-a\",\"state\":\"played\",\"routeProfileId\":\"route-a\"}\n\n"
      );
      return;
    }
    if (request.method === "GET" && url.pathname === "/worker/speech-requests") {
      speechClaimCount += 1;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ ok: true, requests: [] }));
      return;
    }
    if (request.method === "GET" && url.pathname === "/worker/webgui-requests") {
      claimCount += 1;
      if (claimCount === 1) {
        claimedIdentity = {
          token: String(request.headers["x-rabilink-token"] || ""),
          deviceId: url.searchParams.get("deviceId") || "",
          deviceGuid: url.searchParams.get("deviceGuid") || "",
          deviceKind: url.searchParams.get("deviceKind") || "",
          deviceName: url.searchParams.get("deviceName") || "",
          waitMs: url.searchParams.get("waitMs") || "",
          capabilities: url.searchParams.get("capabilities") || "",
          peerUrls: url.searchParams.get("peerUrls") || ""
        };
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({
        ok: true,
        requests: claimCount === 1 ? [{ id: "request-1", method: "GET", path: "/meta" }] : []
      }));
      return;
    }
    if (request.method === "POST" && url.pathname === "/worker/webgui-requests/request-1/response") {
      const chunks: Buffer[] = [];
      request.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      request.on("end", () => {
        relayState.finishedBody = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ ok: true }));
      });
      return;
    }
    response.writeHead(404).end();
  });
  const relayPort = await listen(relay);
  t.after(() => close(relay));

  // The configured speech endpoint may be on another computer. Keep this test isolated.
  const realFetch = globalThis.fetch;
  let configuredSpeechRequests = 0;
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if (String(input).startsWith("https://speech.fixture.invalid/")) {
      configuredSpeechRequests++;
      return new Response("{}", { status: 503 });
    }
    return realFetch(input, init);
  });
  const relayEvents: Array<{ eventType: string; data: Record<string, unknown> }> = [];
  const runtime = new RabiLinkRelayRuntime({ onEvent: (eventType, data) => relayEvents.push({ eventType, data }) });
  t.after(() => runtime.stop());
  runtime.sync({
    enabled: true,
    url: `http://127.0.0.1:${relayPort}`,
    token: "app-token",
    deviceId: "pc-a",
    deviceGuid: "guid-a",
    deviceName: "Test PC",
    claimWaitMs: 60000,
    localWebguiUrl: `http://127.0.0.1:${localPort}`,
    peerUrls: ["http://192.168.1.10:24001"],
    rabiPcVersion: "0.3.19",
    localSpeechUrl: "https://speech.fixture.invalid"
  });

  await waitForRelayRuntime(
    runtime,
    "the initial WebGUI proxy completion",
    () => relayState.finishedBody !== undefined && speechClaimCount > 0,
    () => ({ claimCount, speechClaimCount, relayReceiptReceived: relayState.finishedBody !== undefined })
  );
  const finishedBody = relayState.finishedBody;
  assert.ok(finishedBody);
  assert.ok(configuredSpeechRequests > 0, "Configured remote speech URL was used without blocking WebGUI relay");
  assert.equal(runtime.status().state, "online", JSON.stringify(runtime.status()));
  assert.equal(runtime.status().capabilities?.includes("speech"), false, "A configured address without a speech service must not advertise speech");
  assert.ok(relayEvents.some((event) => event.eventType === "ready"));
  assert.deepEqual(
    relayEvents.find((event) => event.eventType === "outbox_receipt")?.data,
    { deliveryId: "delivery-a", deviceId: "phone-a", state: "played", routeProfileId: "route-a" }
  );
  assert.deepEqual(claimedIdentity, {
    token: "app-token",
    deviceId: "pc-a",
    deviceGuid: "guid-a",
    deviceKind: "pc",
    deviceName: "Test PC",
    waitMs: "0",
    capabilities: "wearable-observation-policy-v1,webgui,video-direct,peer-rpc-v1,peer-tunnel-v1,rabilink-application-access-v1,peer-reverse-lan-v1,persona-reference-v1,rabi-pc-version-0.3.19",
    peerUrls: JSON.stringify(["http://192.168.1.10:24001"])
  });
  assert.equal(eventCapabilities, claimedIdentity.capabilities);
  assert.ok(runtime.status().capabilities?.includes("rabi-pc-version-0.3.19"));
  assert.equal(finishedBody?.deviceId, "pc-a");
  assert.equal(finishedBody?.deviceGuid, "guid-a");
  assert.equal(finishedBody?.statusCode, 200);
  assert.deepEqual(JSON.parse(Buffer.from(String(finishedBody?.bodyBase64), "base64").toString("utf8")), { local: true });

  await runtime.stop();
  assert.equal(runtime.status().state, "disabled");
});

test("global Relay runtime forwards media ranges and Manager SSE events without exposing Relay credentials locally", async (t) => {
  const mediaBody = Buffer.from("part", "utf8");
  const localState: {
    eventHeaders?: http.IncomingHttpHeaders;
    mediaHeaders?: http.IncomingHttpHeaders;
  } = {};
  const localWebgui = http.createServer((request, response) => {
    if (request.method === "GET" && request.url === "/api/events") {
      localState.eventHeaders = request.headers;
      response.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store",
        connection: "keep-alive"
      });
      response.write("event: ready\ndata: {}\n\n");
      response.write(": keepalive\n\n");
      response.write("event: gateway_status\ndata: {\"gatewayId\":\"route-a\",\"running\":true}\n\n");
      response.write("event: route_agent_activity_changed\ndata: {\"routeId\":\"route-a\",\"status\":\"working\"}\n\n");
      response.write("event: route_agent_activity_changed\ndata: {\"routeId\":\"route-a\",\"status\":\"idle\"}\n\n");
      response.write("event: persona_chat_history_changed\ndata: {\"roleId\":\"private-role\",\"workerId\":\"wrong-worker\"}\n\n");
      return;
    }
    if (request.method === "GET" && request.url === "/api/roles/Rabi/plans/plan-a/attachments/video-a") {
      localState.mediaHeaders = request.headers;
      response.writeHead(206, {
        "content-type": "video/mp4",
        "accept-ranges": "bytes",
        "content-range": "bytes 0-3/10"
      });
      response.end(mediaBody);
      return;
    }
    response.writeHead(404).end();
  });
  const localPort = await listen(localWebgui);
  t.after(() => close(localWebgui));

  let claimCount = 0;
  let eventPostCount = 0;
  const activityEvents: Record<string, unknown>[] = [];
  const historyEvents = new Map<string, Record<string, unknown>>();
  const relayState: {
    finishedBody?: Record<string, unknown>;
    eventBody?: Record<string, unknown>;
  } = {};
  const relay = http.createServer((request, response) => {
    const url = new URL(request.url || "/", "http://127.0.0.1");
    if (request.method === "GET" && url.pathname === "/api/rabilink/events") {
      openRelayEvents(response);
      return;
    }
    if (request.method === "GET" && url.pathname === "/worker/webgui-requests") {
      claimCount += 1;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({
        ok: true,
        requests: claimCount === 1 ? [{
          id: "request-range",
          method: "GET",
          path: "/api/roles/Rabi/plans/plan-a/attachments/video-a",
          headers: {
            range: "bytes=0-3",
            "if-range": "media-etag",
            authorization: "Bearer must-not-reach-manager",
            "x-rabilink-token": "must-not-reach-manager"
          }
        }] : []
      }));
      return;
    }
    if (request.method === "POST" && url.pathname === "/worker/webgui-requests/request-range/response") {
      const chunks: Buffer[] = [];
      request.on("data", chunk => chunks.push(Buffer.from(chunk)));
      request.on("end", () => {
        relayState.finishedBody = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ ok: true }));
      });
      return;
    }
    if (request.method === "POST" && url.pathname === "/worker/webgui-events") {
      eventPostCount += 1;
      const chunks: Buffer[] = [];
      request.on("data", chunk => chunks.push(Buffer.from(chunk)));
      request.on("end", () => {
        const event = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
        if (event.eventType === "gateway_status") relayState.eventBody = event;
        else if (String(event.eventType).startsWith("persona_chat_history_")) historyEvents.set(String(event.eventType), event);
        else activityEvents.push(event);
        response.writeHead(202, { "content-type": "application/json" });
        response.end(JSON.stringify({ ok: true }));
      });
      return;
    }
    response.writeHead(404).end();
  });
  const relayPort = await listen(relay);
  t.after(() => close(relay));

  const runtime = new RabiLinkRelayRuntime();
  t.after(() => runtime.stop());
  runtime.sync({
    enabled: true,
    url: `http://127.0.0.1:${relayPort}`,
    token: "relay-app-token",
    deviceId: "pc-range",
    deviceGuid: "guid-range",
    deviceName: "Range PC",
    claimWaitMs: 60000,
    localWebguiUrl: `http://127.0.0.1:${localPort}`,
    localSpeechUrl: ""
  });

  await waitForRelayRuntime(
    runtime,
    "the ranged media completion and Manager event forward",
    () => relayState.finishedBody !== undefined && relayState.eventBody !== undefined && activityEvents.length === 2 && historyEvents.size === 2,
    () => ({
      relayReceiptReceived: relayState.finishedBody !== undefined,
      managerEventReceived: relayState.eventBody !== undefined
    })
  );
  assert.equal(localState.mediaHeaders?.range, "bytes=0-3");
  assert.equal(localState.mediaHeaders?.["if-range"], "media-etag");
  assert.equal(localState.mediaHeaders?.authorization, undefined);
  assert.equal(localState.mediaHeaders?.["x-rabilink-token"], undefined);
  assert.equal(localState.eventHeaders?.authorization, undefined);
  assert.equal(localState.eventHeaders?.["x-rabilink-token"], undefined);
  assert.equal(relayState.finishedBody?.statusCode, 206);
  assert.deepEqual(Buffer.from(String(relayState.finishedBody?.bodyBase64), "base64"), mediaBody);
  assert.deepEqual(relayState.eventBody, {
    streamPath: "/api/events",
    eventType: "gateway_status",
    data: { gatewayId: "route-a", running: true },
    deliveryChannel: 'manager',
    deviceId: "pc-range",
    deviceGuid: "guid-range"
  });
  assert.deepEqual(activityEvents, ["working", "idle"].map(status => ({
    streamPath: "/api/events",
    eventType: "route_agent_activity_changed",
    data: { routeId: "route-a", status, workerId: "pc-range" },
    deliveryChannel: "connection",
    deviceId: "pc-range",
    deviceGuid: "guid-range"
  })));
  assert.deepEqual(historyEvents.get("persona_chat_history_changed"), {
    streamPath: "/api/events",
    eventType: "persona_chat_history_changed",
    data: { roleId: "private-role", workerId: "wrong-worker" },
    deliveryChannel: "manager",
    deviceId: "pc-range",
    deviceGuid: "guid-range"
  });
  assert.deepEqual(historyEvents.get("persona_chat_history_invalidated"), {
    streamPath: "/api/events",
    eventType: "persona_chat_history_invalidated",
    data: { workerId: "pc-range", workerGuid: "guid-range" },
    deliveryChannel: "connection",
    deviceId: "pc-range",
    deviceGuid: "guid-range"
  });
  assert.equal(eventPostCount, 5);
});

test("global Relay runtime hot-forwards supported SSE channels without finite-response self-proxy leaks", async (t) => {
  const localConnections = new Map<string, number>();
  const localWebgui = http.createServer((request, response) => {
    const pathname = new URL(request.url || "/", "http://127.0.0.1").pathname;
    localConnections.set(pathname, (localConnections.get(pathname) || 0) + 1);
    if (request.method === "GET" && ["/api/events", "/api/speech/events"].includes(pathname)) {
      response.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store",
        connection: "keep-alive"
      });
      response.write("event: ready\ndata: {}\n\n");
      if (pathname === "/api/events") {
        response.write("event: gateway_status\ndata: {\"gatewayId\":\"route-hot\",\"running\":true}\n\n");
      } else {
        response.write("event: speech_status\ndata: {\"state\":\"ready\"}\n\n");
      }
      return;
    }
    response.writeHead(404).end();
  });
  const localPort = await listen(localWebgui);
  t.after(() => close(localWebgui));

  let claimCount = 0;
  const relayState: {
    eventBodies: Record<string, unknown>[];
    rejectedBody?: Record<string, unknown>;
  } = { eventBodies: [] };
  const relay = http.createServer((request, response) => {
    const url = new URL(request.url || "/", "http://127.0.0.1");
    if (request.method === "GET" && url.pathname === "/api/rabilink/events") {
      openRelayEvents(response);
      return;
    }
    if (request.method === "GET" && url.pathname === "/worker/webgui-requests") {
      claimCount += 1;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({
        ok: true,
        requests: claimCount === 1 ? [{
          id: "request-invalid-sse-proxy",
          method: "GET",
          path: "/api/speech/events",
          headers: { accept: "text/event-stream" }
        }] : []
      }));
      return;
    }
    if (request.method === "POST" && url.pathname === "/worker/webgui-events") {
      const chunks: Buffer[] = [];
      request.on("data", chunk => chunks.push(Buffer.from(chunk)));
      request.on("end", () => {
        relayState.eventBodies.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>);
        response.writeHead(202, { "content-type": "application/json" });
        response.end(JSON.stringify({ ok: true }));
      });
      return;
    }
    if (request.method === "POST" && url.pathname === "/worker/webgui-requests/request-invalid-sse-proxy/response") {
      const chunks: Buffer[] = [];
      request.on("data", chunk => chunks.push(Buffer.from(chunk)));
      request.on("end", () => {
        relayState.rejectedBody = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ ok: true }));
      });
      return;
    }
    response.writeHead(404).end();
  });
  const relayPort = await listen(relay);
  t.after(() => close(relay));

  const runtime = new RabiLinkRelayRuntime();
  t.after(() => runtime.stop());
  runtime.sync({
    enabled: true,
    url: `http://127.0.0.1:${relayPort}`,
    token: "relay-hot-token",
    deviceId: "pc-hot",
    deviceGuid: "guid-hot",
    deviceName: "Hot PC",
    claimWaitMs: 60000,
    localWebguiUrl: `http://127.0.0.1:${localPort}`,
    localSpeechUrl: ""
  });

  await waitForRelayRuntime(
    runtime,
    "both hot SSE forwards and finite-proxy rejection",
    () => {
      const paths = new Set(relayState.eventBodies.map(body => String(body.streamPath || "")));
      return paths.has("/api/events") && paths.has("/api/speech/events") && relayState.rejectedBody !== undefined;
    },
    () => ({
      streamPaths: relayState.eventBodies.map(body => String(body.streamPath || "")),
      finiteProxyRejected: relayState.rejectedBody !== undefined
    })
  );

  assert.equal(localConnections.get("/api/events"), 1);
  assert.equal(localConnections.get("/api/speech/events"), 1);
  assert.equal(relayState.rejectedBody?.ok, false);
  assert.equal(relayState.rejectedBody?.statusCode, 502);
  assert.match(
    Buffer.from(String(relayState.rejectedBody?.bodyBase64 || ""), "base64").toString("utf8"),
    /SSE event streams must use the Relay event channel/
  );
});

test("global Relay runtime bounds a stuck local GET and retries an uncertain Relay completion", async (t) => {
  let localRequestCount = 0;
  const localWebgui = http.createServer((request, response) => {
    if (request.url !== "/gateways") {
      response.writeHead(404, { "content-type": "application/json" });
      response.end(JSON.stringify({ recovered: false }));
      return;
    }
    localRequestCount += 1;
    if (localRequestCount === 1) return;
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ recovered: true }));
  });
  const localPort = await listen(localWebgui);
  t.after(() => close(localWebgui));

  let claimCount = 0;
  let finishCount = 0;
  const relayState: { finishedBody?: Record<string, unknown> } = {};
  const relay = http.createServer((request, response) => {
    const url = new URL(request.url || "/", "http://127.0.0.1");
    if (request.method === "GET" && url.pathname === "/api/rabilink/events") {
      openRelayEvents(response);
      return;
    }
    if (request.method === "GET" && url.pathname === "/worker/webgui-requests") {
      claimCount += 1;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({
        ok: true,
        requests: claimCount === 1 ? [{ id: "request-retry", method: "GET", path: "/gateways" }] : []
      }));
      return;
    }
    if (request.method === "POST" && url.pathname === "/worker/webgui-requests/request-retry/response") {
      const chunks: Buffer[] = [];
      request.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      request.on("end", () => {
        finishCount += 1;
        relayState.finishedBody = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
        if (finishCount === 1) {
          request.socket.destroy();
          return;
        }
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ ok: true, deduplicated: true }));
      });
      return;
    }
    response.writeHead(404).end();
  });
  const relayPort = await listen(relay);
  t.after(() => close(relay));

  const runtime = new RabiLinkRelayRuntime({
    localRequestTimeoutMs: 100,
    localRequestAttempts: 2,
    relayWriteTimeoutMs: 200,
    relayWriteAttempts: 2
  });
  t.after(() => runtime.stop());
  runtime.sync({
    enabled: true,
    url: `http://127.0.0.1:${relayPort}`,
    token: "app-token",
    deviceId: "pc-a",
    deviceGuid: "guid-a",
    deviceName: "Test PC",
    claimWaitMs: 60000,
    localWebguiUrl: `http://127.0.0.1:${localPort}`,
    localSpeechUrl: ""
  });

  await waitForRelayRuntime(
    runtime,
    "the retried uncertain Relay completion",
    () => finishCount >= 2,
    () => ({ localRequestCount, finishCount, relayReceiptReceived: relayState.finishedBody !== undefined })
  );
  assert.equal(localRequestCount, 2);
  assert.equal(finishCount, 2);
  assert.equal(relayState.finishedBody?.statusCode, 200);
  assert.deepEqual(
    JSON.parse(Buffer.from(String(relayState.finishedBody?.bodyBase64), "base64").toString("utf8")),
    { recovered: true }
  );
});

for (const { asrEnabled, cold } of [{ asrEnabled: true, cold: false }, { asrEnabled: false, cold: true }, { asrEnabled: true, cold: true }]) test(`global Relay runtime ${!asrEnabled ? "refuses ASR before preparing a cold model service" : cold ? "prepares the authorized cold speech engine before forwarding bytes" : "proxies speech without exposing credentials"}`, async (t) => {
  let relayConnections = 0;
  const requestPayload = Buffer.from("fake-multipart-audio", "utf8");
  const wavPayload = Buffer.from("RIFF-test-wave", "utf8");
  const localState: Record<string, unknown> = {};
  const localSpeech = http.createServer((request, response) => {
    if (request.url === "/api/events" || request.url === "/api/speech/events") { openRelayEvents(response); return; }
    if (request.url === "/v1/capabilities") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ providers: { asr: { fixture: { enabled: true } } } })); return;
    }
    const chunks: Buffer[] = [];
    request.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    request.on("end", () => {
      localState.method = request.method;
      localState.url = request.url;
      localState.authorization = request.headers.authorization;
      localState.contentType = request.headers["content-type"];
      localState.body = Buffer.concat(chunks);
      response.writeHead(200, { "content-type": "audio/wav", "x-rabi-provider": "fake-tts" });
      response.end(wavPayload);
    });
  });
  const localSpeechPort = await listen(localSpeech);
  t.after(() => close(localSpeech));

  let speechClaimCount = 0;
  let declaredCapabilities = "";
  const relayState: { finishedBody?: Record<string, unknown> } = {};
  const relay = http.createServer((request, response) => {
    const url = new URL(request.url || "/", "http://127.0.0.1");
    if (request.method === "GET" && url.pathname === "/api/rabilink/events") {
      relayConnections++;
      openRelayEvents(response);
      return;
    }
    if (request.method === "GET" && url.pathname === "/worker/webgui-requests") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ ok: true, requests: [] }));
      return;
    }
    if (request.method === "GET" && url.pathname === "/worker/speech-requests") {
      speechClaimCount += 1;
      declaredCapabilities = url.searchParams.get("capabilities") || "";
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({
        ok: true,
        requests: speechClaimCount === 1 ? [{
          id: "speech-1",
          method: "POST",
          path: "/v1/audio/transcriptions?language=zh",
          headers: {
            authorization: "Bearer must-not-reach-local-service",
            "content-type": "multipart/form-data; boundary=test-boundary"
          },
          bodyBase64: requestPayload.toString("base64")
        }] : []
      }));
      return;
    }
    if (request.method === "POST" && url.pathname === "/worker/speech-requests/speech-1/response") {
      const chunks: Buffer[] = [];
      request.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      request.on("end", () => {
        relayState.finishedBody = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ ok: true }));
      });
      return;
    }
    response.writeHead(404).end();
  });
  const relayPort = await listen(relay);
  t.after(() => close(relay));

  const runtime = new RabiLinkRelayRuntime({ localSpeechRequestTimeoutMs: 1000 });
  t.after(() => runtime.stop());
  let engineReady = !cold;
  const preparations: string[] = [];
  const config = {
    enabled: true,
    modelScope: { asr: asrEnabled },
    url: `http://127.0.0.1:${relayPort}`,
    token: "relay-app-token",
    deviceId: "pc-a",
    deviceGuid: "guid-a",
    deviceName: "Test PC",
    claimWaitMs: 60000,
    localWebguiUrl: `http://127.0.0.1:${localSpeechPort}`,
    localSpeechUrl: () => engineReady ? `http://127.0.0.1:${localSpeechPort}` : "",
    canStartLocalSpeech: () => cold,
    prepareLocalSpeech: async (method: string, pathname: string, assertCurrent: () => void) => {
      assertCurrent();
      preparations.push(method + " " + pathname);
      engineReady = true;
    }
  };
  await runtime.sync(config);

  await waitForRelayRuntime(
    runtime,
    "the independent speech proxy completion",
    () => relayState.finishedBody !== undefined,
    () => ({ declaredCapabilities, localMethod: localState.method, relayReceiptReceived: relayState.finishedBody !== undefined })
  );
  assert.equal(declaredCapabilities, "wearable-observation-policy-v1,webgui,video-direct,peer-rpc-v1,peer-tunnel-v1,rabilink-application-access-v1,peer-reverse-lan-v1,persona-reference-v1,speech" + (asrEnabled && !cold ? ",asr" : ""));
  assert.deepEqual(preparations, asrEnabled ? ["POST /v1/audio/transcriptions?language=zh"] : []);
  if (!asrEnabled) {
    assert.equal(localState.method, undefined);
    assert.equal(relayState.finishedBody?.statusCode, 403);
    return;
  }
  assert.equal(localState.method, "POST");
  assert.equal(localState.url, "/v1/audio/transcriptions?language=zh");
  assert.equal(localState.authorization, undefined);
  assert.equal(localState.contentType, "multipart/form-data; boundary=test-boundary");
  assert.deepEqual(localState.body, requestPayload);
  assert.equal(relayState.finishedBody?.statusCode, 200);
  assert.deepEqual(Buffer.from(String(relayState.finishedBody?.bodyBase64), "base64"), wavPayload);
  await runtime.sync({ ...config, modelScope: { asr: false } });
  assert.equal(runtime.status().state, "online");
  assert.equal(runtime.status().capabilities?.includes("asr"), false);
  assert.equal(relayConnections, 1);
  await runtime.sync(config);
  assert.equal(runtime.status().capabilities?.includes("asr"), !cold);
  assert.equal(relayConnections, 1);
});

test("global Relay runtime sends completed mobile ASR messages to Manager instead of the speech worker", async (t) => {
  const payload = Buffer.from(JSON.stringify({
    recordId: "phone-audio-one",
    text: "手机语音",
    messageAdapterType: "rabilink",
    channelType: "rabilink.mobile_audio",
    routeProfileId: "mobile-main",
    sourceDeviceId: "phone-one"
  }), "utf8");
  const managerState: { messageBody?: Buffer; requestedPaths: string[] } = { requestedPaths: [] };
  const manager = http.createServer((request, response) => {
    managerState.requestedPaths.push(`${request.method || ""} ${request.url || ""}`);
    const chunks: Buffer[] = [];
    request.on("data", chunk => chunks.push(Buffer.from(chunk)));
    request.on("end", () => {
      if (request.method === "POST" && request.url === "/api/speech/messages") {
        managerState.messageBody = Buffer.concat(chunks);
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ code: 0, data: { status: "delivered" } }));
    });
  });
  const managerPort = await listen(manager);
  t.after(() => close(manager));

  let claimCount = 0;
  const relayState: { finishedBody?: Record<string, unknown> } = {};
  const relay = http.createServer((request, response) => {
    const url = new URL(request.url || "/", "http://127.0.0.1");
    if (request.method === "GET" && url.pathname === "/api/rabilink/events") {
      openRelayEvents(response);
      return;
    }
    if (request.method === "GET" && url.pathname === "/worker/webgui-requests") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ ok: true, requests: [] }));
      return;
    }
    if (request.method === "GET" && url.pathname === "/worker/speech-requests") {
      claimCount += 1;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({
        ok: true,
        requests: claimCount === 1 ? [{
          id: "speech-message-1",
          method: "POST",
          path: "/api/speech/messages",
          headers: { "content-type": "application/json" },
          bodyBase64: payload.toString("base64")
        }] : []
      }));
      return;
    }
    if (request.method === "POST" && url.pathname === "/worker/speech-requests/speech-message-1/response") {
      const chunks: Buffer[] = [];
      request.on("data", chunk => chunks.push(Buffer.from(chunk)));
      request.on("end", () => {
        relayState.finishedBody = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ ok: true }));
      });
      return;
    }
    response.writeHead(404).end();
  });
  const relayPort = await listen(relay);
  t.after(() => close(relay));

  const runtime = new RabiLinkRelayRuntime();
  t.after(() => runtime.stop());
  runtime.sync({
    enabled: true,
    url: `http://127.0.0.1:${relayPort}`,
    token: "relay-app-token",
    deviceId: "pc-a",
    deviceGuid: "guid-a",
    deviceName: "Test PC",
    claimWaitMs: 60000,
    localWebguiUrl: `http://127.0.0.1:${managerPort}`,
    localSpeechUrl: "http://127.0.0.1:8781"
  });

  await waitForRelayRuntime(
    runtime,
    "mobile ASR delivery receipt and Manager ingress",
    () => relayState.finishedBody !== undefined && managerState.messageBody !== undefined,
    () => ({
      managerPort,
      relayPort,
      claimCount,
      managerRequestedPaths: [...managerState.requestedPaths],
      managerMessageReceived: managerState.messageBody !== undefined,
      relayReceiptReceived: relayState.finishedBody !== undefined,
      relayReceipt: relayState.finishedBody
    })
  );
  assert.ok(managerState.requestedPaths.includes("POST /api/speech/messages"));
  assert.deepEqual(managerState.messageBody, payload);
  assert.equal(relayState.finishedBody?.statusCode, 200);
});

test("global Relay runtime reports incomplete configuration without making a request", () => {
  const runtime = new RabiLinkRelayRuntime();
  runtime.sync({
    enabled: true,
    url: "",
    token: "",
    deviceId: "pc-a",
    deviceGuid: "guid-a",
    deviceName: "Test PC",
    claimWaitMs: 60000,
    localWebguiUrl: "http://127.0.0.1:24001",
    localSpeechUrl: ""
  });
  assert.equal(runtime.status().state, "incomplete");
});


test("stop aborts active local proxies, suppresses completion writes, and permits restart", async (t) => {
  let slowRequestStarted = false;
  let slowRequestClosed = false;
  const localWebgui = http.createServer((request, response) => {
    if (request.url === "/slow") {
      slowRequestStarted = true;
      response.once("close", () => { slowRequestClosed = true; });
      return;
    }
    if (request.url === "/fast") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ restarted: true }));
      return;
    }
    response.writeHead(404).end();
  });
  const localPort = await listen(localWebgui);
  t.after(() => close(localWebgui));

  let phase: "stopping" | "restarted" = "stopping";
  let slowClaimed = false;
  let fastClaimed = false;
  const completionIds: string[] = [];
  const relay = http.createServer((request, response) => {
    const url = new URL(request.url || "/", "http://127.0.0.1");
    if (request.method === "GET" && url.pathname === "/api/rabilink/events") {
      openRelayEvents(response);
      return;
    }
    if (request.method === "GET" && url.pathname === "/worker/webgui-requests") {
      let requests: Array<{ id: string; method: string; path: string }> = [];
      if (phase === "stopping" && !slowClaimed) {
        slowClaimed = true;
        requests = [{ id: "request-stop", method: "GET", path: "/slow" }];
      } else if (phase === "restarted" && !fastClaimed) {
        fastClaimed = true;
        requests = [{ id: "request-restart", method: "GET", path: "/fast" }];
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ ok: true, requests }));
      return;
    }
    const completion = /^\/worker\/webgui-requests\/([^/]+)\/response$/.exec(url.pathname);
    if (request.method === "POST" && completion) {
      completionIds.push(decodeURIComponent(completion[1]));
      request.resume();
      request.on("end", () => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ ok: true }));
      });
      return;
    }
    response.writeHead(404).end();
  });
  const relayPort = await listen(relay);
  t.after(() => close(relay));

  const runtime = new RabiLinkRelayRuntime({ localRequestTimeoutMs: 10_000 });
  t.after(() => runtime.stop());
  const config = {
    enabled: true,
    url: `http://127.0.0.1:${relayPort}`,
    token: "relay-app-token",
    deviceId: "pc-stop",
    deviceGuid: "guid-stop",
    deviceName: "Stop PC",
    claimWaitMs: 60_000,
    localWebguiUrl: `http://127.0.0.1:${localPort}`,
    localSpeechUrl: ""
  };
  await runtime.sync(config);
  await waitForRelayRuntime(
    runtime,
    "the initial slow local proxy request",
    () => slowRequestStarted,
    () => ({ slowRequestStarted, slowClaimed, completionIds: [...completionIds] })
  );

  const firstStop = runtime.stop();
  const queuedSync = runtime.sync(config);
  const secondStop = runtime.stop();
  // Production instrumentation may wrap the returned Promise; both callers must
  // still observe the same completed stop and suppress the in-flight response.
  await Promise.all([firstStop, secondStop, queuedSync]);
  assert.equal(runtime.status().state, "disabled");
  await waitForRelayRuntime(
    runtime,
    "the aborted slow local proxy socket to close",
    () => slowRequestClosed,
    () => ({ slowRequestStarted, slowRequestClosed, completionIds: [...completionIds] })
  );
  assert.equal(completionIds.length, 0);

  phase = "restarted";
  await runtime.sync(config);
  await waitForRelayRuntime(
    runtime,
    "the restarted proxy completion and online Relay state",
    () => completionIds.includes("request-restart") && runtime.status().state === "online",
    () => ({ phase, fastClaimed, completionIds: [...completionIds] })
  );
  assert.equal(completionIds.includes("request-stop"), false);
  assert.equal(runtime.status().state, "online");
  await runtime.stop();
});

test("WebGUI drain retries inside the same generation and returns to online", async (t) => {
  let claimCount = 0;
  const statuses: Array<ReturnType<RabiLinkRelayRuntime["status"]>> = [];
  const relay = http.createServer((request, response) => {
    const url = new URL(request.url || "/", "http://127.0.0.1");
    if (request.method === "GET" && url.pathname === "/api/rabilink/events") {
      openRelayEvents(response);
      return;
    }
    if (request.method === "GET" && url.pathname === "/worker/speech-requests") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ ok: true, requests: [] }));
      return;
    }
    if (request.method === "GET" && url.pathname === "/worker/webgui-requests") {
      claimCount += 1;
      if (claimCount === 1) {
        request.socket.destroy();
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ ok: true, requests: [] }));
      return;
    }
    response.writeHead(404).end();
  });
  const relayPort = await listen(relay);
  t.after(() => close(relay));

  const runtime = new RabiLinkRelayRuntime({
    channelRetryDelayMs: 20,
    onStatus: status => statuses.push(status)
  });
  t.after(() => runtime.stop());
  await runtime.sync({
    enabled: true,
    url: `http://127.0.0.1:${relayPort}`,
    token: "relay-app-token",
    deviceId: "pc-webgui-retry",
    deviceGuid: "guid-webgui-retry",
    deviceName: "WebGUI Retry PC",
    claimWaitMs: 60_000,
    localWebguiUrl: `http://127.0.0.1:${relayPort}`,
    localSpeechUrl: ""
  });

  await waitForRelayRuntime(
    runtime,
    "WebGUI drain recovery",
    () => claimCount >= 2 && runtime.status().state === "online",
    () => ({ claimCount, statuses })
  );
  assert.ok(statuses.some(status => status.state === "error" && /WebGUI.*fetch failed/.test(status.message)));
  assert.equal(runtime.status().error, undefined);
});

test("speech drain retries inside the same generation and returns to online", async (t) => {
  let speechClaimCount = 0;
  const statuses: Array<ReturnType<RabiLinkRelayRuntime["status"]>> = [];
  const relay = http.createServer((request, response) => {
    const url = new URL(request.url || "/", "http://127.0.0.1");
    if (request.method === "GET" && url.pathname === "/api/rabilink/events") {
      openRelayEvents(response);
      return;
    }
    if (request.method === "GET" && url.pathname === "/worker/webgui-requests") {
      return;
    }
    if (request.method === "GET" && url.pathname === "/worker/speech-requests") {
      speechClaimCount += 1;
      if (speechClaimCount === 1) {
        request.socket.destroy();
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ ok: true, requests: [] }));
      return;
    }
    response.writeHead(404).end();
  });
  const relayPort = await listen(relay);
  t.after(() => close(relay));

  const runtime = new RabiLinkRelayRuntime({
    channelRetryDelayMs: 20,
    onStatus: status => statuses.push(status)
  });
  t.after(() => runtime.stop());
  await runtime.sync({
    enabled: true,
    url: `http://127.0.0.1:${relayPort}`,
    token: "relay-app-token",
    deviceId: "pc-speech-retry",
    deviceGuid: "guid-speech-retry",
    deviceName: "Speech Retry PC",
    claimWaitMs: 60_000,
    localWebguiUrl: `http://127.0.0.1:${relayPort}`,
    localSpeechUrl: "http://127.0.0.1:8781"
  });

  await waitForRelayRuntime(
    runtime,
    "speech drain recovery",
    () => speechClaimCount >= 2
      && statuses.some(status => status.state === "error" && /语音.*fetch failed/.test(status.message))
      && statuses.at(-1)?.state === "online",
    () => ({ speechClaimCount, statuses })
  );
  assert.equal(runtime.status().error, undefined);
  await runtime.stop();
});

test("stop cancels a pending channel retry without cross-generation relaunch", async (t) => {
  let claimCount = 0;
  const relay = http.createServer((request, response) => {
    const url = new URL(request.url || "/", "http://127.0.0.1");
    if (request.method === "GET" && url.pathname === "/api/rabilink/events") {
      openRelayEvents(response);
      return;
    }
    if (request.method === "GET" && url.pathname === "/worker/webgui-requests") {
      claimCount += 1;
      request.socket.destroy();
      return;
    }
    response.writeHead(404).end();
  });
  const relayPort = await listen(relay);
  t.after(() => close(relay));

  const runtime = new RabiLinkRelayRuntime({ channelRetryDelayMs: 100 });
  t.after(() => runtime.stop());
  await runtime.sync({
    enabled: true,
    url: `http://127.0.0.1:${relayPort}`,
    token: "relay-app-token",
    deviceId: "pc-stop-retry",
    deviceGuid: "guid-stop-retry",
    deviceName: "Stop Retry PC",
    claimWaitMs: 60_000,
    localWebguiUrl: `http://127.0.0.1:${relayPort}`,
    localSpeechUrl: ""
  });
  await waitForRelayRuntime(
    runtime,
    "the first diagnosable WebGUI drain error",
    () => claimCount === 1
      && runtime.status().state === "error"
      && /WebGUI/.test(runtime.status().message),
    () => ({ claimCount, relayStatus: runtime.status() })
  );

  await runtime.stop();
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal(claimCount, 1);
  assert.equal(runtime.status().state, "disabled");
});

test("global Relay runtime preserves route mutation fencing and committed receipts", async (t) => {
  const operationId = "relay-runtime-route-mutation-1";
  const expectedContentHash = "a".repeat(64);
  const committedContentHash = "b".repeat(64);
  const localState: Record<string, unknown> = {};
  const localWebgui = http.createServer((request, response) => {
    if (request.method !== "POST" || request.url !== "/gateways") {
      response.writeHead(404).end();
      return;
    }
    localState.operationId = request.headers["idempotency-key"];
    localState.expectedContentHash = request.headers["if-match"];
    localState.privateDiagnostic = request.headers["x-private-diagnostic"];
    const chunks: Buffer[] = [];
    request.on("data", chunk => chunks.push(Buffer.from(chunk)));
    request.on("end", () => {
      localState.body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      response.writeHead(200, {
        "content-type": "application/json",
        "idempotency-key": operationId,
        etag: `"${committedContentHash}"`
      });
      response.end(JSON.stringify({
        code: 0,
        receipt: { state: "committed", operationId, routeConfigHash: committedContentHash },
        routeCatalog: { contentHash: committedContentHash, routeConfigHash: committedContentHash, revision: 2 }
      }));
    });
  });
  const localPort = await listen(localWebgui);
  t.after(() => close(localWebgui));

  let claims = 0;
  const relayState: { finishedBody?: Record<string, unknown> } = {};
  const relay = http.createServer((request, response) => {
    const url = new URL(request.url || "/", "http://127.0.0.1");
    if (request.method === "GET" && url.pathname === "/api/rabilink/events") {
      openRelayEvents(response);
      return;
    }
    if (request.method === "GET" && url.pathname === "/worker/webgui-requests") {
      claims += 1;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({
        ok: true,
        requests: claims === 1 ? [{
          id: "request-route-mutation",
          method: "POST",
          path: "/gateways",
          headers: {
            "content-type": "application/json",
            "idempotency-key": operationId,
            "if-match": expectedContentHash,
            "x-private-diagnostic": "must-not-forward"
          },
          bodyBase64: Buffer.from(JSON.stringify({ gateways: [] }), "utf8").toString("base64")
        }] : []
      }));
      return;
    }
    if (request.method === "POST" && url.pathname === "/worker/webgui-requests/request-route-mutation/response") {
      const chunks: Buffer[] = [];
      request.on("data", chunk => chunks.push(Buffer.from(chunk)));
      request.on("end", () => {
        relayState.finishedBody = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ ok: true }));
      });
      return;
    }
    response.writeHead(404).end();
  });
  const relayPort = await listen(relay);
  t.after(() => close(relay));

  const runtime = new RabiLinkRelayRuntime();
  t.after(() => runtime.stop());
  runtime.sync({
    enabled: true,
    url: `http://127.0.0.1:${relayPort}`,
    token: "app-token",
    deviceId: "pc-a",
    deviceGuid: "guid-a",
    deviceName: "Test PC",
    claimWaitMs: 60_000,
    localWebguiUrl: `http://127.0.0.1:${localPort}`,
    localSpeechUrl: ""
  });

  await waitForRelayRuntime(
    runtime,
    "route mutation proxy completion",
    () => relayState.finishedBody !== undefined,
    () => ({ claims, localState, finished: Boolean(relayState.finishedBody) })
  );
  assert.equal(localState.operationId, operationId);
  assert.equal(localState.expectedContentHash, expectedContentHash);
  assert.deepEqual(localState.body, { gateways: [] });
  const finished = relayState.finishedBody!;
  const responseBody = JSON.parse(Buffer.from(String(finished.bodyBase64), "base64").toString("utf8"));
  assert.equal(responseBody.receipt.operationId, operationId, "route mutations must not be compacted into a receipt-less success body");
  assert.equal((finished.headers as Record<string, string>)["idempotency-key"], operationId);
  assert.equal((finished.headers as Record<string, string>).etag, `"${committedContentHash}"`);
  assert.equal(localState.privateDiagnostic, undefined);
  await runtime.stop();
});

for (const channel of ["webgui", "speech"] as const) {
  test(`Relay coalesces ${channel} availability received before an empty claim returns`, { timeout: 10_000 }, async (t) => {
    const availability = `${channel}_available`;
    let stream: http.ServerResponse | undefined;
    let emptyClaim: http.ServerResponse | undefined;
    let claims = 0;
    let notifications = 0;
    let overlappingClaim = false;
    let drained = false;
    const relay = http.createServer((request, response) => {
      const route = new URL(request.url || "/", "http://fixture").pathname;
      if (route === "/api/rabilink/events") {
        stream = response;
        openRelayEvents(response);
      } else if (route === `/worker/${channel}-requests`) {
        if (++claims === 1) emptyClaim = response;
        else {
          if (!emptyClaim?.writableEnded) overlappingClaim = true;
          response.end('{"requests":[]}');
        }
      } else if (route === "/worker/webgui-requests" || route === "/worker/speech-requests") {
        response.end('{"requests":[]}');
      } else response.writeHead(404).end();
    });
    const relayPort = await listen(relay);
    const runtime = new RabiLinkRelayRuntime({
      onEvent: (type) => { if (type === availability) notifications++; },
      onStatus: (status) => { if (claims >= 2 && status.state === "online") drained = true; }
    });
    t.after(async () => { await runtime.stop(); await close(relay); });
    const url = `http://127.0.0.1:${relayPort}`;
    await runtime.sync({ enabled: true, url, token: randomUUID(), deviceId: "fixture-pc", deviceGuid: "fixture-guid",
      deviceName: "Fixture", claimWaitMs: 0, localWebguiUrl: url, localSpeechUrl: "" });
    await waitForRelayRuntime(runtime, "old empty snapshot", () => !!emptyClaim && !!stream, () => ({ claims }));
    stream!.write(`event: ${availability}\ndata: {}\n\n`.repeat(3));
    await waitForRelayRuntime(runtime, "availability delivery", () => notifications === 3, () => ({ notifications }));
    assert.equal(claims, 1);
    emptyClaim!.end('{"requests":[]}');
    await waitForRelayRuntime(runtime, "coalesced follow-up claim", () => drained, () => ({ claims, notifications }), 2_500);
    assert.equal(overlappingClaim, false);
    assert.equal(claims, 2);
  });
}


test("owner SSE republishes actual speech and ASR recovery and loss without idle polling", async (t) => {
  let serviceRunning = false;
  let available = false;
  let probes = 0;
  let fetchStarts = 0;
  let stopping = false;
  let lateFetchStarts = 0;
  let holdProbe = false;
  let heldProbe: http.ServerResponse | undefined;
  let probeAborted = false;
  let heldProbes = 0;
  let activeProbes = 0;
  let maximumActiveProbes = 0;
  let speechSubscriptions = 0;
  let failSpeechForward = false;
  let failedSpeechForwards = 0;
  const speechStreams = new Set<http.ServerResponse>();
  const nativeFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.pathname === "/v1/capabilities") {
      fetchStarts++;
      if (stopping) lateFetchStarts++;
    }
    return nativeFetch(input, init);
  });
  const advertisements: boolean[] = [];
  const observedAsr: boolean[] = [];
  const local = http.createServer((request, response) => {
    if (request.url === "/api/events") { openRelayEvents(response); return; }
    if (request.url === "/api/speech/events") {
      if (!serviceRunning) { response.writeHead(503).end(); return; }
      speechSubscriptions++;
      speechStreams.add(response); response.once("close", () => speechStreams.delete(response));
      openRelayEvents(response); return;
    }
    if (request.url === "/v1/capabilities") {
      probes += 1;
      activeProbes++; maximumActiveProbes = Math.max(maximumActiveProbes, activeProbes);
      response.once("close", () => { activeProbes--; });
      if (holdProbe) {
        heldProbes++;
        heldProbe = response;
        response.once("close", () => { probeAborted = !response.writableEnded; });
        return;
      }
      if (!serviceRunning) { response.writeHead(503).end(); return; }
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ providers: { asr: { local: { enabled: available } } } }));
    } else response.writeHead(404).end();
  });
  const localPort = await listen(local);
  t.after(() => close(local));
  const relay = http.createServer((request, response) => {
    const url = new URL(request.url || "/", "http://localhost");
    if (url.pathname === "/api/rabilink/events") { openRelayEvents(response); return; }
    if (url.pathname === "/worker/speech-requests") {
      advertisements.push((url.searchParams.get("capabilities") || "").split(",").includes("asr"));
    }
    if (url.pathname === "/worker/webgui-events" && failSpeechForward) {
      request.resume();
      failedSpeechForwards++;
      response.writeHead(503).end();
      return;
    }
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ requests: [] }));
  });
  const relayPort = await listen(relay);
  t.after(() => close(relay));
  const runtime = new RabiLinkRelayRuntime({ channelRetryDelayMs: 10, relayWriteAttempts: 1,
    onStatus: status => { observedAsr.push(status.capabilities?.includes("asr") === true); }
  });
  t.after(() => runtime.stop());
  await runtime.sync({ enabled: true, url: `http://127.0.0.1:${relayPort}`, token: "test",
    deviceId: "pc", deviceGuid: "guid", deviceName: "PC", claimWaitMs: 0,
    localWebguiUrl: `http://127.0.0.1:${localPort}`,
    localSpeechUrl: `http://127.0.0.1:${localPort}` });
  const details = () => ({ advertisements, probes, fetchStarts, lateFetchStarts, heldProbes, probeAborted, maximumActiveProbes });
  await waitForRelayRuntime(runtime, "initial unavailable ASR", () => advertisements.length > 0, details);
  assert.equal(advertisements[0], false);
  assert.equal(runtime.status().capabilities?.includes("speech"), false);
  serviceRunning = true;
  await waitForRelayRuntime(runtime, "speech owner reconnect without ASR", () => runtime.status().capabilities?.includes("speech") === true && speechStreams.size > 0, details);
  assert.equal(runtime.status().capabilities?.includes("asr"), false);
  available = true;
  for (const stream of speechStreams) stream.write("event: capabilities_changed\ndata: {}\n\n");
  await waitForRelayRuntime(runtime, "idle ASR recovery", () => advertisements.includes(true), details);
  assert.equal(runtime.status().capabilities?.includes("speech"), true);
  const subscriptionsBeforeFailure = speechSubscriptions;
  const statusesBeforeFailure = observedAsr.length;
  failSpeechForward = true;
  for (const stream of speechStreams) stream.write("event: telemetry\ndata: {}\n\n");
  await waitForRelayRuntime(runtime, "reconnected source after Relay event write failure",
    () => failedSpeechForwards > 0 && speechSubscriptions > subscriptionsBeforeFailure,
    () => ({ failedSpeechForwards, speechSubscriptions }));
  failSpeechForward = false;
  assert.equal(observedAsr.slice(statusesBeforeFailure).includes(false), false,
    "a failed Relay event write is not a loss of local ASR");
  assert.equal(runtime.status().capabilities?.includes("asr"), true);
  serviceRunning = false;
  available = false;
  for (const stream of speechStreams) stream.end();
  await waitForRelayRuntime(runtime, "ASR loss", () => advertisements.length >= 3 && advertisements.at(-1) === false, details);
  assert.equal(runtime.status().capabilities?.includes("speech"), false);
  const claims = advertisements.length;
  const idleProbes = probes;
  await new Promise(resolve => setTimeout(resolve, 160));
  assert.equal(advertisements.length, claims, "unchanged capabilities do not poll Relay queues");
  assert.equal(probes, idleProbes, "known-offline retries reconnect SSE instead of polling capabilities");
  serviceRunning = true; available = true;
  await waitForRelayRuntime(runtime, "speech owner recovery", () => runtime.status().capabilities?.includes("asr") === true && speechStreams.size > 0, details);
  const quietProbes = probes;
  for (const stream of speechStreams) stream.write("event: microphone_level\ndata: {}\n\nevent: records_changed\ndata: {}\n\n");
  await new Promise(resolve => setTimeout(resolve, 160));
  assert.equal(probes, quietProbes, "telemetry and idle time do not refresh provider state");
  // A request dispatched before abort may still arrive at the HTTP fixture.
  // Stop at an acknowledged in-flight probe, not an arbitrary network boundary.
  holdProbe = true;
  for (const stream of speechStreams) stream.write("event: capabilities_changed\ndata: {}\n\n");
  await waitForRelayRuntime(runtime, "acknowledged in-flight capability probe", () => heldProbe !== undefined, details);
  assert.equal(heldProbes, 1);
  assert.equal(maximumActiveProbes, 1, "owner probes remain single-flight");
  assert.equal(fetchStarts, probes, "all dispatched probes have reached the fixture before stop");
  stopping = true;
  const stoppedFetchStarts = fetchStarts;
  await runtime.stop();
  const stoppedProbes = probes;
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(probeAborted, true, "stop aborts the acknowledged in-flight capability response");
  assert.equal(heldProbes, 1, "no successor probe reaches the fixture");
  assert.equal(lateFetchStarts, 0, "stop never initiates another capability fetch");
  assert.equal(fetchStarts, stoppedFetchStarts, "stop does not restart capability discovery");
  assert.equal(probes, stoppedProbes, "stop cancels capability discovery");
});

for (const kind of ["webgui", "speech", "history"] as const) {
  test(`Relay keeps the original ${kind} result when all response writes fail`, { timeout: 10000 }, async t => {
    const channel = kind === "speech" ? "speech" : "webgui";
    const queue = "/worker/" + channel + "-requests";
    const path = kind === "history" ? "/api/roles/fixture/message-endpoint-history?budgetMs=2000"
      : kind === "speech" ? "/messages" : "/meta";
    const writes: string[] = [];
    let localCalls = 0, claims = 0, recovered = false;
    const local = http.createServer((req, res) => {
      if (!req.url?.startsWith(path.split("?")[0] === "/messages" ? "/api/speech/messages" : path.split("?")[0])) {
        res.writeHead(404).end(); return;
      }
      localCalls++;
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"fixture":true}');
    });
    const localPort = await listen(local);
    const relay = http.createServer(async (req, res) => {
      const route = new URL(req.url || "/", "http://fixture").pathname;
      if (route === "/api/rabilink/events") { openRelayEvents(res); return; }
      if (route === queue) {
        const id = ++claims === 1 ? "first" : "next";
        const requests = claims <= 2 ? [{ id, path, method: kind === "speech" ? "POST" : "GET",
          publicApiTransport: kind === "history", remainingBudgetMs: 2000,
          connectionIdentity: { appId: "fixture-app", deviceId: "fixture-pc" } }] : [];
        res.end(JSON.stringify({ requests })); return;
      }
      if (route === queue + "/first/response" || route === queue + "/next/response") {
        let body = "";
        for await (const chunk of req) body += chunk;
        if (route.endsWith("/first/response")) {
          writes.push(body);
          res.writeHead(503).end("{}");
        } else {
          recovered = JSON.parse(body).statusCode === 200;
          res.end('{"ok":true}');
        }
        return;
      }
      if (route.endsWith("-requests")) res.end('{"requests":[]}');
      else res.writeHead(404).end();
    });
    const relayPort = await listen(relay);
    const runtime = new RabiLinkRelayRuntime({ relayWriteAttempts: 4, channelRetryDelayMs: 15 });
    t.after(async () => { await runtime.stop(); await close(relay); await close(local); });
    await runtime.sync({ enabled: true, url: "http://127.0.0.1:" + relayPort, token: randomUUID(),
      deviceId: "fixture-pc", deviceGuid: "fixture-guid", deviceName: "Fixture", claimWaitMs: 0,
      localWebguiUrl: "http://127.0.0.1:" + localPort, localSpeechUrl: "", applicationGenerationId: "fixture-generation" });
    await waitForRelayRuntime(runtime, "next claim processed", () => recovered && writes.length >= (kind === "history" ? 1 : 4), () => ({ localCalls, claims, count: writes.length }));
    assert.deepEqual(writes.map(body => JSON.parse(body).statusCode), Array(kind === "history" ? 1 : 4).fill(200));
    assert.equal(new Set(writes).size, 1);
    assert.equal(localCalls, 2);
  });
}

for (const scenario of ["webgui", "speech", "duplicate", "stop", "write", "nonReplayable"] as const) {
  test(`Relay receipt isolation: ${scenario}`, { timeout: 10000 }, async t => {
    const speech = scenario === "speech";
    const channel = speech ? "speech" : "webgui";
    const queue = "/worker/" + channel + "-requests";
    let stream: http.ServerResponse | undefined;
    let held: http.ServerResponse | undefined;
    const calls: string[] = [];
    const receipts: string[] = [];
    const ids = scenario === "duplicate" ? ["first", "first", "next"] : ["first"];
    const serial = scenario === "write" || scenario === "nonReplayable";
    if (serial) ids.push("next");
    let claims = 0;
    let delivered = false;
    const local = http.createServer((req, res) => {
      if (req.url !== (speech ? "/api/speech/messages" : "/meta")) {
        res.writeHead(404).end(); return;
      }
      calls.push(req.method || "");
      res.writeHead(calls.length === 1 ? 409 : 200);
      res.end('{"fixture":true}');
    });
    const localPort = await listen(local);
    const relay = http.createServer(async (req, res) => {
      const route = new URL(req.url || "/", "http://fixture").pathname;
      if (route === "/api/rabilink/events") { stream = res; openRelayEvents(res); return; }
      if (route === queue) {
        claims++;
        const id = ids.shift();
        const requests = id ? [{ id, path: speech ? "/messages" : "/meta",
          method: scenario === "write" && id === "first" ? "POST" : "GET",
          nonReplayable: scenario === "nonReplayable" }] : [];
        res.end(JSON.stringify({ requests })); return;
      }
      if (route === queue + "/first/response" || route === queue + "/next/response") {
        let body = "";
        for await (const chunk of req) body += chunk;
        if (route.endsWith("/first/response")) {
          receipts.push(body);
          if (receipts.length === 1) res.writeHead(503).end("{}");
          else { held = res; res.writeHead(200); res.write("{"); }
        } else {
          delivered = JSON.parse(body).statusCode === 200;
          res.end('{"ok":true}');
        }
        return;
      }
      if (route.endsWith("-requests")) res.end('{"requests":[]}');
      else res.writeHead(404).end();
    });
    const relayPort = await listen(relay);
    const runtime = new RabiLinkRelayRuntime();
    t.after(async () => { await runtime.stop(); await close(relay); await close(local); });
    await runtime.sync({ enabled: true, url: "http://127.0.0.1:" + relayPort, token: randomUUID(),
      deviceId: "fixture-pc", deviceGuid: "fixture-guid", deviceName: "Fixture", claimWaitMs: 0,
      localWebguiUrl: "http://127.0.0.1:" + localPort, localSpeechUrl: "", applicationGenerationId: "fixture-generation" });
    const diag = () => ({ claims, calls, receipts: receipts.length, delivered });
    await waitForRelayRuntime(runtime, "second ACK pending", () => !!held && (serial || claims >= 2), diag, 3000);
    assert.equal(calls.length, 1);
    const times = runtime.status().channelTimes![channel];
    assert.ok(times.claimStartedAt && times.claimedAt && times.localStartedAt && times.localFinishedAt);
    assert.ok(times.receiptRetryAt);
    assert.equal(times.receiptReturnedAt, undefined);
    assert.equal(times.notificationAt, undefined);
    assert.ok(Object.values(times).every(value => Number.isSafeInteger(value)));
    times.claimedAt = -1;
    assert.notEqual(runtime.status().channelTimes![channel].claimedAt, -1);
    assert.equal(JSON.parse(receipts[0]).statusCode, 409);
    assert.equal(receipts[0], receipts[1]);
    if (scenario === "stop") {
      await runtime.stop();
      assert.equal(runtime.status().channelTimes, undefined);
      assert.equal(receipts.length, 2);
      assert.equal(claims, 2);
      return;
    }
    if (serial || scenario === "duplicate") {
      assert.equal(claims, serial ? 1 : 2);
      held!.end("}");
    } else {
      ids.push("next");
      stream!.write("event: " + channel + "_available\ndata: {}\n\n");
    }
    await waitForRelayRuntime(runtime, "next response", () => delivered, diag, 2500);
    await waitForRelayRuntime(runtime, "new receipt returned", () => !!runtime.status().channelTimes![channel].receiptReturnedAt, diag);
    if (!held!.writableEnded) {
      assert.ok(runtime.status().channelTimes![channel].notificationAt);
      assert.ok(runtime.status().channelTimes![channel].emptyAt);
      held!.end("}");
    }
    assert.deepEqual(calls, [scenario === "write" ? "POST" : "GET", "GET"]);
    assert.equal(receipts.length, 2);
  });
}

test("Relay stage times distinguish a lost claim from an idle channel", async t => {
  let stream: http.ServerResponse | undefined;
  let claims = 0;
  const relay = http.createServer((req, res) => {
    const path = new URL(req.url || "/", "http://fixture").pathname;
    if (path === "/api/rabilink/events") { stream = res; openRelayEvents(res); return; }
    if (path === "/worker/webgui-requests" && ++claims === 2) { req.socket.destroy(); return; }
    if (path.endsWith("-requests")) res.end('{"requests":[]}');
    else res.writeHead(404).end();
  });
  const port = await listen(relay);
  const runtime = new RabiLinkRelayRuntime();
  t.after(async () => { await runtime.stop(); await close(relay); });
  await runtime.sync({ enabled: true, url: "http://127.0.0.1:" + port, token: randomUUID(),
    deviceId: "fixture-pc", deviceGuid: "fixture-guid", deviceName: "Fixture", claimWaitMs: 0,
    localWebguiUrl: "http://127.0.0.1:" + port, localSpeechUrl: "" });
  const snapshot = () => runtime.status().channelTimes?.webgui;
  await waitForRelayRuntime(runtime, "idle claim", () => !!snapshot()?.emptyAt, () => ({ claims }));
  assert.equal(snapshot()?.notificationAt, undefined);
  stream!.write("event: webgui_available\ndata: {}\n\n");
  await waitForRelayRuntime(runtime, "claim failed", () => !!snapshot()?.claimFailedAt, () => ({ claims }));
  const times = snapshot()!;
  assert.ok(times.notificationAt! <= times.claimStartedAt! && times.claimStartedAt! <= times.claimFailedAt!);
  assert.equal(times.claimedAt, undefined);
  assert.equal(times.localStartedAt, undefined);
  assert.equal(times.receiptReturnedAt, undefined);
  assert.equal(runtime.status().channelTimes?.speech.notificationAt, undefined);
});
