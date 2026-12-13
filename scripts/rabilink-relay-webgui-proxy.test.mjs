import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { gzipSync } from "node:zlib";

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
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (child.exitCode != null) throw new Error(`relay exited with code ${child.exitCode}`);
    try {
      if ((await fetch(`${baseUrl}/health`)).ok) return;
    } catch {
      // Relay is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("relay did not become healthy");
}

async function readUntil(reader, expected, timeoutMs = 2000) {
  const decoder = new TextDecoder();
  let text = "";
  const deadline = Date.now() + timeoutMs;
  while (!text.includes(expected)) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error(`timed out waiting for SSE text: ${expected}`);
    const result = await Promise.race([
      reader.read(),
      new Promise((_, reject) => setTimeout(() => reject(new Error(`timed out waiting for SSE text: ${expected}`)), remaining))
    ]);
    if (result.done) break;
    text += decoder.decode(result.value, { stream: true });
  }
  assert.match(text, new RegExp(expected));
  return text;
}

async function withProxyFixture(run, { prepare } = {}) {
  const fixturePassword = "Proxy-test-" + randomBytes(24).toString("base64url");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "rabilink-relay-webgui-proxy-"));
  const dataDirectory = path.join(directory, "data");
  const webguiDirectory = path.join(directory, "webgui");
  fs.mkdirSync(webguiDirectory, { recursive: true });
  fs.writeFileSync(path.join(webguiDirectory, "index.html"), "<!doctype html><html><head></head><body>WebGUI</body></html>");
  prepare?.(dataDirectory, webguiDirectory);

  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.resolve("scripts/rabilink-relay-server.mjs")], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(port),
      RABILINK_RELAY_DATA_DIR: dataDirectory,
      RABILINK_RELAY_WEBGUI_DIST_DIR: webguiDirectory,
      RABILINK_RELAY_WEBGUI_REQUEST_WAIT_MS: "5000",
      RABILINK_RELAY_WEBGUI_BODY_MAX_BYTES: String(1024 * 1024)
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });

  try {
    await waitForHealth(baseUrl, child);
    const accountResponse = await fetch(`${baseUrl}/manage/api/accounts`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "proxy-test", password: fixturePassword })
    });
    assert.equal(accountResponse.status, 200);
    const cookie = String(accountResponse.headers.get("set-cookie") || "").split(";")[0];

    const appResponse = await fetch(`${baseUrl}/manage/api/apps`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ name: "Proxy app" })
    });
    assert.equal(appResponse.status, 200);
    const { id: appId, token } = (await appResponse.json()).app;
    const workerQuery = "deviceId=pc-proxy&deviceGuid=guid-proxy&deviceName=Proxy%20PC&capabilities=webgui";
    const workerHeaders = { "x-rabilink-token": token };
    assert.equal((await fetch(`${baseUrl}/worker/webgui-requests?${workerQuery}&waitMs=0`, { headers: workerHeaders })).status, 200);

    const remotePrefix = `${baseUrl}/manage/proxy-test/guid-proxy`;
    await run({ baseUrl, cookie, appId, token, workerQuery, workerHeaders, dataDirectory, remotePrefix, fixturePassword });
  } finally {
    child.kill();
    await new Promise((resolve) => {
      if (child.exitCode != null) return resolve();
      child.once("exit", resolve);
      setTimeout(resolve, 2000);
    });
    fs.rmSync(directory, { recursive: true, force: true });
  }
  assert.equal(stderr.includes("SyntaxError"), false, stderr);
}

const rewrittenAsset = "route-static-abcdef12.js";
const unchangedAsset = "plain-static-abcdef12.css";
const unchangedAssetText = ".example{display:flex}\n".repeat(1200);
const assetText = 'const icon = "/assets/icon.svg";\n' + "// Script content\n".repeat(1200);

function prepareStaticAssets(_dataDir, webguiDirectory) {
  const assets = path.join(webguiDirectory, "assets");
  fs.mkdirSync(assets);
  fs.writeFileSync(path.join(assets, rewrittenAsset), assetText);
  const asset = path.join(assets, unchangedAsset);
  fs.writeFileSync(asset, unchangedAssetText);
  fs.writeFileSync(asset + ".gz", gzipSync("stale sidecar unrelated to the published CSS"));
  const later = new Date(Date.now() + 10_000);
  fs.utimesSync(asset + ".gz", later, later);
}

test("remote static assets revalidate per credential, prefix and content encoding", () =>
  withProxyFixture(async ({ cookie, remotePrefix }) => {
    const url = remotePrefix + "/assets/" + rewrittenAsset;
    const prefix = new URL(remotePrefix).pathname;
    const request = (acceptEncoding, extra = {}, method = "GET") =>
      fetch(url, { method, headers: { cookie, "accept-encoding": acceptEncoding, ...extra } });
    const identity = await request("gzip;q=0, *;q=1");
    assert.equal(identity.status, 200);
    assert.equal(identity.headers.get("content-encoding"), null);
    assert.match(identity.headers.get("cache-control"), /private, no-cache/);
    assert.match(identity.headers.get("vary"), /Cookie/i);
    assert.match(identity.headers.get("vary"), /Authorization/i);
    assert.match(identity.headers.get("vary"), /Accept-Encoding/i);
    const identityTag = identity.headers.get("etag");
    assert.match(identityTag, /^"[a-f0-9]{64}"$/);
    const identityText = await identity.text();
    assert.equal(identityText, assetText.replace("/assets/", prefix + "/assets/"));

    const zipped = await request("GZIP;q=1");
    assert.equal(zipped.status, 200);
    assert.equal(zipped.headers.get("content-encoding"), "gzip");
    const zippedTag = zipped.headers.get("etag");
    assert.notEqual(zippedTag, identityTag);
    assert.equal(zippedTag, `"${createHash("sha256").update(gzipSync(identityText)).digest("hex")}"`);
    assert.equal(await zipped.text(), identityText);
    const fromIdentity = await request("gzip", { "if-none-match": identityTag });
    assert.equal(fromIdentity.status, 200);
    await fromIdentity.arrayBuffer();
    const gone = await request("gzip", { "if-none-match": `"wrong", W/${zippedTag}` });
    assert.equal(gone.status, 304);
    assert.equal(gone.headers.get("etag"), zippedTag);
    assert.equal(gone.headers.get("vary"), zipped.headers.get("vary"));
    assert.equal(await gone.text(), "");

    const head = await request("gzip", {}, "HEAD");
    assert.equal(head.status, 200);
    assert.equal(head.headers.get("etag"), zippedTag);
    assert.equal(head.headers.get("content-length"), zipped.headers.get("content-length"));
    assert.equal(await head.text(), "");
    const unauthorized = await fetch(url, { redirect: "manual", headers: { "if-none-match": zippedTag } });
    assert.equal(unauthorized.status, 302);
    const wrongAccount = await fetch(url.replace("/proxy-test/", "/other-account/"), {
      redirect: "manual", headers: { cookie, "if-none-match": zippedTag }
    });
    assert.equal(wrongAccount.status, 302);

    const alias = remotePrefix.replace("guid-proxy", "pc-proxy");
    const aliasResponse = await fetch(alias + "/assets/" + rewrittenAsset, {
      headers: { cookie, "accept-encoding": "identity", "if-none-match": identityTag }
    });
    assert.equal(aliasResponse.status, 200);
    assert.notEqual(aliasResponse.headers.get("etag"), identityTag);
    assert.equal(await aliasResponse.text(), assetText.replace("/assets/", new URL(alias).pathname + "/assets/"));
  }, { prepare: prepareStaticAssets }));

test("a newer mismatched gzip sidecar cannot replace the published WebGUI asset", () =>
  withProxyFixture(async ({ cookie, remotePrefix }) => {
    const response = await fetch(remotePrefix + "/assets/" + unchangedAsset,
      { headers: { cookie, "accept-encoding": "gzip" } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-encoding"), "gzip");
    assert.equal(await response.text(), unchangedAssetText);
  }, { prepare: prepareStaticAssets }));

test("history invalidation follows each authenticated connection's app scope", () =>
  withProxyFixture(async ({ baseUrl, cookie, workerHeaders }) => {
    const otherApp = await fetch(`${baseUrl}/manage/api/apps`, {
      method: "POST", headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "Other history app" })
    });
    assert.equal(otherApp.status, 200);
    const otherHeaders = { "x-rabilink-token": (await otherApp.json()).app.token };
    const newWorker = await fetch(`${baseUrl}/worker/webgui-requests?deviceId=pc-other&deviceGuid=guid-other&capabilities=webgui&waitMs=0`, { headers: otherHeaders });
    assert.equal(newWorker.status, 200);
    await newWorker.json();
    const controller = new AbortController();
    const connect = headers => fetch(`${baseUrl}/api/rabilink/events`, { headers, signal: controller.signal });
    try {
      const [first, second] = await Promise.all([connect(workerHeaders), connect(otherHeaders)]);
      assert.equal(first.status, 200);
      assert.equal(second.status, 200);
      const reader = first.body.getReader();
      const otherReader = second.body.getReader();
      await Promise.all([readUntil(reader, "event: ready"), readUntil(otherReader, "event: ready")]);
      const publish = (headers, workerId, workerGuid) => fetch(`${baseUrl}/worker/webgui-events`, {
        method: "POST", headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ deviceId: workerId, deviceGuid: workerGuid, streamPath: "/api/events",
          deliveryChannel: "connection", eventType: "persona_chat_history_invalidated", data: { workerId, workerGuid } })
      });
      assert.equal((await publish(otherHeaders, "pc-proxy", "guid-proxy")).status, 403);
      assert.equal((await publish(workerHeaders, "pc-proxy", "guid-proxy")).status, 202);
      assert.equal((await publish(otherHeaders, "pc-other", "guid-other")).status, 202);
      const [firstText, secondText] = await Promise.all([
        readUntil(reader, '"workerGuid":"guid-proxy"'), readUntil(otherReader, '"workerGuid":"guid-other"')
      ]);
      const frame = firstText.match(/event: persona_chat_history_invalidated\ndata: ([^\n]+)/);
      assert.ok(frame);
      const { type, time, ...owner } = JSON.parse(frame[1]);
      assert.equal(type, "persona_chat_history_invalidated");
      assert.ok(Number.isFinite(Date.parse(time)));
      assert.deepEqual(owner, { workerId: "pc-proxy", workerGuid: "guid-proxy" });
      assert.doesNotMatch(secondText, /guid-proxy/);
    } finally {
      controller.abort();
    }
  }));

test("rotating the app credential closes an open mobile settings stream immediately", () =>
  withProxyFixture(async ({ baseUrl, cookie, appId, workerHeaders }) => {
    const issue = await fetch(`${baseUrl}/api/rabilink/mobile/web-session`, {
      method: "POST",
      headers: { ...workerHeaders, "content-type": "application/json" },
      body: JSON.stringify({ targetDeviceId: "pc-proxy" })
    });
    assert.equal(issue.status, 200);
    const { data } = await issue.json();
    const response = await fetch(`${baseUrl}${data.path}api/events`, {
      headers: { cookie: `__Secure-rabilink_mobile_settings=${data.secret}` },
      signal: AbortSignal.timeout(3000)
    });
    assert.equal(response.status, 200);
    const reader = response.body.getReader();
    try {
      await readUntil(reader, "event: ready");
      const revoked = await fetch(`${baseUrl}/manage/api/apps/${encodeURIComponent(appId)}`, {
        method: "PATCH",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({ regenerateToken: true })
      });
      assert.equal(revoked.status, 200);
      assert.equal((await reader.read()).done, true);
    } finally {
      await reader.cancel().catch(() => {});
    }
  }));

test("model API forwards only inference requests and keeps the Bearer key out of logs", () =>
  withProxyFixture(async ({ baseUrl, workerHeaders, dataDirectory, fixturePassword }) => {
    const guid = "4c399856-0741-47cd-b550-67eb6a16ca30";
    const worker = new URLSearchParams({ deviceId: "model-host", deviceGuid: guid, capabilities: "webgui,model-api-v1", waitMs: "0" });
    const login = await fetch(baseUrl + "/api/rabilink/host-account/login", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "proxy-test", password: fixturePassword,
        deviceId: "model-host", deviceGuid: guid, deviceName: "Model host" })
    });
    assert.equal(login.status, 200);
    const pcHeaders = { "x-rabilink-token": (await login.json()).data.token };
    const claims = () => fetch(`${baseUrl}/worker/webgui-requests?${worker}`, { headers: pcHeaders });
    assert.equal((await claims()).status, 200);
    const modelUrl = `${baseUrl}/api/rabilink/model-api/${guid}`;
    const authorization = "Bearer rrm_" + "a".repeat(32) + "." + "b".repeat(64);
    assert.equal((await fetch(modelUrl + "/models")).status, 401);
    assert.equal((await fetch(modelUrl + "/api/model-services/api-management", { headers: { authorization } })).status, 404);
    assert.equal((await fetch(modelUrl + "/models?key=test", { headers: { authorization } })).status, 400);
    assert.equal((await fetch(modelUrl + "/models?view=jobs&view=jobs", { headers: { authorization } })).status, 400);
    const portal = await fetch(baseUrl + "/api/rabilink/model-history/");
    assert.equal(portal.status, 200);
    assert.match(portal.headers.get("content-security-policy"), /frame-ancestors 'none'/);
    assert.match(await portal.text(), /生成记录/);
    const preflight = await fetch(modelUrl + "/models?view=jobs", {
      method: "OPTIONS", headers: { origin: "https://portal.example", "access-control-request-headers": "authorization" },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-origin"), "*");

    worker.set("waitMs", "1500");
    const history = fetch(modelUrl + "/models?view=jobs&status=active&limit=24", {
      headers: { authorization, origin: "https://portal.example" },
    });
    const historyClaim = (await (await claims()).json()).requests[0];
    assert.equal(historyClaim.path, "/api/model-inference/v1/models?view=jobs&status=active&limit=24");
    assert.equal(historyClaim.externalModelAuthorization, authorization);
    assert.equal((await fetch(`${baseUrl}/worker/webgui-requests/${historyClaim.id}/response`, {
      method: "POST", headers: { ...pcHeaders, "content-type": "application/json" },
      body: JSON.stringify({ statusCode: 200, deviceId: "model-host", deviceGuid: guid,
        headers: { "content-type": "application/json" }, bodyBase64: Buffer.from('{"jobs":[]}').toString("base64") }),
    })).status, 200);
    const historyResponse = await history;
    assert.equal(historyResponse.headers.get("access-control-allow-origin"), "*");
    assert.deepEqual(await historyResponse.json(), { jobs: [] });

    const request = fetch(modelUrl + "/videos/ea2576dd-719b-4ee7-9cb9-1abe009e5a2a/content", {
      headers: { authorization, range: "bytes=1-3", cookie: "fixture-secret=external",
        "x-forwarded-for": "192.0.2.42", "x-rabilink-model-caller-ip": "198.51.100.50" }
    });
    const claim = (await (await claims()).json()).requests[0];
    assert.equal(claim.path, "/api/model-inference/v1/videos/ea2576dd-719b-4ee7-9cb9-1abe009e5a2a/content");
    assert.equal(claim.externalModelAuthorization, authorization);
    assert.equal(claim.externalModelCallerIp, "192.0.2.42");
    assert.equal(claim.headers["x-rabilink-model-caller-ip"], undefined);
    assert.equal(claim.headers.range, "bytes=1-3");
    assert.equal(claim.headers.cookie, undefined);
    assert.equal(claim.headers.authorization, undefined);
    const finish = (deviceGuid, tokenHeaders = pcHeaders) => fetch(`${baseUrl}/worker/webgui-requests/${claim.id}/response`, {
      method: "POST", headers: { ...tokenHeaders, "content-type": "application/json" },
      body: JSON.stringify({ statusCode: 206, deviceId: "model-host", deviceGuid,
        headers: { "content-type": "video/mp4", "content-range": "bytes 1-3/10" },
        bodyBase64: Buffer.from("123").toString("base64") })
    });
    assert.equal((await finish("another-host")).status, 403);
    assert.equal((await finish(guid, workerHeaders)).status, 403);
    assert.equal((await finish(guid)).status, 200);
    const result = await request;
    assert.equal(result.status, 206);
    assert.equal(result.headers.get("content-range"), "bytes 1-3/10");
    assert.equal(await result.text(), "123");
    const accountLogs = path.join(dataDirectory, "account-logs");
    for (const file of [path.join(dataDirectory, "events.jsonl"),
      ...fs.readdirSync(accountLogs).filter(name => name.endsWith(".jsonl")).map(name => path.join(accountLogs, name))]) {
      const log = fs.readFileSync(file, "utf8");
      assert.ok(!log.includes(authorization));
      assert.ok(!log.includes("192.0.2.42"));
    }
  }));

test("only a registered PC can stage media for a provider, and capability URLs expire", () =>
  withProxyFixture(async ({ baseUrl, workerHeaders, dataDirectory, fixturePassword }) => {
    const route = baseUrl + "/api/rabilink/model-inputs";
    const media = Buffer.from("synthetic test image bytes");
    const submit = (headers = {}, contentType = "image/png") =>
      fetch(route, { method: "POST", headers: { ...headers, "content-type": contentType }, body: media });
    assert.equal((await submit()).status, 403);
    assert.equal((await submit(workerHeaders)).status, 403);
    const login = await fetch(baseUrl + "/api/rabilink/host-account/login", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "proxy-test", password: fixturePassword, deviceId: "model-input-host",
        deviceGuid: "2c399856-0741-47cd-b550-67eb6a16ca30", deviceName: "Model input host" })
    });
    assert.equal(login.status, 200);
    const pc = { "x-rabilink-token": (await login.json()).data.token };
    assert.equal((await submit(pc, "text/html")).status, 415);
    const receipt = await submit(pc);
    assert.equal(receipt.status, 201);
    const { path: relative } = await receipt.json();
    assert.match(relative, /^\/api\/rabilink\/model-inputs\/[a-f0-9]{64}\.png$/);
    const head = await fetch(baseUrl + relative, { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get("content-length"), String(media.length));
    const input = await fetch(baseUrl + relative);
    assert.equal(input.headers.get("content-type"), "image/png");
    assert.match(input.headers.get("cache-control"), /no-store/);
    assert.deepEqual(Buffer.from(await input.arrayBuffer()), media);
    assert.equal((await fetch(route + "/" + "0".repeat(64) + ".png")).status, 404);
    const old = new Date(Date.now() - 25 * 3600_000);
    fs.utimesSync(path.join(dataDirectory, "device-media", ".model-inputs", path.basename(relative)), old, old);
    assert.equal((await fetch(baseUrl + relative)).status, 404);
  }));

test("startup expires inaccessible model inputs without pruning recent model inputs or current chat media", () =>
  withProxyFixture(async ({ dataDirectory }) => {
    const media = path.join(dataDirectory, "device-media");
    assert.equal(fs.existsSync(path.join(media, ".model-inputs", "old.png")), false);
    assert.equal(fs.existsSync(path.join(media, ".model-inputs", "recent.png")), true);
    assert.equal(fs.existsSync(path.join(media, "chat-fixture", "old.png")), true);
  }, { prepare(dataDirectory) {
    const media = path.join(dataDirectory, "device-media");
    for (const dir of [".model-inputs", "chat-fixture"]) {
      fs.mkdirSync(path.join(media, dir), { recursive: true });
      const fixture = path.join(media, dir, "old.png");
      fs.writeFileSync(fixture, "synthetic bytes");
      const old = new Date(Date.now() - 25 * 3600_000);
      fs.utimesSync(fixture, old, old);
    }
    fs.writeFileSync(path.join(media, ".model-inputs", "recent.png"), "synthetic bytes");
  } }));

test("remote WebGUI proxies authenticated media ranges and isolated hot SSE channels", () =>
  withProxyFixture(async ({ baseUrl, cookie, workerQuery, workerHeaders, dataDirectory, remotePrefix }) => {
    const searchPath = '/api/roles/synthetic-role/message-endpoint-history?query=synthetic-secret-query&budgetMs=700';
    const searchPromise = fetch(remotePrefix + searchPath, { headers: { cookie } });
    const searchClaim = (await (await fetch(`${baseUrl}/worker/webgui-requests?${workerQuery}&limit=1&waitMs=500`, { headers: workerHeaders })).json()).requests[0];
    assert.equal(searchClaim.path, searchPath, 'wire parameters remain intact');
    assert.equal(searchClaim.singleAttempt, true);
    assert.ok(searchClaim.remainingBudgetMs > 0 && searchClaim.remainingBudgetMs <= 700);
    const finishSearch = body => fetch(`${baseUrl}/worker/webgui-requests/${encodeURIComponent(searchClaim.id)}/response`, {
      method: 'POST', headers: { ...workerHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ ...body, deviceId: 'pc-proxy', deviceGuid: 'guid-proxy' })
    });
    assert.equal((await finishSearch({ ok: true, statusCode: 200, headers: { 'content-type': 'application/json' }, bodyBase64: Buffer.from('{"entries":[]}').toString('base64') })).status, 200);
    assert.deepEqual(await (await searchPromise).json(), { entries: [] });
    const expiredStart = performance.now();
    const expired = await fetch(remotePrefix + searchPath.replace('700', '200'), { headers: { cookie } });
    assert.equal(expired.status, 503);
    const expiredBody = await expired.json();
    assert.equal(expiredBody.errorCode, 'SEARCH_DEADLINE_EXCEEDED');
    assert.ok(performance.now() - expiredStart < 1500, 'Relay queue consumes the original short budget');
    const noReplay = (await (await fetch(`${baseUrl}/worker/webgui-requests?${workerQuery}&waitMs=0`, { headers: workerHeaders })).json()).requests;
    assert.equal(noReplay.some(request => request.id === expiredBody.requestId), false);
    const late = await fetch(`${baseUrl}/worker/webgui-requests/${encodeURIComponent(expiredBody.requestId)}/response`, {
      method: 'POST', headers: { ...workerHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ ok: true, statusCode: 200, bodyBase64: Buffer.from('{}').toString('base64'), deviceId: 'pc-proxy', deviceGuid: 'guid-proxy' })
    });
    assert.equal(late.status, 200);
    assert.equal((await late.json()).request.status, 'failed', 'late responses cannot resurrect an expired search');
    await new Promise(resolve => setTimeout(resolve, 100));
    for (const logFile of [path.join(dataDirectory, 'events.jsonl'), ...fs.readdirSync(path.join(dataDirectory, 'account-logs')).map(name => path.join(dataDirectory, 'account-logs', name))]) {
      const raw = fs.readFileSync(logFile, 'utf8');
      assert.equal(raw.includes('synthetic-secret-query'), false);
      assert.equal(raw.includes('synthetic-role'), false);
    }
    const mediaPromise = fetch(`${remotePrefix}/api/roles/Rabi/plans/plan-a/attachments/video-a`, {
      headers: { cookie, range: "bytes=0-3" }
    });
    const claimResponse = await fetch(
      `${baseUrl}/worker/webgui-requests?deviceId=pc-proxy&deviceGuid=guid-proxy&deviceName=Proxy%20PC&waitMs=1000&capabilities=webgui`,
      { headers: workerHeaders }
    );
    assert.equal(claimResponse.status, 200);
    const claimed = (await claimResponse.json()).requests[0];
    assert.ok(claimed);
    const mediaBody = Buffer.from("test", "utf8");
    const finishResponse = await fetch(`${baseUrl}/worker/webgui-requests/${encodeURIComponent(claimed.id)}/response`, {
      method: "POST",
      headers: { ...workerHeaders, "content-type": "application/json" },
      body: JSON.stringify({
        ok: true,
        statusCode: 206,
        headers: {
          "content-type": "video/mp4",
          "accept-ranges": "bytes",
          "content-range": "bytes 0-3/10"
        },
        bodyBase64: mediaBody.toString("base64"),
        deviceId: "pc-proxy",
        deviceGuid: "guid-proxy"
      })
    });
    assert.equal(finishResponse.status, 200);
    assert.equal(claimed.headers.range, "bytes=0-3");

    const mediaResponse = await mediaPromise;
    assert.equal(mediaResponse.status, 206);
    assert.equal(mediaResponse.headers.get("accept-ranges"), "bytes");
    assert.equal(mediaResponse.headers.get("content-range"), "bytes 0-3/10");
    assert.deepEqual(Buffer.from(await mediaResponse.arrayBuffer()), mediaBody);

    const eventController = new AbortController();
    const eventTimer = setTimeout(() => eventController.abort(), 2000);
    const eventResponse = await fetch(`${remotePrefix}/api/events`, {
      headers: { cookie },
      signal: eventController.signal
    });
    clearTimeout(eventTimer);
    assert.equal(eventResponse.status, 200);
    assert.match(eventResponse.headers.get("content-type") || "", /text\/event-stream/);
    const reader = eventResponse.body.getReader();
    await readUntil(reader, "event: ready");

    const speechEventController = new AbortController();
    const speechEventTimer = setTimeout(() => speechEventController.abort(), 2000);
    const speechEventResponse = await fetch(`${remotePrefix}/api/speech/events`, {
      headers: { cookie },
      signal: speechEventController.signal
    });
    clearTimeout(speechEventTimer);
    assert.equal(speechEventResponse.status, 200);
    assert.match(speechEventResponse.headers.get("content-type") || "", /text\/event-stream/);
    const speechReader = speechEventResponse.body.getReader();
    await readUntil(speechReader, "event: ready");

    const publishResponse = await fetch(`${baseUrl}/worker/webgui-events`, {
      method: "POST",
      headers: { ...workerHeaders, "content-type": "application/json" },
      body: JSON.stringify({
        deviceId: "pc-proxy",
        deviceGuid: "guid-proxy",
        streamPath: "/api/events",
        eventType: "gateway_status",
        data: { gatewayId: "route-a", running: true }
      })
    });
    assert.equal(publishResponse.status, 202);
    await readUntil(reader, "event: gateway_status");

    const speechPublishResponse = await fetch(`${baseUrl}/worker/webgui-events`, {
      method: "POST",
      headers: { ...workerHeaders, "content-type": "application/json" },
      body: JSON.stringify({
        deviceId: "pc-proxy",
        deviceGuid: "guid-proxy",
        streamPath: "/api/speech/events",
        eventType: "speech_status",
        data: { state: "ready" }
      })
    });
    assert.equal(speechPublishResponse.status, 202);
    await readUntil(speechReader, "event: speech_status");
    await reader.cancel();
    await speechReader.cancel();

    const oversizedResponse = await fetch(`${baseUrl}/worker/webgui-requests/oversized/response`, {
      method: "POST",
      headers: { ...workerHeaders, "content-type": "application/json" },
      body: JSON.stringify({ bodyBase64: "A".repeat(3 * 1024 * 1024) })
    });
    assert.equal(oversizedResponse.status, 413);

    const failedProxyPromise = fetch(`${remotePrefix}/api/meta`, {
      headers: { cookie, accept: "application/json" }
    });
    const failedClaimResponse = await fetch(
      `${baseUrl}/worker/webgui-requests?deviceId=pc-proxy&deviceGuid=guid-proxy&deviceName=Proxy%20PC&waitMs=1000&capabilities=webgui`,
      { headers: workerHeaders }
    );
    const failedClaim = (await failedClaimResponse.json()).requests[0];
    assert.ok(failedClaim);
    const failedFinishResponse = await fetch(`${baseUrl}/worker/webgui-requests/${encodeURIComponent(failedClaim.id)}/response`, {
      method: "POST",
      headers: { ...workerHeaders, "content-type": "application/json" },
      body: JSON.stringify({
        ok: false,
        statusCode: 502,
        error: "connect ECONNREFUSED 127.0.0.1:8790",
        deviceId: "pc-proxy",
        deviceGuid: "guid-proxy"
      })
    });
    assert.equal(failedFinishResponse.status, 200);

    const failedProxyResponse = await failedProxyPromise;
    assert.equal(failedProxyResponse.status, 502);
    assert.match(failedProxyResponse.headers.get("content-type") || "", /application\/json/);
    assert.equal(failedProxyResponse.headers.get("x-rabiroute-error-code"), "RABI_PC_WEBGUI_UNAVAILABLE");
    assert.equal(failedProxyResponse.headers.get("retry-after"), "3");
    const failedProxyBody = await failedProxyResponse.json();
    assert.deepEqual(failedProxyBody, {
      code: -1,
      ok: false,
      error: "RABI_PC_WEBGUI_UNAVAILABLE",
      stage: "pc_webgui_proxy",
      retryable: true,
      request_id: failedClaim.id,
      message: "Rabi PC 本机 Manager/WebGUI 未能返回请求。请检查 PC 健康守护和 Manager 诊断后重试。"
    });
  }));

test("mobile settings reuse the app connection with a private session for one computer", () =>
  withProxyFixture(async ({ baseUrl, cookie, token, workerQuery, workerHeaders, dataDirectory, remotePrefix }) => {
    const issueUrl = `${baseUrl}/api/rabilink/mobile/web-session`;
    const issue = (targetDeviceId, headers = workerHeaders, url = issueUrl, targetDeviceGuid) => fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ targetDeviceId, targetDeviceGuid })
    });
    assert.equal((await issue('pc-proxy', {}, `${issueUrl}?token=${encodeURIComponent(token)}`)).status, 401);
    assert.equal((await issue('pc-proxy', { cookie })).status, 401);
    assert.equal((await issue('other-app-pc')).status, 404);
    const changed = await issue('pc-proxy', workerHeaders, issueUrl, 'old-worker');
    assert.equal(changed.status, 409);
    assert.deepEqual(await changed.json(), { code: 'API_CONNECTION_TARGET_CHANGED' });
    assert.equal((await issue('guid-proxy', workerHeaders, issueUrl, 'guid-proxy')).status, 409);
    const open = await issue('pc-proxy', workerHeaders, issueUrl, 'guid-proxy');
    assert.equal(open.status, 200);
    assert.equal(open.headers.get('cache-control'), 'no-store');
    const { data: session } = await open.json();
    assert.equal(session.targetDeviceId, 'pc-proxy');
    assert.equal(session.targetDeviceGuid, 'guid-proxy');
    const scopedUrl = baseUrl + session.path;
    const scopedHeaders = { cookie: `__Secure-rabilink_mobile_settings=${session.secret}` };
    const otherSession = (await (await issue('pc-proxy')).json()).data;
    assert.equal((await fetch(baseUrl + otherSession.path, { headers: scopedHeaders })).status, 401);
    assert.equal((await fetch(scopedUrl)).status, 401);
    assert.equal((await fetch(scopedUrl, { headers: { cookie } })).status, 401);
    assert.equal((await fetch(remotePrefix + '/', { headers: scopedHeaders, redirect: 'manual' })).status, 302);
    assert.equal((await fetch(scopedUrl + 'reports/snapshot.html', { headers: scopedHeaders })).status, 404);
    const scopedShell = await fetch(scopedUrl, { headers: scopedHeaders });
    assert.equal(scopedShell.status, 200);
    assert.equal(scopedShell.headers.get('referrer-policy'), 'no-referrer');
    const shellHtml = await scopedShell.text();
    assert.ok(shellHtml.includes(`<base href="${session.path}">`));
    assert.ok(!shellHtml.includes(session.secret) && !shellHtml.includes(token));

    const roleApi = scopedUrl + 'api/roles/Synthetic/configuration';
    const submitHeaders = { ...scopedHeaders, 'content-type': 'application/octet-stream', 'idempotency-key': 'profile-1' };
    const body = Buffer.alloc(300 * 1024, 42);
    assert.equal((await fetch(roleApi, { method: 'PATCH', headers: { ...submitHeaders, origin: 'https://other.invalid' }, body })).status, 403);
    const save = () => fetch(roleApi, { method: 'PATCH', headers: { ...submitHeaders, origin: baseUrl }, body });
    const savePromise = save();
    const mobileClaim = (await (await fetch(
      `${baseUrl}/worker/webgui-requests?${workerQuery}&limit=1&waitMs=1000`,
      { headers: workerHeaders }
    )).json()).requests[0];
    assert.equal(mobileClaim.path, '/api/roles/Synthetic/configuration');
    assert.equal(mobileClaim.publicApiTransport, true);
    assert.equal(mobileClaim.targetDeviceId, 'pc-proxy');
    assert.equal(mobileClaim.headers['idempotency-key'], 'profile-1');
    assert.equal(mobileClaim.headers.cookie, undefined);
    assert.deepEqual(Buffer.from(mobileClaim.bodyBase64, 'base64'), body);
    const done = await fetch(`${baseUrl}/worker/webgui-requests/${encodeURIComponent(mobileClaim.id)}/response`, {
      method: 'POST', headers: { ...workerHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ ok: true, statusCode: 200,
        headers: { 'content-type': 'application/json', 'set-cookie': 'private=123' },
        bodyBase64: Buffer.from('{"saved":true}').toString('base64'), deviceId: 'pc-proxy', deviceGuid: 'guid-proxy' })
    });
    assert.equal(done.status, 200);
    const saved = await savePromise;
    assert.equal(saved.status, 200);
    assert.equal(saved.headers.get('set-cookie'), null);
    assert.deepEqual(await saved.json(), { saved: true });
    const repeated = await save();
    assert.equal(repeated.status, 503);
    assert.equal((await repeated.json()).code, 'API_READBACK_REQUIRED');

    const storeFile = path.join(dataDirectory, 'apps.json');
    const store = JSON.parse(fs.readFileSync(storeFile, 'utf8'));
    store.apps.find(app => app.token === token).enabled = false;
    fs.writeFileSync(storeFile, JSON.stringify(store));
    assert.equal((await fetch(scopedUrl, { headers: scopedHeaders })).status, 401);
    assert.equal((await issue('pc-proxy')).status, 401);
  }));
