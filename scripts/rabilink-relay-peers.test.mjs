import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";

async function freePort() {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => resolve(typeof address === "object" && address ? address.port : 0));
    });
  });
}

async function waitForHealth(baseUrl, child) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (child.exitCode != null) throw new Error(`relay exited with code ${child.exitCode}`);
    try {
      if ((await fetch(`${baseUrl}/health`)).ok) return;
    } catch {
      // Relay is still starting.
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error("relay did not become healthy");
}

async function waitForSseEvent(response, expectedType, timeoutMs = 2_000) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const remaining = Math.max(1, deadline - Date.now());
    const chunk = await Promise.race([
      reader.read(),
      new Promise((_, reject) => setTimeout(() => reject(new Error(`timed out waiting for ${expectedType}`)), remaining))
    ]);
    if (chunk.done) break;
    buffer += decoder.decode(chunk.value, { stream: true });
    const frames = buffer.split("\n\n");
    buffer = frames.pop() || "";
    for (const frame of frames) {
      const eventLine = frame.split(/\r?\n/).find(line => line.startsWith("event:"));
      if (eventLine?.slice(6).trim() === expectedType) return reader;
    }
  }
  throw new Error(`SSE event was not received: ${expectedType}`);
}

test("peer discovery and RPC stay isolated while retired synchronization is unavailable", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "rabilink-relay-peers-"));
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.resolve("scripts/rabilink-relay-server.mjs")], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(port),
      RABILINK_RELAY_DATA_DIR: directory,
      RABILINK_RELAY_WEBGUI_DIST_DIR: path.join(directory, "missing-webgui")
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let stderr = "";
  child.stderr.on("data", chunk => { stderr += chunk.toString(); });
  try {
    await waitForHealth(baseUrl, child);
    const account = await fetch(`${baseUrl}/manage/api/accounts`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "peer-test", password: "strong-test-password" })
    });
    assert.equal(account.status, 200);
    const cookie = String(account.headers.get("set-cookie") || "").split(";")[0];
    const appResponseA = await fetch(`${baseUrl}/manage/api/apps`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ name: "Peer sync A" })
    });
    assert.equal(appResponseA.status, 200);
    const tokenA = (await appResponseA.json()).app.token;
    const appResponseB = await fetch(`${baseUrl}/manage/api/apps`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ name: "Peer sync B" })
    });
    assert.equal(appResponseB.status, 200);
    const tokenB = (await appResponseB.json()).app.token;
    const register = async (token, deviceId, deviceGuid, peerUrls, deviceKind, capabilities = "webgui,persona-sync,persona-sync-plan-package-v1") => {
      const params = new URLSearchParams({
        deviceId,
        deviceGuid,
        deviceName: deviceId,
        waitMs: "0",
        capabilities,
        peerUrls: JSON.stringify(peerUrls)
      });
      if (deviceKind !== undefined) params.set("deviceKind", deviceKind);
      const response = await fetch(`${baseUrl}/worker/webgui-requests?${params}`, {
        headers: { "x-rabilink-token": token }
      });
      assert.equal(response.status, 200);
    };
    const peerObserver = await fetch(`${baseUrl}/api/rabilink/events?${new URLSearchParams({
      deviceId: "pc-a",
      deviceGuid: "guid-a",
      deviceName: "pc-a",
      capabilities: "webgui,persona-sync,persona-sync-plan-package-v1",
      peerUrls: JSON.stringify(["http://192.168.1.10:8790"])
    })}`, {
      headers: { "x-rabilink-token": tokenA, accept: "text/event-stream" }
    });
    assert.equal(peerObserver.status, 200);
    await register(tokenA, "pc-b", "guid-b", ["http://192.168.1.11:8790", "not a URL"], undefined, "webgui,persona-sync,persona-sync-plan-package-v1,rabi-pc-version-0.3.19");
    const peerChangedReader = await waitForSseEvent(peerObserver, "peer_changed");
    await peerChangedReader.cancel();
    await register(tokenB, "pc-c", "guid-c", ["http://192.168.1.12:8790"]);

    const liveEventsUrl = `${baseUrl}/api/rabilink/events?deviceId=pc-live&deviceGuid=guid-live&deviceName=pc-live&capabilities=peer-rpc-v1&peerUrls=${encodeURIComponent(JSON.stringify(["http://192.168.1.13:8790"]))}`;
    const liveEvents = await fetch(liveEventsUrl, {
      headers: { "x-rabilink-token": tokenA, accept: "text/event-stream" }
    });
    assert.equal(liveEvents.status, 200);
    const overlappingLiveEvents = await fetch(liveEventsUrl, {
      headers: { "x-rabilink-token": tokenA, accept: "text/event-stream" }
    });
    assert.equal(overlappingLiveEvents.status, 200);
    const appStorePath = path.join(directory, "apps.json");
    const staleStore = JSON.parse(fs.readFileSync(appStorePath, "utf8"));
    const liveWorker = staleStore.workers.find(worker => worker.guid === "guid-live");
    assert.ok(liveWorker);
    liveWorker.lastSeenAt = "2000-01-01T00:00:00.000Z";
    fs.writeFileSync(appStorePath, JSON.stringify(staleStore, null, 2));

    const peersResponseA = await fetch(`${baseUrl}/api/rabilink/peers?deviceId=pc-a&deviceGuid=guid-a`, {
      headers: { "x-rabilink-token": tokenA }
    });
    assert.equal(peersResponseA.status, 200);
    const peersA = (await peersResponseA.json()).peers;
    assert.equal(peersA.length, 2);
    const activeLivePeer = peersA.find(peer => peer.id === "pc-live");
    assert.ok(activeLivePeer);
    assert.equal(activeLivePeer.online, true);
    assert.deepEqual(activeLivePeer.peerUrls, ["http://192.168.1.13:8790"]);
    const peerB = peersA.find(peer => peer.id === "pc-b");
    assert.ok(peerB);
    assert.deepEqual(peerB.peerUrls, ["http://192.168.1.11:8790"]);
    assert.deepEqual(peerB.capabilities, ["rabi-pc-version-0.3.19", "webgui"]);

    const phoneId = "rabi-phone-fixture";
    const phoneSecret = "a".repeat(64);
    const filePath = "/api/rabilink/mobile/files";
    const stream = await fetch(`${baseUrl}/api/rabilink/events?deviceId=${phoneId}&deviceKind=phone&deviceName=Fixture%20phone`, {
      headers: { "x-rabilink-token": tokenA, "x-rabilink-phone-session": phoneSecret }
    });
    assert.equal(stream.status, 200);
    const login = await fetch(`${baseUrl}/api/rabilink/host-account/login`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "peer-test", password: "strong-test-password",
        deviceId: "account-fixture", deviceGuid: randomUUID(), deviceName: "Account fixture" })
    });
    assert.equal(login.status, 200);
    const accountToken = (await login.json()).data.token;
    const accountDirectory = async query => (await (await fetch(`${baseUrl}/api/rabilink/peers${query}`, {
      headers: { "x-rabilink-token": accountToken }
    })).json()).peers;
    const existingDevice = { deviceId: "old-cli-pc", deviceGuid: randomUUID() };
    await register(tokenA, existingDevice.deviceId, existingDevice.deviceGuid, [], "pc");
    const legacyPc = (await accountDirectory("")).find(peer => peer.guid === existingDevice.deviceGuid);
    assert.match(legacyPc?.id, /^legacy-/);
    const ticket = "rpt_" + randomBytes(32).toString("base64url");
    const hash = value => createHash("sha256").update(value).digest("hex");
    const issue = (token, legacyId) => fetch(`${baseUrl}/api/rabilink/host-account/legacy-pc-upgrade`, {
      method: "POST", headers: { "content-type": "application/json", "x-rabilink-token": token },
      body: JSON.stringify({ id: issueId, ticketHash: hash(ticket), legacyId })
    });
    const issueId = randomUUID();
    assert.equal((await issue(tokenA, legacyPc.id)).status, 401);
    const stranger = await fetch(`${baseUrl}/api/rabilink/host-account/register`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "unrelated-fixture", password: randomBytes(24).toString("base64url"), deviceId: "unrelated-pc", deviceGuid: randomUUID(), deviceName: "Unrelated fixture" })
    });
    assert.equal(stranger.status, 200);
    assert.equal((await issue((await stranger.json()).data.token, legacyPc.id)).status, 404);
    assert.equal((await issue(accountToken, "legacy-unknown")).status, 404);
    const issued = await issue(accountToken, legacyPc.id);
    assert.equal(issued.status, 200);
    assert.deepEqual((await issued.json()).data.existingDevice, existingDevice);
    assert.equal((await issue(accountToken, legacyPc.id)).status, 200);
    const redeem = deviceGuid => fetch(`${baseUrl}/api/rabilink/pc-pairings`, {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${ticket}` },
      body: JSON.stringify({ ...existingDevice, deviceGuid, id: randomUUID(), deviceName: "Legacy fixture", proofHash: hash("proof"), credentialHash: hash("device") })
    });
    assert.equal((await redeem(randomUUID())).status, 403);
    assert.equal((await redeem(existingDevice.deviceGuid)).status, 200);

    const clientRoot = path.join(directory, "client");
    for (const file of ["rabilink-pair-pc.mjs", "rabilink-pc-pairing.mjs", "lib/timeout-settings.mjs"]) {
      const result = await fetch(`${baseUrl}/api/rabilink/pc-pairings/client/${file}`);
      assert.equal(result.status, 200);
      const bytes = Buffer.from(await result.arrayBuffer());
      assert.equal(result.headers.get("x-rabilink-content-sha256"), hash(bytes));
      const filename = path.join(clientRoot, file);
      fs.mkdirSync(path.dirname(filename), { recursive: true });
      fs.writeFileSync(filename, bytes);
    }
    const downloadedClient = spawnSync(process.execPath, [path.join(clientRoot, "rabilink-pair-pc.mjs"), "--help"], { encoding: "utf8" });
    assert.equal(downloadedClient.status, 0, downloadedClient.stderr);
    assert.equal((await accountDirectory("")).some(peer => peer.deviceKind === "phone"), false);
    const phone = (await accountDirectory("?includePortable=phone")).find(peer => peer.deviceKind === "phone");
    assert.equal(phone?.name, "Fixture phone");
    assert.equal(phone.online, true);
    assert.deepEqual(phone.capabilities, ["phone-files-v1"]);
    assert.deepEqual(phone.peerUrls, []);
    const post = (token, suffix, body, session) => fetch(baseUrl + filePath + suffix, {
      method: "POST", headers: { "content-type": "application/json", "x-rabilink-token": token,
        ...(session ? { "x-rabilink-phone-session": session } : {}) }, body: JSON.stringify(body)
    });
    const readInput = { targetId: phone.id, targetGuid: phone.guid, action: "file.list", path: "" };
    assert.equal((await post(tokenB, "", { ...readInput, targetId: phoneId })).status, 404);
    assert.equal((await post(accountToken, "", { ...readInput, targetGuid: "wrong-guid" })).status, 404);
    const call = post(accountToken, "", readInput);
    const phoneReader = await waitForSseEvent(stream, "phone_files_available");
    assert.equal((await post(tokenA, "/claim", { phoneId }, "b".repeat(64))).status, 403);
    const claim = (await (await post(tokenA, "/claim", { phoneId }, phoneSecret)).json()).data;
    assert.equal(claim.action, "file.list");
    assert.deepEqual(claim.input, { path: "" });
    const receipt = { code: 0, data: { entries: [] } };
    assert.equal((await post(tokenA, "/result", { phoneId, requestId: claim.id, status: 200, result: receipt }, phoneSecret)).status, 200);
    const returned = await call;
    assert.equal(returned.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(await returned.json(), receipt);
    await phoneReader.cancel();

    const locationStream = await fetch(`${baseUrl}/api/rabilink/events?deviceId=${phoneId}&deviceKind=phone&deviceName=Fixture%20phone&capabilities=phone-location-v1`, {
      headers: { "x-rabilink-token": tokenA, "x-rabilink-phone-session": phoneSecret }
    });
    assert.equal(locationStream.status, 200);
    const locationPost = (token, suffix, body, session) => fetch(baseUrl + "/api/rabilink/mobile/location" + suffix, {
      method: "POST", headers: { "content-type": "application/json", "x-rabilink-token": token,
        ...(session ? { "x-rabilink-phone-session": session } : {}) }, body: JSON.stringify(body)
    });
    const locationInput = { targetId: phone.id, targetGuid: phone.guid, action: "location.read", includePlace: true };
    assert.ok((await accountDirectory("?includePortable=phone")).find(peer => peer.deviceKind === "phone").capabilities.includes("phone-location-v1"));
    assert.equal((await post(accountToken, "", locationInput)).status, 400);
    assert.equal((await locationPost(accountToken, "", { ...locationInput, targetGuid: "wrong-guid" })).status, 404);
    const locationCall = locationPost(accountToken, "", locationInput);
    const locationReader = await waitForSseEvent(locationStream, "phone_location_available");
    assert.equal((await locationPost(tokenA, "/claim", { phoneId }, "b".repeat(64))).status, 403);
    const locationClaim = (await (await locationPost(tokenA, "/claim", { phoneId }, phoneSecret)).json()).data;
    assert.equal(locationClaim.action, "location.read");
    assert.deepEqual(locationClaim.input, { includePlace: true });
    const locationResult = { code: 0, data: { state: "ok", latitude: 0, longitude: 0, coordinateSystem: "WGS84", placeState: "unavailable" } };
    const reply = { phoneId, requestId: locationClaim.id, status: 200, result: locationResult };
    assert.equal((await post(tokenA, "/result", reply, phoneSecret)).status, 404);
    assert.equal((await locationPost(tokenA, "/result", reply, phoneSecret)).status, 200);
    const locationResponse = await locationCall;
    assert.equal(locationResponse.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(await locationResponse.json(), locationResult);
    await locationReader.cancel();

    const screenStream = await fetch(`${baseUrl}/api/rabilink/events?deviceId=${phoneId}&deviceKind=phone&deviceName=Fixture%20phone&capabilities=phone-screen-v1`, {
      headers: { "x-rabilink-token": tokenA, "x-rabilink-phone-session": phoneSecret }
    });
    assert.equal(screenStream.status, 200);
    assert.ok((await accountDirectory("?includePortable=phone")).find(peer => peer.deviceKind === "phone").capabilities.includes("phone-screen-v1"));
    const screenPost = (token, suffix, body, session) => fetch(baseUrl + "/api/rabilink/mobile/screen" + suffix, {
      method: "POST", headers: { "content-type": "application/json", "x-rabilink-token": token,
        ...(session ? { "x-rabilink-phone-session": session } : {}) }, body: JSON.stringify(body)
    });
    const screenInput = { targetId: phone.id, targetGuid: phone.guid, action: "screen.capture", maxWidth: 32, observerLabel: "测试会话" };
    assert.equal((await screenPost(accountToken, "", { ...screenInput, targetGuid: "wrong-guid" })).status, 404);
    const touchWithoutDriver = await screenPost(accountToken, "", { targetId: phone.id, targetGuid: phone.guid, action: "input.status", requestId: "fixture" });
    assert.equal(touchWithoutDriver.status, 503);
    assert.equal((await touchWithoutDriver.json()).errorCode, "PHONE_INPUT_UNAVAILABLE");
    const appsWithoutDriver = await screenPost(accountToken, "", { targetId: phone.id, targetGuid: phone.guid, action: "apps.list" });
    assert.equal(appsWithoutDriver.status, 503);
    assert.equal((await appsWithoutDriver.json()).errorCode, "PHONE_APPS_UNAVAILABLE");
    const screenCall = screenPost(accountToken, "", screenInput);
    const screenReader = await waitForSseEvent(screenStream, "phone_screen_available");
    assert.equal((await screenPost(tokenA, "/claim", { phoneId }, "b".repeat(64))).status, 403);
    const screenClaim = (await (await screenPost(tokenA, "/claim", { phoneId }, phoneSecret)).json()).data;
    assert.equal(screenClaim.action, "screen.capture");
    assert.deepEqual(screenClaim.input, { maxWidth: 32, observerLabel: "测试会话" });
    const screenResult = { code: 0, data: { mimeType: "image/png", data: Buffer.alloc(240_000, 42).toString("base64") } };
    const screenReply = { phoneId, requestId: screenClaim.id, status: 200, result: screenResult };
    assert.equal((await screenPost(tokenA, "/result", screenReply, phoneSecret)).status, 200);
    const screenResponse = await screenCall;
    assert.equal(screenResponse.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(await screenResponse.json(), screenResult);
    await screenReader.cancel();

    await liveEvents.body.cancel();
    const stillConnectedResponse = await fetch(`${baseUrl}/api/rabilink/peers?deviceId=pc-a&deviceGuid=guid-a`, {
      headers: { "x-rabilink-token": tokenA }
    });
    const stillConnectedLivePeer = (await stillConnectedResponse.json()).peers.find(peer => peer.id === "pc-live");
    assert.equal(stillConnectedLivePeer?.online, true);
    const stillConnectedStore = JSON.parse(fs.readFileSync(appStorePath, "utf8"));
    assert.equal(
      String(stillConnectedStore.workers.find(worker => worker.guid === "guid-live")?.lastDisconnectedAt || ""),
      ""
    );

    await overlappingLiveEvents.body.cancel();
    let disconnectedLivePeer;
    for (let attempt = 0; attempt < 20 && disconnectedLivePeer?.online !== false; attempt += 1) {
      const disconnectedResponse = await fetch(`${baseUrl}/api/rabilink/peers?deviceId=pc-a&deviceGuid=guid-a`, {
        headers: { "x-rabilink-token": tokenA }
      });
      disconnectedLivePeer = (await disconnectedResponse.json()).peers.find(peer => peer.id === "pc-live");
      if (disconnectedLivePeer?.online !== false) await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(disconnectedLivePeer?.online, false);
    const disconnectedStore = JSON.parse(fs.readFileSync(appStorePath, "utf8"));
    assert.match(
      String(disconnectedStore.workers.find(worker => worker.guid === "guid-live")?.lastDisconnectedAt || ""),
      /^\d{4}-\d{2}-\d{2}T/
    );
    await register(tokenA, "pc-live", "guid-live", ["http://192.168.1.13:8790"]);
    const reconnectedResponse = await fetch(`${baseUrl}/api/rabilink/peers?deviceId=pc-a&deviceGuid=guid-a`, {
      headers: { "x-rabilink-token": tokenA }
    });
    const reconnectedLivePeer = (await reconnectedResponse.json()).peers.find(peer => peer.id === "pc-live");
    assert.equal(reconnectedLivePeer?.online, true);

    const peersResponseB = await fetch(`${baseUrl}/api/rabilink/peers?deviceId=pc-c&deviceGuid=guid-c`, {
      headers: { "x-rabilink-token": tokenB }
    });
    assert.equal(peersResponseB.status, 200);
    assert.deepEqual((await peersResponseB.json()).peers, []);

    const crossAppProxyA = await fetch(`${baseUrl}/api/rabilink/persona-sync/proxy`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-rabilink-token": tokenA },
      body: JSON.stringify({
        targetDeviceId: "pc-c",
        method: "GET",
        path: "/api/persona-sync/manifest?roleId=Rabi"
      })
    });
    assert.equal(crossAppProxyA.status, 404);

    const crossAppProxyB = await fetch(`${baseUrl}/api/rabilink/persona-sync/proxy`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-rabilink-token": tokenB },
      body: JSON.stringify({
        targetDeviceId: "pc-b",
        method: "GET",
        path: "/api/persona-sync/manifest?roleId=Rabi"
      })
    });
    assert.equal(crossAppProxyB.status, 404);

    const retiredProxy = await fetch(`${baseUrl}/api/rabilink/persona-sync/proxy`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-rabilink-token": tokenA },
      body: JSON.stringify({ targetDeviceId: "pc-b", method: "GET", path: "/api/persona-sync/manifest" })
    });
    assert.equal(retiredProxy.status, 404);
    const emptyQueue = await fetch(`${baseUrl}/worker/webgui-requests?deviceId=pc-b&deviceGuid=guid-b&waitMs=0`, {
      headers: { "x-rabilink-token": tokenA }
    });
    assert.deepEqual((await emptyQueue.json()).requests, []);

    // Unified RPC reuses this real queue but cannot choose a Manager path.
    const registerRpc = await fetch(`${baseUrl}/worker/webgui-requests?deviceId=pc-b&deviceGuid=guid-b&deviceName=pc-b&waitMs=0&capabilities=webgui,peer-rpc-v1`, {
      headers: { "x-rabilink-token": tokenA }
    });
    assert.equal(registerRpc.status, 200);
    const rpc = (token, body) => fetch(`${baseUrl}/api/rabilink/peer/proxy`, {
      method: "POST", headers: { "content-type": "application/json", "x-rabilink-token": token }, body: JSON.stringify(body)
    });
    const packet = { version: 1, iv: "opaque", data: "encrypted", tag: "opaque" };
    assert.equal((await rpc(tokenB, { targetDeviceId: "pc-b", packet })).status, 404);
    const rejectedEnvelope = await rpc(tokenA, { targetDeviceId: "pc-b", packet, path: "/api/agent/send" });
    assert.equal(rejectedEnvelope.status, 400);
    const rejectedEnvelopeId = rejectedEnvelope.headers.get("x-rabilink-relay-request-id");
    assert.ok(rejectedEnvelopeId);
    const rpcPending = rpc(tokenA, { targetDeviceId: "pc-b", packet });
    let rpcClaim;
    for (let attempt = 0; attempt < 30 && !rpcClaim; attempt++) {
      const claim = await fetch(`${baseUrl}/worker/webgui-requests?deviceId=pc-b&deviceGuid=guid-b&deviceName=pc-b&waitMs=100&capabilities=webgui,peer-rpc-v1`, {
        headers: { "x-rabilink-token": tokenA }
      });
      rpcClaim = (await claim.json()).requests?.[0];
    }
    assert.equal(rpcClaim.path, "/api/rabilink/peer/receive");
    assert.deepEqual(JSON.parse(Buffer.from(rpcClaim.bodyBase64, "base64").toString()), packet);
    const rpcFinish = await fetch(`${baseUrl}/worker/webgui-requests/${encodeURIComponent(rpcClaim.id)}/response`, {
      method: "POST", headers: { "content-type": "application/json", "x-rabilink-token": tokenA },
      body: JSON.stringify({ deviceId: "pc-b", deviceGuid: "guid-b", ok: true, statusCode: 200,
        headers: { "content-type": "application/json" }, bodyBase64: Buffer.from(JSON.stringify(packet)).toString("base64") })
    });
    assert.equal(rpcFinish.status, 200);
    const rpcSuccess = await rpcPending;
    assert.equal(rpcSuccess.headers.get("x-rabilink-relay-request-id"), rpcClaim.id);
    assert.deepEqual(await rpcSuccess.json(), packet);

    const fixtureTargetRequestId = randomUUID();
    const rejection = { error: "Peer request rejected.", detail: "fixture-response-body-must-not-be-logged" };
    const rejectedRpcPending = rpc(tokenA, { targetDeviceId: "pc-b", packet });
    let rejectedClaim;
    for (let attempt = 0; attempt < 30 && !rejectedClaim; attempt++) {
      const response = await fetch(`${baseUrl}/worker/webgui-requests?deviceId=pc-b&deviceGuid=guid-b&waitMs=100`, {
        headers: { "x-rabilink-token": tokenA }
      });
      rejectedClaim = (await response.json()).requests?.[0];
    }
    assert.equal(rejectedClaim.path, "/api/rabilink/peer/receive");
    const rejectionReceipt = await fetch(`${baseUrl}/worker/webgui-requests/${encodeURIComponent(rejectedClaim.id)}/response`, {
      method: "POST", headers: { "content-type": "application/json", "x-rabilink-token": tokenA },
      body: JSON.stringify({ deviceId: "pc-b", deviceGuid: "guid-b", ok: true, statusCode: 400,
        headers: { "content-type": "application/json", "X-RabiRoute-Request-Id": fixtureTargetRequestId },
        bodyBase64: Buffer.from(JSON.stringify(rejection)).toString("base64") })
    });
    assert.equal(rejectionReceipt.status, 200);
    const rejectedRpc = await rejectedRpcPending;
    assert.equal(rejectedRpc.status, 400);
    assert.equal(rejectedRpc.headers.get("x-rabilink-relay-request-id"), rejectedClaim.id);
    assert.equal(rejectedRpc.headers.get("x-rabiroute-request-id"), fixtureTargetRequestId);
    assert.deepEqual(await rejectedRpc.json(), rejection);

    const eventsPath = path.join(directory, "events.jsonl");
    const logDeadline = Date.now() + 2_000;
    let startEvent, finishEvent, preflightEvent, rawLog;
    while (!(finishEvent && preflightEvent) && Date.now() < logDeadline) {
      rawLog = fs.readFileSync(eventsPath, "utf8");
      for (const line of rawLog.split("\n").slice(0, -1)) {
        const record = JSON.parse(line);
        if (record.event === "peer_rpc_proxy_rejected" && record.data?.requestId === rejectedEnvelopeId) preflightEvent = record;
        if (record.data?.requestId !== rejectedClaim.id) continue;
        if (record.event === "peer_rpc_proxy_created") startEvent = record;
        if (record.event === "peer_rpc_proxy_finished") finishEvent = record;
      }
      if (!(finishEvent && preflightEvent)) await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(preflightEvent?.data.reason, "invalid_envelope");
    assert.equal(preflightEvent?.data.relayStatus, 400);
    assert.equal(preflightEvent?.data.targetStatus, undefined);
    assert.equal(startEvent?.data.sourceScope, "application");
    assert.equal(startEvent?.data.sourceDeviceId, undefined);
    assert.equal(finishEvent?.data.targetDeviceId, "pc-b");
    assert.equal(finishEvent?.data.targetRequestId, fixtureTargetRequestId);
    assert.equal(finishEvent?.data.targetStatus, 400);
    assert.equal(finishEvent?.data.relayStatus, 400);
    assert.equal(finishEvent?.data.outcome, "target_replied");
    assert.ok(Number.isSafeInteger(finishEvent.data.durationMs) && finishEvent.data.durationMs >= 0);
    assert.ok(!rawLog.includes(tokenA));
    assert.ok(!rawLog.includes(rejection.detail));
    assert.ok(!rawLog.includes(Buffer.from(JSON.stringify(rejection)).toString("base64")));

    await register(tokenA, "pc-b", "guid-b", [], "pc");
    await register(tokenA, "pc-b", "guid-b", []); // An old request cannot clear the type.
    await register(tokenA, "terminal-a", "", [], "phone");
    await register(tokenA, "terminal-b", "", [], "glasses");
    const typedResponse = await fetch(`${baseUrl}/api/rabilink/peers?deviceId=pc-a&deviceGuid=guid-a`, {
      headers: { "x-rabilink-token": tokenA }
    });
    const typedPeers = (await typedResponse.json()).peers;
    assert.equal(typedPeers.find(peer => peer.id === "pc-b").deviceKind, "pc");
    assert.equal(typedPeers.find(peer => peer.id === "terminal-a").deviceKind, "phone");
    assert.equal(typedPeers.find(peer => peer.id === "terminal-b").deviceKind, "glasses");
    assert.equal(typedPeers.find(peer => peer.id === "pc-live").deviceKind, "unknown");
  } finally {
    child.kill();
    await new Promise(resolve => {
      if (child.exitCode != null) return resolve();
      child.once("exit", resolve);
      setTimeout(resolve, 2_000);
    });
    fs.rmSync(directory, { recursive: true, force: true });
  }
  assert.equal(stderr.includes("SyntaxError"), false, stderr);
});
