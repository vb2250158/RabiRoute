import assert from "node:assert/strict";
import type { IncomingHttpHeaders, IncomingMessage } from "node:http";
import test from "node:test";
import { localDesktopRepairRequest } from "./codexDesktopRepairOperations.js";

function request(remoteAddress: string, localAddress: string, headers: IncomingHttpHeaders): IncomingMessage {
  return { socket: { remoteAddress, localAddress, localPort: 3801 }, headers } as IncomingMessage;
}

test("Codex repair accepts same-origin confirmation from the computer's own HTTP LAN address", () => {
  const ip = "192.0.2.10";
  const headers = { host: `${ip}:3801`, origin: `http://${ip}:3801` };
  const local = request(`::ffff:${ip}`, ip, headers);
  assert.equal(localDesktopRepairRequest(local, false), true);
  assert.equal(localDesktopRepairRequest(local, true), true);
  assert.equal(localDesktopRepairRequest(request("192.0.2.11", ip, headers), true), false);

  for (const override of [
    { origin: undefined },
    { origin: "http://other.example" },
    { origin: `https://${ip}:3801` },
    { "sec-fetch-site": "cross-site" },
    { "x-rabiroute-peer-proxy": "1" },
    { host: "other.example:3801", origin: "http://other.example:3801" },
    { host: `${ip}:3802`, origin: `http://${ip}:3802` }
  ]) {
    assert.equal(localDesktopRepairRequest(request(ip, ip, { ...headers, ...override }), true), false, JSON.stringify(override));
  }
});

test("Codex repair requires loopback browser metadata and rejects forwarded traffic", () => {
  for (const [ip, authority] of [["127.0.0.1", "localhost"], ["::1", "[::1]"]]) {
    const headers = { host: `${authority}:3801`, origin: `http://${authority}:3801` };
    assert.equal(localDesktopRepairRequest(request(ip, ip, headers), false), true);
    assert.equal(localDesktopRepairRequest(request(ip, ip, headers), true), false);
    assert.equal(localDesktopRepairRequest(request(ip, ip, { ...headers, "sec-fetch-site": "same-origin" }), true), true);
    assert.equal(localDesktopRepairRequest(request(ip, ip, { ...headers, "x-rabilink-tunnel-local": "1" }), false), false);
  }
});
