import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type IncomingHttpHeaders, type IncomingMessage } from "node:http";
import test from "node:test";
import { createCodexDesktopRepairOperations, localDesktopRepairRequest } from "./codexDesktopRepairOperations.js";

function request(remoteAddress: string, localAddress: string, headers: IncomingHttpHeaders): IncomingMessage {
  return { socket: { remoteAddress, localAddress, localPort: 3801 }, headers } as IncomingMessage;
}

test("Codex repair accepts same-origin confirmation from the computer's own HTTP LAN address", () => {
  const ip = "192.0.2.10";
  const headers = { host: `${ip}:3801`, origin: `http://${ip}:3801` };
  const local = request(`::ffff:${ip}`, ip, headers);
  assert.equal(localDesktopRepairRequest(local, "read"), true);
  assert.equal(localDesktopRepairRequest(local, "browser"), true);
  assert.equal(localDesktopRepairRequest(request("192.0.2.11", ip, headers), "browser"), false);

  for (const override of [
    { origin: undefined },
    { origin: "http://other.example" },
    { origin: `https://${ip}:3801` },
    { "sec-fetch-site": "cross-site" },
    { "x-rabiroute-peer-proxy": "1" },
    { host: "other.example:3801", origin: "http://other.example:3801" },
    { host: `${ip}:3802`, origin: `http://${ip}:3802` }
  ]) {
    assert.equal(localDesktopRepairRequest(request(ip, ip, { ...headers, ...override }), "browser"), false, JSON.stringify(override));
  }
});

test("Codex repair requires loopback browser metadata and rejects forwarded traffic", () => {
  for (const [ip, authority] of [["127.0.0.1", "localhost"], ["::1", "[::1]"]]) {
    const headers = { host: `${authority}:3801`, origin: `http://${authority}:3801` };
    assert.equal(localDesktopRepairRequest(request(ip, ip, headers), "read"), true);
    assert.equal(localDesktopRepairRequest(request(ip, ip, headers), "browser"), false);
    assert.equal(localDesktopRepairRequest(request(ip, ip, { ...headers, "sec-fetch-site": "same-origin" }), "browser"), true);
    assert.equal(localDesktopRepairRequest(request(ip, ip, { ...headers, "x-rabilink-tunnel-local": "1" }), "read"), false);
  }
});

test("automatic repair only accepts a native loopback caller", () => {
  const headers = { host: "127.0.0.1:3801" };
  assert.equal(localDesktopRepairRequest(request("127.0.0.1", "127.0.0.1", headers), "tray"), true);
  for (const extra of [{ origin: "http://127.0.0.1:3801" }, { "sec-fetch-site": "same-origin" }, { "x-rabilink-tunnel-local": "1" }]) {
    assert.equal(localDesktopRepairRequest(request("127.0.0.1", "127.0.0.1", { ...headers, ...extra }), "tray"), false);
  }
  const ip = "192.0.2.10";
  assert.equal(localDesktopRepairRequest(request(ip, ip, { ...headers, host: ip + ":3801" }), "tray"), false);
});

test("tray repair checks the lifecycle identity from its own Manager listener", { skip: process.platform !== "win32" }, async () => {
  const identity = { applicationGenerationId: "generation-current", managerInstanceId: "manager-current",
    localInstanceId: "device-not-manager" };
  let readOnly = true;
  const automatic = createCodexDesktopRepairOperations({ pluginDirectory: ".", signal: new AbortController().signal,
    withDesktopChange: work => work(),
    desktopReady: async () => { throw new Error("Read-only requests must not probe Desktop"); }, readOnly: () => readOnly })
    .find(operation => operation.contract.operationId.endsWith(".before-delivery"))!;
  const server = createServer(async (request, response) => {
    if (request.url === "/meta") {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(identity));
      return;
    }
    const result = await automatic.handler!({ request, response, url: new URL(request.url!, baseUrl), path: {}, query: {}, body: { automatic: request.headers["x-test-background"] === "yes" } });
    response.writeHead(result.status, { "content-type": "application/json" }).end(JSON.stringify(result.body));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const endpoint = new URL(automatic.contract.pathTemplate, baseUrl);
  const prepare = (generation: string, manager: string, background = false) => fetch(endpoint, { method: "POST",
    headers: { "x-test-background": background ? "yes" : "no", "x-rabiroute-expected-application-generation-id": generation,
      "x-rabiroute-expected-manager-instance-id": manager } });
  try {
    const current = await prepare(identity.applicationGenerationId, identity.managerInstanceId);
    assert.equal(current.status, 200);
    assert.deepEqual(await current.json(), { code: 0, data: null });
    readOnly = false;
    const background = await prepare(identity.applicationGenerationId, identity.managerInstanceId, true);
    assert.equal(background.status, 200);
    assert.deepEqual(await background.json(), { code: 0, data: { state: "waiting_for_recovery" } });
    for (const [generation, manager] of [["previous", identity.managerInstanceId],
      [identity.applicationGenerationId, identity.localInstanceId]]) {
      const stale = await prepare(generation, manager);
      assert.equal(stale.status, 409);
      await stale.json();
    }
  } finally {
    server.close();
    await once(server, "close");
  }
});
