import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { WebSocket, WebSocketServer } from "ws";
import { RabiLinkHostAccount } from "./rabiLinkHostAccount.js";
import { isWebguiLanAccountRequestAuthorized } from "./webguiLanAccess.js";
import { LanAgentAuthority } from "./lanAgentAuthority.js";
import { evaluateLanAgentRequest } from "./lanAgentRequestAccess.js";
import { fetchAccountHost } from "./rabiLinkHostAccountProxy.js";
import { readRabiLinkHome } from "./rabiLinkHome.js";
import { RabiLinkRelayRuntime } from "./rabiLinkRelayRuntime.js";
import { validateInternalManagerHop } from "../shared/internalManagerHop.js";
import { ACCOUNT_OFFER_PATH, RabiLinkAccountTunnel } from "./rabiLinkAccountTunnel.js";
import { discoverRabiPeers } from "../rabiPeerDiscovery.js";
import { PEER_PROXY_TRANSPORT_HEADER, proxyTunnelUpgrade } from "../peerTunnel/http.js";
import { PeerTunnelRuntime } from "../peerTunnel/runtime.js";
import { createPeerProxyHttpOperations } from "../peerTunnel/apiProxyHttpOperations.js";
import { ManagerPluginRouteRegistry } from "./managerPluginRouteRegistry.js";
import { listenForFixtureFetch } from "./nativeHttpTestClient.js";
import { configureTimeouts, readTimeoutOverrides } from "../shared/timeoutSettings.js";
import { TunnelDenied } from "../peerTunnel/security.js";

const pairingHash = (value: string) => createHash("sha256").update(value).digest("hex");

test("account-only hosts join automatically, call a legacy PC, and isolate other accounts", { timeout: 30000 }, async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), "rabi-host-accounts-"));
  const lanAgentAuthority = new LanAgentAuthority({ statePath: path.join(root, "lan-agent-authority.json") });
  const enrolledAgent = lanAgentAuthority.enroll(lanAgentAuthority.issueBootstrapTicket().ticket, "fixture-account-agent");
  const agentAdmission: string[] = [];
  const child = spawn(process.execPath, [path.resolve("scripts/rabilink-relay-server.mjs")], {
    env: { ...process.env, HOST: "127.0.0.1", PORT: "0", RABILINK_RELAY_DATA_DIR: root }, stdio: ["ignore", "pipe", "ignore"]
  });
  const stop: Array<() => Promise<unknown>> = [];
  t.after(async () => {
    await Promise.allSettled(stop.map(dispose => dispose()));
    if (child.exitCode === null) { const closed = once(child, "exit"); child.kill(); await closed; }
    assert.equal(path.dirname(root), os.tmpdir());
    rmSync(root, { recursive: true, force: true });
  });
  const lines = createInterface({ input: child.stdout });
  let relay = "";
  for await (const line of lines) {
    const ready = /^RABILINK_RELAY_READY:(.+)$/.exec(line);
    if (ready) { relay = `http://127.0.0.1:${JSON.parse(ready[1]!).port}`; break; }
  }
  assert.ok(relay);
  const send = (base: string, pathname: string, body?: object, headers: Record<string, string> = {}) => fetch(base + pathname, {
    method: body ? "POST" : "GET", headers: { ...(body ? { "content-type": "application/json" } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined
  });
  async function host(name: string, deviceId = name, token = "", deviceGuid = randomUUID(), speech = false, advertiseLan = true) {
    const file = path.join(root, name, "host-account.json");
    const legacy = { enabled: true, url: relay, token, deviceId, claimWaitMs: 10, replyIdleTimeoutMs: 25000, speechServiceUrl: "" };
    const generation = randomUUID();
    const runtime = new RabiLinkRelayRuntime({ onEvent: (eventType, data) => {
      if (eventType === "account_peer_revoked" && typeof data.peerId === "string" && typeof data.revokedAt === "number") tunnel.invalidatePeer(data.peerId, data.revokedAt);
    } });
    let calls = 0;
    let url = "";
    let loseResponse: "login" | "confirm" | undefined;
    let suspendRecovery = false;
    let migrationTemporarilyUnavailable = false;
    let migrationRequests = 0;
    let rejectDirectOffers = false;
    let rejectReverseOffers = false;
    let stallFileBody = false;
    const fileHops: string[] = [];
    const peerOffers: string[] = [];
    const observedLogins: string[] = [];
    const config = () => ({ relay: legacy, deviceName: name, deviceGuid });
    const unusedHttp = { readJson: async () => { throw new Error("The restored fixture uses only the startup recovery entry."); }, json: () => {} };
    const account = new RabiLinkHostAccount({ file, config, changed: async () => { await start(); },
      request: async (input, init) => {
        const action = new URL(String(input)).pathname.split("/").at(-1);
        if (action === "recover" && suspendRecovery) throw new Error("Fixture connection is offline");
        if (action === "migrate") {
          migrationRequests++;
          if (migrationTemporarilyUnavailable) {
            migrationTemporarilyUnavailable = false;
            return new Response(null, { status: 503 });
          }
        }
        if (action === "login") observedLogins.push(JSON.parse(String(init?.body)).requestId);
        const response = await fetch(input, init);
        if (loseResponse && action === loseResponse) {
          loseResponse = undefined;
          assert.equal(response.status, 200);
          await response.arrayBuffer();
          throw new Error("Fixture dropped the response after the Relay committed it");
        }
        return response;
      },
      readJson: async request => { const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(chunk); return JSON.parse(Buffer.concat(chunks).toString()); },
      json: (response, status, payload) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(payload)) });
    const tunnel = new RabiLinkAccountTunnel({ dataDir: path.join(root, name), generation, relay: () => account.relay(),
      discover: () => discoverRabiPeers({ ...account.relay()!, deviceGuid }), services: () => ({ manager: { baseUrl: url } }), onStatus: () => {} });
    const server = http.createServer(async (request, response) => {
      const fixtureLan = request.headers["x-fixture-transport"] === "lan";
      const requestUrl = new URL(request.url || "/", fixtureLan ? "http://192.0.2.10:3801" : url);
      if (fixtureLan) {
        Object.defineProperties(request.socket, {
          localAddress: { value: "192.0.2.10", configurable: true },
          remoteAddress: { value: "192.0.2.20", configurable: true },
          localPort: { value: 3801, configurable: true }
        });
      }
      const access = evaluateLanAgentRequest(request, lanAgentAuthority, true);
      if (access.kind === "agent") agentAdmission.push(request.method ?? "");
      if (access.kind === "denied") {
        response.writeHead(access.status).end();
        return;
      }
      if (await account.handle(request, requestUrl, response, false,
        () => isWebguiLanAccountRequestAuthorized(request, requestUrl, { enabled: true, accessToken: "fixture-authorized" }))) return;
      if (request.url === ACCOUNT_OFFER_PATH) {
        try {
          const chunks: Buffer[] = [];
          for await (const chunk of request) chunks.push(chunk);
          const offer = JSON.parse(Buffer.concat(chunks).toString());
          peerOffers.push(offer.kind);
          if ((rejectDirectOffers && offer.kind === "p2p") || (rejectReverseOffers && offer.kind === "reverse-lan")) { response.writeHead(503).end(); return; }
          const result = await tunnel.receive(request, offer);
          response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(result));
        } catch { response.writeHead(403).end(); }
      } else if (request.url === "/fixture/live") {
        const target = validateInternalManagerHop(request, { generation });
        if (!target || target.kind !== "peer") { response.writeHead(403).end(); return; }
        response.writeHead(200, { "content-type": "text/event-stream" }).write("data: first\n\n");
        const delayed = setTimeout(() => response.write("data: second\n\n"), 60);
        response.once("close", () => clearTimeout(delayed));
      } else if (request.url === "/api/lan-agent/instances/fixture/computer") {
        const target = validateInternalManagerHop(request, { generation });
        if (!target) { response.writeHead(403).end(); return; }
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString());
        fileHops.push(`${target.kind}:${body.action}`);
        if (body.action === "file.read" && body.version === "denied") {
          response.writeHead(403, { "content-type": "application/json" }).write('{"error":');
          return;
        }
        response.writeHead(200, { "content-type": "application/json" });
        if (stallFileBody && target.kind === "peer" && ["file.read", "file.stat"].includes(body.action)) {
          response.write('{"action":');
          return;
        }
        if (target.kind === "peer" && body.action === "upload.begin" && body.path === "C:/unknown-outcome.txt") {
          response.write('{"action":');
          return;
        }
        response.end(JSON.stringify({ body, hop: target.kind }));
      } else if (requestUrl.pathname === "/api/lan-agent/instances/fixture/terminals/example") {
        const target = validateInternalManagerHop(request, { generation });
        if (!target) { response.writeHead(403).end(); return; }
        fileHops.push(`${target.kind}:terminal.read`);
        response.writeHead(200, { "content-type": "application/json" });
        if (stallFileBody && target.kind === "peer") { response.write('{"terminal":'); return; }
        response.end(JSON.stringify({ hop: target.kind }));
      } else if (["/api/agent-adapters/catalog", "/api/agent-adapters/setup"].includes(requestUrl.pathname)) {
        const target = validateInternalManagerHop(request, { generation });
        if (!target) { response.writeHead(403).end(); return; }
        if (request.method === "HEAD" && target.kind === "peer") { response.writeHead(403).end(); return; }
        response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ hop: target.kind, name }));
      } else if (request.url?.startsWith("/meta")) {
        const target = validateInternalManagerHop(request, { generation });
        if (!target) { response.writeHead(403).end(); return; }
        if (target.kind === "peer" && requestUrl.searchParams.has("stall")) {
          response.writeHead(200, { "content-type": "application/json" }).write('{"name":');
          return;
        }
        calls++;
        response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ name, source: target.deviceId, calls }));
      } else if (speech && request.url === "/api/speech/events") {
        response.writeHead(200, { "content-type": "text/event-stream" }).write("event: ready\ndata: {}\n\n");
      } else if (speech && request.url === "/v1/capabilities") {
        response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ providers: { asr: { fixture: { enabled: true } } } }));
      } else if (speech && request.url === "/v1/audio/speech") {
        assert.equal(request.headers["x-rabilink-tunnel-local"], "relay-speech");
        response.writeHead(200, { "content-type": "audio/wav" }).end("fixture-wave");
      } else response.writeHead(404).end();
    });
    const sockets = new WebSocketServer({ noServer: true });
    server.on("upgrade", (request, socket, head) => {
      if (request.url === "/fixture/socket") {
        if (validateInternalManagerHop(request, { generation })?.kind !== "peer") { socket.destroy(); return; }
        sockets.handleUpgrade(request, socket, head, connection => connection.on("message", (bytes, binary) => connection.send(bytes, { binary })));
      } else if (request.url === "/fixture/connect") {
        void tunnel.runtime()!.session("pc-b").then(session => proxyTunnelUpgrade(session, "manager", "/fixture/socket", request, socket, head)).catch(() => socket.destroy());
      } else if (!tunnel.upgrade(request, socket, head)) socket.destroy();
    });
    const port = await listenForFixtureFetch(server);
    url = `http://127.0.0.1:${port}`;
    async function start() {
      tunnel.runtime();
      const config = account.relay() ?? legacy;
      if (!config.token) { await runtime.stop(); return; }
      await runtime.sync({ ...config, deviceGuid, deviceName: name, localWebguiUrl: url, localSpeechUrl: speech ? url : "", applicationGenerationId: generation,
        accountTunnel: Boolean(account.relay()), peerUrls: account.relay() && advertiseLan ? [url] : [],
        rabiPcVersion: token ? "0.15.30" : "0.16.0" });
    }
    stop.push(async () => { account.stop(); await tunnel.stop(); await runtime.stop(); sockets.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); });
    const sign = (action: string, credentials?: { username: string; password: string }) => send(url, "/api/rabilink/host-account", { action, ...credentials });
    return { account, sign, url, file, start, calls: () => calls, legacy, tunnel, observedLogins, deviceGuid,
      fileHops, stallFileBody() { stallFileBody = true; },
      rejectDirectOffers() { rejectDirectOffers = true; }, rejectReverseOffers() { rejectReverseOffers = true; }, peerOffers,
      failNextMigration() { migrationTemporarilyUnavailable = true; }, migrationRequests: () => migrationRequests,
      dropNext(action: "login" | "confirm") { loseResponse = action; suspendRecovery = true; }, resume() { suspendRecovery = false; },
      restoredAccount: () => new RabiLinkHostAccount({ file, config, changed: async () => {}, ...unusedHttp }) };
  }
  const alpha = { username: "fixture-alpha", password: randomUUID() }, beta = { username: "fixture-beta", password: randomUUID() };
  const first = await host("pc-a"), second = await host("pc-b"), other = await host("other-b", "pc-b"), stranger = await host("other-c", "pc-c");
  assert.equal((await first.sign("register", alpha)).status, 200);
  const lanHeaders = { connection: "close", "x-fixture-transport": "lan", "sec-fetch-site": "same-origin", origin: "http://192.0.2.10:3801" };
  const lanLogin = { action: "login", ...alpha };
  assert.equal((await send(second.url, "/api/rabilink/host-account", lanLogin, lanHeaders)).status, 403);
  assert.equal((await send(second.url, "/api/rabilink/host-account", lanLogin,
    { ...lanHeaders, "x-rabiroute-webgui-token": "fixture-authorized", origin: "http://192.0.2.20:3801" })).status, 403);
  assert.equal((await send(second.url, "/api/rabilink/host-account", lanLogin,
    { ...lanHeaders, "x-rabiroute-webgui-token": "fixture-authorized", "x-rabilink-internal-hop": "fixture" })).status, 403);
  assert.equal((await send(second.url, "/api/rabilink/host-account", lanLogin,
    { ...lanHeaders, "x-rabiroute-webgui-token": "fixture-authorized" })).status, 200);
  assert.equal((await other.sign("register", beta)).status, 200);
  assert.equal((await stranger.sign("login", beta)).status, 200);
  assert.equal((await first.sign("login", { ...alpha, password: "wrong-password" })).status, 401);
  const privateState = readFileSync(second.file, "utf8");
  assert.ok(!privateState.includes(alpha.password));
  assert.notEqual(first.account.relay()?.token, second.account.relay()?.token);
  const session = await send(second.url, "/api/rabilink/host-account");
  assert.equal((await session.json()).account.username, alpha.username);
  const agentHeaders = { authorization: `Bearer ${enrolledAgent.token}` };
  assert.equal((await send(second.url, "/api/rabilink/host-account", undefined, agentHeaders)).status, 403);
  assert.equal((await send(second.url, "/api/rabilink/host-account", { action: "logout" }, agentHeaders)).status, 403);
  const proxyHeaders = { "x-rabilink-tunnel-device-id": "fixture-proxy" };
  assert.equal((await send(second.url, "/api/rabilink/host-account", undefined, proxyHeaders)).status, 403);
  assert.equal((await send(second.url, "/api/rabilink/host-account", { action: "logout" }, proxyHeaders)).status, 403);
  assert.deepEqual(agentAdmission, ["GET", "POST"]);
  assert.equal(second.account.session()?.account.username, alpha.username);
  const spoof = await send(second.url, "/api/rabilink/host-account", undefined, { "sec-fetch-site": "cross-site" });
  assert.equal(spoof.status, 403);

  const avatarPath = "/api/rabilink/host-account/avatar";
  const avatar = "iVBORw0KGgoAAAANSUhEUgAAAKAAAACgCAYAAACLz2ctAAABOklEQVR42u3SMREAMAgAsVIj1dQd/zZgQgNLIuHv4/2sA0uuBBgQA4IBMSAYEAOCATEgGBADggExIBgQA4IBMSAYEAOCATEgGBADggExIBgQA4IBMSAYEAOCATEgBgQDYkAwIAYEA2JAMCAGBANiQDAgBgQDYkAwIAYEA2JAMCAGBANiQDAgBgQDYkAwIAYEA2JAMCAGxIBgQAwIBsSAYEAMCAbEgGBADAgGxIBgQAwIBsSAYEAMCAbEgGBADAgGxIBgQAwIBsSAYEAMiAHBgBgQDIgBwYAYEAyIAcGAGBAMiAHBgBgQDIgBwYAYEAyIAcGAGBAMiAHBgBgQDIgBwYAYEAyIATEgGBADggExIBgQA4IBMSAYEAOCATEgGBADggExIBgQA4IBMSAYEAOCATEgGBADggExIIwGdoUDC2YzPgcAAAAASUVORK5CYII=";
  assert.equal((await send(relay, avatarPath)).status, 401);
  const avatarAccountId = first.account.session()?.account.id;
  assert.equal((await send(first.url, avatarPath, { accountId: avatarAccountId, avatar: "invalid" })).status, 400);
  assert.equal((await send(first.url, avatarPath, { avatar }, { "sec-fetch-site": "cross-site" })).status, 403);
  assert.equal((await send(first.url, avatarPath, { accountId: avatarAccountId, avatar })).status, 200);
  assert.equal((await send(other.url, avatarPath, { accountId: avatarAccountId, avatar })).status, 409);
  assert.deepEqual(await (await send(second.url, avatarPath)).json(), { accountId: second.account.session()?.account.id, avatar });
  assert.equal((await (await send(other.url, avatarPath)).json()).avatar, null);

  const profilePath = "/api/rabilink/host-account/profile";
  assert.equal((await send(relay, profilePath)).status, 401);
  const token = first.account.relay()!.token;
  const originalProfile = { accountId: avatarAccountId, username: alpha.username, nickname: null };
  assert.deepEqual(await (await send(first.url, profilePath)).json(), originalProfile);
  assert.equal((await send(relay, profilePath, { username: "different-login" }, { "x-rabilink-token": token })).status, 400);
  assert.equal((await send(first.url, profilePath, { accountId: avatarAccountId, username: "different-login" })).status, 400);
  assert.equal((await send(first.url, profilePath, { nickname: "雨" }, { "sec-fetch-site": "cross-site" })).status, 403);
  assert.equal((await send(other.url, profilePath, { accountId: avatarAccountId, nickname: "雨" })).status, 409);
  const renamed = await send(first.url, profilePath, { accountId: avatarAccountId, nickname: "雨" });
  assert.equal(renamed.status, 200);
  assert.deepEqual(await renamed.json(), { ...originalProfile, nickname: "雨" });
  assert.deepEqual(await (await send(second.url, profilePath)).json(), { ...originalProfile, nickname: "雨" });
  const otherId = other.account.session()!.account.id;
  assert.deepEqual(await (await send(other.url, profilePath)).json(), { accountId: otherId, username: beta.username, nickname: null });
  assert.equal((await send(other.url, profilePath, { accountId: otherId, nickname: "雨" })).status, 200);
  const longNickname = " 雨 🌧️ / ".repeat(64);
  assert.equal((await send(first.url, profilePath, { accountId: avatarAccountId, nickname: longNickname })).status, 200);
  assert.deepEqual(await (await send(second.url, profilePath)).json(), { ...originalProfile, nickname: longNickname });
  assert.deepEqual(await (await send(first.url, profilePath, { accountId: avatarAccountId, nickname: "" })).json(), originalProfile);
  assert.equal(JSON.parse(readFileSync(first.file, "utf8")).session.account.username, alpha.username);
  assert.equal((await other.sign("register", { ...alpha, username: alpha.username.toUpperCase() })).status, 409);

  const consoleSession = await send(relay, "/manage/api/login", alpha);
  const cookie = consoleSession.headers.get("set-cookie")!.split(";")[0]!;
  const created = await send(relay, "/manage/api/apps", { name: "Existing integration" }, { cookie });
  const { app } = await created.json();
  assert.ok(app.token);
  const legacyGuid = randomUUID();
  const legacy = await host("pc-legacy", "pc-legacy", app.token, legacyGuid, true, false);
  await legacy.start();
  const firstRelay = first.account.relay()!;
  const waitForDirectory = async () => {
    for (let attempt = 0; attempt < 60; attempt++) {
      const listing = await readRabiLinkHome(firstRelay);
      if (listing.devices.some(row => row.name === "pc-legacy" && row.online && row.capabilities.includes("speech")) && listing.devices.some(row => row.name === "pc-b" && row.online)) return listing.devices;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.fail("both workers must become visible");
  };
  const devices = await waitForDirectory();
  assert.deepEqual(devices.map(item => item.name).sort(), ["pc-a", "pc-b", "pc-legacy"]);
  const legacyId = devices.find(item => item.name === "pc-legacy")!.id;
  const oldMeta = await fetchAccountHost(firstRelay, legacyId, "manager", "/meta", {}, () => {});
  assert.equal(oldMeta.status, 200);
  assert.equal((await oldMeta.json()).name, "pc-legacy");
  const voice = await fetchAccountHost(firstRelay, legacyId, "speech", "/v1/audio/speech", { method: "POST", body: "{}" }, () => {});
  const voiceBody = await voice.text();
  assert.equal(voice.status, 200, `${voiceBody} ${JSON.stringify((await readRabiLinkHome(firstRelay)).devices.find(item => item.id === legacyId))}`);
  assert.equal(voiceBody, "fixture-wave");
  const blockedVoice = await fetchAccountHost(stranger.account.relay()!, legacyId, "speech", "/v1/audio/speech", { method: "POST", body: "{}" }, () => {});
  assert.equal(blockedVoice.status, 404);
  const currentMeta = await fetchAccountHost(firstRelay, "pc-b", "manager", "/meta", {}, () => {});
  assert.deepEqual(await currentMeta.json(), { name: "pc-b", source: "pc-a", calls: 1 });
  const native = first.tunnel.runtime()!;
  const runtimeForAccount = (name: string, owner: Awaited<ReturnType<typeof host>>) => {
    const account = owner.account.relay()!;
    const runtime = new PeerTunnelRuntime({
      deviceId: account.deviceId, generation: randomUUID(), dataDir: path.join(root, name),
      relay: () => account, accountRelay: () => account, accountTunnel: () => owner.tunnel.runtime(),
      discover: () => discoverRabiPeers({ ...account, deviceGuid: owner.deviceGuid }), signal: async () => { throw new Error("Use the account tunnel"); },
      services: () => ({}), onStatus: () => {}, allowApplicationConnection: () => false
    });
    stop.push(() => runtime.stop());
    return runtime;
  };
  const savedSelection = runtimeForAccount("saved-selection", first);
  await savedSelection.select(legacyId);
  assert.equal((await savedSelection.directory()).selectedDeviceId, legacyId);
  const { response: live, transport: liveTransport } = await native.fetchWithTransport("pc-b", "manager", "/fixture/live");
  assert.equal(liveTransport, "lan");
  assert.equal(live.status, 200);
  const reader = live.body!.getReader();
  const firstFrame = await reader.read();
  assert.equal(Buffer.from(firstFrame.value!).toString(), "data: first\n\n");
  const secondFrame = await reader.read();
  assert.equal(Buffer.from(secondFrame.value!).toString(), "data: second\n\n");
  await reader.cancel();
  assert.equal((await native.directory()).peers.find(peer => peer.deviceId === "pc-b")?.transport, "lan");
  const proxyRegistry = new ManagerPluginRouteRegistry();
  const proxyOwner = proxyRegistry.registerHttpProxies("direct-only-account-test", createPeerProxyHttpOperations(savedSelection));
  const proxy = http.createServer((request, response) => {
    if (!proxyRegistry.handle(request, new URL(request.url!, "http://127.0.0.1"), response)) response.writeHead(404).end();
  });
  const proxyPort = await listenForFixtureFetch(proxy);
  stop.push(async () => { await proxyOwner.dispose(); proxy.closeAllConnections(); await new Promise<void>(resolve => proxy.close(() => resolve())); });
  const proxyUrl = `http://127.0.0.1:${proxyPort}/api/rabilink/peer/http`;
  const onlyDirect = { headers: { [PEER_PROXY_TRANSPORT_HEADER]: "direct" } };
  const unavailable = await fetch(`${proxyUrl}/${legacyId}/manager/meta`, onlyDirect);
  assert.equal(unavailable.status, 503);
  assert.deepEqual(await unavailable.json(), { error: "peer_direct_transport_unavailable" });
  const admitted = await fetch(`${proxyUrl}/pc-b/manager/fixture/live`, onlyDirect);
  assert.equal(admitted.status, 200);
  assert.equal(admitted.headers.get(PEER_PROXY_TRANSPORT_HEADER), "lan");
  await admitted.body?.cancel();
  const fileReadUrl = `${proxyUrl}/pc-b/manager/api/lan-agent/instances/fixture/computer`;
  const fileRead = { action: "file.read", path: "C:/fixture.txt", version: "original", offset: 0 };
  const sendComputer = (body: object) => fetch(fileReadUrl, {
    method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" },
    signal: AbortSignal.timeout(1_500)
  });
  assert.deepEqual(await (await sendComputer(fileRead)).json(), { body: fileRead, hop: "peer" });
  const previousTimeouts = readTimeoutOverrides();
  try {
    configureTimeouts({ ...previousTimeouts, "peer.accountReadFallback": 160 });
    second.stallFileBody();
    assert.deepEqual(await (await sendComputer(fileRead)).json(), { body: fileRead, hop: "relay" });
    const inner = await savedSelection.fetchWithTransport("pc-b", "manager", "/api/lan-agent/instances/fixture/computer", {
      method: "POST", body: JSON.stringify(fileRead), headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(1_500)
    });
    assert.equal(inner.transport, "relay");
    assert.deepEqual(await inner.response.json(), { body: fileRead, hop: "relay" });
    const fileStat = { action: "file.stat", path: fileRead.path };
    assert.deepEqual(await (await sendComputer(fileStat)).json(), { body: fileStat, hop: "relay" });
    const terminal = await fetch(`${proxyUrl}/pc-b/manager/api/lan-agent/instances/fixture/terminals/example?after=0`, { signal: AbortSignal.timeout(1_500) });
    assert.deepEqual(await terminal.json(), { hop: "relay" });
    const metadata = await savedSelection.fetchWithTransport("pc-b", "manager", "/meta?stall", { signal: AbortSignal.timeout(1_500) });
    assert.equal(metadata.transport, "relay");
    assert.equal((await metadata.response.json()).name, "pc-b");
    const deniedFile = await sendComputer({ ...fileRead, version: "denied" });
    assert.equal(deniedFile.status, 403);
    assert.deepEqual(await deniedFile.json(), { code: -1, error: "peer_file_error_response_incomplete" });
    const mutation = { action: "upload.begin", path: "C:/fixture.txt" };
    assert.deepEqual(await (await sendComputer(mutation)).json(), { body: mutation, hop: "peer" });
    assert.deepEqual(second.fileHops, ["peer:file.read", "peer:file.read", "relay:file.read", "peer:file.read", "relay:file.read",
      "peer:file.stat", "relay:file.stat", "peer:terminal.read", "relay:terminal.read", "peer:file.read", "peer:upload.begin"]);
    await assert.rejects(async () => (await sendComputer({ ...mutation, path: "C:/unknown-outcome.txt" })).json());
    assert.deepEqual(second.fileHops.slice(-2), ["peer:upload.begin", "peer:upload.begin"]);
  } finally { configureTimeouts(previousTimeouts); }
  for (const pathname of ["/api/agent-adapters/catalog", "/api/agent-adapters/setup"]) {
    const targetDenied = await fetch(`${proxyUrl}/pc-b/manager${pathname}`, { method: "HEAD", signal: AbortSignal.timeout(1_500) });
    assert.equal(targetDenied.status, 403, "a target's explicit rejection must not fall back to a route that would answer 200");
  }
  const blockedSession = new Promise<never>(() => {});
  const nativeSession = native.session.bind(native);
  const mockSession = t.mock.method(native, "session", (deviceId: string, probe?: boolean) =>
    deviceId === "pc-b" ? blockedSession : nativeSession(deviceId, probe));
  try {
    configureTimeouts({ ...previousTimeouts, "peer.accountReadFallback": 40 });
    const result = await Promise.race([
      savedSelection.fetchWithTransport("pc-b", "manager", "/meta", { signal: AbortSignal.timeout(1_000) }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Metadata read waited for a stalled native tunnel")), 1_200).unref())
    ]);
    assert.equal(result.transport, "relay");
    assert.equal((await result.response.json()).name, "pc-b");
    const proxied = await fetch(`${proxyUrl}/pc-b/manager/meta`, { signal: AbortSignal.timeout(1_000) });
    assert.equal((await proxied.json()).name, "pc-b");
    for (const pathname of ["/api/agent-adapters/catalog", "/api/agent-adapters/setup"]) {
      const recovered = await fetch(`${proxyUrl}/pc-b/manager${pathname}`, { signal: AbortSignal.timeout(1_000) });
      assert.deepEqual(await recovered.json(), { hop: "relay", name: "pc-b" });
    }
    const relayProbe = (await savedSelection.probe(["pc-b"])).peers.find(peer => peer.deviceId === "pc-b");
    assert.equal(relayProbe?.state, "connected");
    assert.equal(relayProbe?.transport, "relay");
    const beforeDispatch = { action: "upload.begin", path: "C:/before-dispatch.txt" };
    assert.deepEqual(await (await sendComputer(beforeDispatch)).json(), { body: beforeDispatch, hop: "relay" });
    assert.deepEqual(second.fileHops.slice(-2), ["peer:upload.begin", "relay:upload.begin"]);
    mockSession.mock.mockImplementation(async () => { throw new TunnelDenied("peer_identity_changed"); });
    await assert.rejects(savedSelection.fetch("pc-b", "manager", "/meta"), /peer_identity_changed/);
    const denied = await fetch(`${proxyUrl}/pc-b/manager/meta`);
    assert.equal(denied.status, 403);
    for (const pathname of ["/api/agent-adapters/catalog", "/api/agent-adapters/setup"]) {
      const deniedRead = await fetch(`${proxyUrl}/pc-b/manager${pathname}`, { signal: AbortSignal.timeout(1_000) });
      assert.equal(deniedRead.status, 403, "a denied native identity must not fall back even for directory reads");
    }
  } finally {
    mockSession.mock.restore();
    configureTimeouts(previousTimeouts);
  }
  const p2pOnly = await host("pc-without-lan", "pc-without-lan", "", randomUUID(), false, false);
  assert.equal((await p2pOnly.sign("login", alpha)).status, 200);
  const waitForNativePeer = async (deviceId: string) => {
    for (let attempt = 0; attempt < 25; attempt++) {
      if ((await native.directory(true)).peers.some(peer => peer.deviceId === deviceId && peer.online)) return;
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    assert.fail(`Peer ${deviceId} did not come online`);
  };
  const reverseOnly = await host("pc-reverse-lan", "pc-reverse-lan", "", randomUUID(), false, false);
  assert.equal((await reverseOnly.sign("login", alpha)).status, 200);
  await waitForNativePeer("pc-reverse-lan");
  const { response: reversed, transport: reverseTransport } = await native.fetchWithTransport("pc-reverse-lan", "manager", "/meta");
  assert.equal(reverseTransport, "lan");
  assert.deepEqual(await reversed.json(), { name: "pc-reverse-lan", source: "pc-a", calls: 1 });
  assert.deepEqual(reverseOnly.peerOffers, ["bootstrap-application", "reverse-lan"]);
  p2pOnly.rejectReverseOffers();
  await waitForNativePeer("pc-without-lan");
  const { response: remoteP2P, transport: remoteTransport } = await native.fetchWithTransport("pc-without-lan", "manager", "/meta");
  assert.equal(remoteTransport, "p2p");
  assert.equal((await remoteP2P.json()).name, "pc-without-lan");
  assert.equal((await native.directory()).peers.find(peer => peer.deviceId === "pc-without-lan")?.transport, "p2p");
  assert.deepEqual(p2pOnly.peerOffers, ["bootstrap-application", "reverse-lan", "p2p"]);
  const relayFallback = await host("pc-without-direct", "pc-without-direct", "", randomUUID(), false, false);
  relayFallback.rejectDirectOffers();
  relayFallback.rejectReverseOffers();
  assert.equal((await relayFallback.sign("login", alpha)).status, 200);
  await waitForNativePeer("pc-without-direct");
  const { response: relayed, transport: fallbackTransport } = await native.fetchWithTransport("pc-without-direct", "manager", "/meta");
  assert.equal(fallbackTransport, "relay");
  assert.equal((await relayed.json()).name, "pc-without-direct");
  assert.deepEqual(relayFallback.peerOffers, ["bootstrap-application", "reverse-lan", "p2p", "relay"]);
  const socket = new WebSocket(first.url.replace("http:", "ws:") + "/fixture/connect");
  await once(socket, "open");
  socket.send("live echo");
  const [echo] = await once(socket, "message");
  assert.equal(echo.toString(), "live echo");
  assert.equal(other.calls(), 0);
  const isolated = await send(relay, "/api/rabilink/device/api", { targetDeviceId: "pc-c", request: { method: "GET", path: "/meta" } }, { "x-rabilink-token": firstRelay.token });
  assert.equal(isolated.status, 404);
  const impersonatedSignal = await send(relay, "/api/rabilink/peer/account-signal", { targetDeviceId: "pc-a", offer: { kind: "relay", source: "pc-c", room: randomUUID() } }, { "x-rabilink-token": firstRelay.token });
  assert.equal(impersonatedSignal.status, 403);
  const impersonatedReverse = await send(relay, "/api/rabilink/peer/account-signal", { targetDeviceId: "pc-b", offer: {
    kind: "reverse-lan", source: "pc-c", invitationId: randomUUID()
  } }, { "x-rabilink-token": firstRelay.token });
  assert.equal(impersonatedReverse.status, 403);
  const consoleState = await send(relay, "/manage/api/state?integration=1", undefined, { cookie });
  assert.deepEqual((await consoleState.json()).apps.map((item: { id: string }) => item.id), [app.id]);
  await legacy.account.tryMigrate();
  assert.equal(legacy.account.status().account, null);
  assert.equal(legacy.migrationRequests(), 0);
  assert.equal((await legacy.sign("login", beta)).status, 409);

  const pairingTicket = `rpt_${randomBytes(32).toString("base64url")}`;
  const existingDevice = { deviceId: "pc-legacy", deviceGuid: legacyGuid };
  const ticket = await send(relay, `/manage/api/apps/${app.id}/pc-pairing-tickets`, {
    id: randomUUID(), ticketHash: pairingHash(pairingTicket), existingDevice
  }, { cookie, origin: relay, "x-rabilink-pairing-write": "1" });
  assert.equal(ticket.status, 200);
  assert.deepEqual((await ticket.json()).data.existingDevice, existingDevice);
  const pairedToken = `rbw_${randomBytes(32).toString("base64url")}`;
  const paired = await send(relay, "/api/rabilink/pc-pairings", { id: randomUUID(), ...existingDevice, deviceName: "pc-legacy",
    proofHash: pairingHash(randomUUID()), credentialHash: pairingHash(pairedToken) }, { authorization: `Bearer ${pairingTicket}` });
  assert.equal(paired.status, 200);
  legacy.legacy.token = pairedToken;
  legacy.failNextMigration();
  await legacy.account.tryMigrate();
  assert.equal(legacy.account.status().account, null);
  assert.equal(legacy.migrationRequests(), 1);
  for (let attempt = 0; attempt < 60; attempt++) {
    if ((await native.directory(true)).peers.some(peer => peer.deviceId === "pc-legacy" && peer.online)) break;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.equal(legacy.migrationRequests(), 2);
  assert.equal(legacy.account.status().account?.username, alpha.username);
  assert.equal(legacy.account.relay()?.deviceId, "pc-legacy");
  const migrated = await native.fetchWithTransport("pc-legacy", "manager", "/meta");
  assert.equal(migrated.transport, "lan");
  assert.equal((await migrated.response.json()).name, "pc-legacy");
  assert.equal((await savedSelection.directory(true)).selectedDeviceId, "pc-legacy");
  const originalSelection = await savedSelection.fetchWithTransport(legacyId, "manager", "/meta");
  assert.equal(originalSelection.transport, "lan");
  assert.equal((await originalSelection.response.json()).name, "pc-legacy");
  const differentAccount = runtimeForAccount("different-account", stranger);
  await assert.rejects(differentAccount.fetch(legacyId, "manager", "/meta"), /peer_not_discovered/);
  const replay = await send(relay, "/api/rabilink/host-account/migrate", { deviceId: "pc-legacy", deviceGuid: randomUUID(), deviceName: "Wrong identity" }, { "x-rabilink-token": pairedToken });
  assert.equal(replay.status, 403);

  const closed = once(socket, "close");
  const revoked = await send(relay, "/api/rabilink/host-account/logout", {}, { "x-rabilink-token": JSON.parse(privateState).session.token });
  assert.equal(revoked.status, 200);
  await closed;
  assert.equal((await second.sign("logout")).status, 200);
  assert.ok(!(await readRabiLinkHome(firstRelay)).devices.some(item => item.name === "pc-b"));
  assert.equal((await send(relay, "/api/rabilink/peers", undefined, { "x-rabilink-token": JSON.parse(privateState).session.token })).status, 401);

  const rekeyed = await host("pc-recovery");
  assert.equal((await rekeyed.sign("login", alpha)).status, 200);
  const originalToken = rekeyed.account.relay()!.token;
  const directoryStatus = async (token: string) => (await send(relay, "/api/rabilink/peers", undefined, { "x-rabilink-token": token })).status;
  rekeyed.dropNext("login");
  assert.equal((await rekeyed.sign("login", alpha)).status, 502);
  const staged = JSON.parse(readFileSync(rekeyed.file, "utf8"));
  assert.ok(staged.rotation?.requestId);
  assert.equal(await directoryStatus(originalToken), 200);
  assert.equal(await directoryStatus(staged.rotation.token), 401);
  const mismatched = await send(relay, "/api/rabilink/host-account/recover", { requestId: staged.rotation.requestId, deviceId: "another-pc", deviceGuid: staged.rotation.deviceGuid }, { "x-rabilink-token": staged.rotation.token });
  assert.equal(mismatched.status, 404);
  rekeyed.resume();
  await rekeyed.account.tryRecover();
  assert.equal(rekeyed.account.relay()?.token, staged.rotation.token);
  assert.equal(await directoryStatus(originalToken), 401);
  assert.equal(await directoryStatus(staged.rotation.token), 200);
  assert.equal(rekeyed.observedLogins.length, 2);

  rekeyed.dropNext("confirm");
  assert.equal((await rekeyed.sign("login", alpha)).status, 502);
  const confirmed = JSON.parse(readFileSync(rekeyed.file, "utf8"));
  assert.notEqual(confirmed.rotation.requestId, staged.rotation.requestId);
  assert.equal(await directoryStatus(staged.rotation.token), 401);
  assert.equal(await directoryStatus(confirmed.rotation.token), 200);
  const restored = rekeyed.restoredAccount();
  await restored.tryRecover();
  assert.equal(restored.relay()?.token, confirmed.rotation.token);
  assert.equal(rekeyed.observedLogins.length, 3);
  assert.equal(JSON.parse(readFileSync(rekeyed.file, "utf8")).rotation, undefined);
});
