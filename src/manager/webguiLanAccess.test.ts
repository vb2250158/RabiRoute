import assert from "node:assert/strict";
import test from "node:test";
import type http from "node:http";
import {
  WEBGUI_TOKEN_HEADER,
  generateWebguiAccessToken,
  isLoopbackBindHost,
  isLoopbackRemoteAddress,
  isLocalMachineRemoteAddress,
  isPublicWebguiStaticRequest,
  isNodeEnrollmentInstallerRequest,
  isWebguiLanAccountRequestAuthorized,
  isWebguiLanRequestAuthorized,
  lanAddressPriority,
  managerListensOnLan,
  normalizeWebguiLanAccessConfig,
  webguiRequestToken,
  webguiTokenMatches
} from "./webguiLanAccess.js";

function request(remoteAddress: string, token = ""): http.IncomingMessage {
  return {
    headers: token ? { [WEBGUI_TOKEN_HEADER]: token } : {},
    socket: { remoteAddress }
  } as unknown as http.IncomingMessage;
}

test("account operations accept the current direct WebGUI authorization and reject other origins", () => {
  const url = new URL("http://192.168.1.10:3801/api/rabilink/host-account");
  const config = { enabled: true, accessToken: "fixture-webgui-token" };
  const req = request("192.168.1.20", config.accessToken);
  Object.assign(req.socket, { localAddress: "192.168.1.10", localPort: 3801 });
  Object.assign(req.headers, { host: url.host, origin: url.origin, "sec-fetch-site": "same-origin" });
  assert.equal(isWebguiLanAccountRequestAuthorized(req, url, config), true);
  assert.equal(isWebguiLanAccountRequestAuthorized(req, url, { ...config, enabled: false }), false);
  req.headers.origin = "http://other.example";
  assert.equal(isWebguiLanAccountRequestAuthorized(req, url, config), false);
  req.headers.origin = url.origin;
  req.headers["sec-fetch-site"] = "cross-site";
  assert.equal(isWebguiLanAccountRequestAuthorized(req, url, config), false);
  req.headers["sec-fetch-site"] = "same-origin";
  req.headers.forwarded = "for=192.168.1.20";
  assert.equal(isWebguiLanAccountRequestAuthorized(req, url, config), false);
  delete req.headers.forwarded;
  delete req.headers[WEBGUI_TOKEN_HEADER];
  assert.equal(isWebguiLanAccountRequestAuthorized(req, url, config), false);
  Object.assign(req.socket, { remoteAddress: "192.168.1.10" });
  assert.equal(isWebguiLanAccountRequestAuthorized(req, url, config), true);
});

test("LAN WebGUI access defaults to enabled with a generated key and respects an explicit disable", () => {
  const defaults = normalizeWebguiLanAccessConfig(undefined);
  assert.equal(defaults.enabled, true);
  assert.equal(Buffer.from(defaults.accessToken, "base64url").length, 32);
  assert.notEqual(normalizeWebguiLanAccessConfig({ enabled: true }).accessToken, defaults.accessToken);
  assert.deepEqual(normalizeWebguiLanAccessConfig({ enabled: false }), { enabled: false, accessToken: "" });
  assert.deepEqual(normalizeWebguiLanAccessConfig({ enabled: true, accessToken: "  secret  " }), {
    enabled: true,
    accessToken: "secret"
  });
});

test("generated WebGUI access tokens are URL-safe and high entropy", () => {
  const first = generateWebguiAccessToken();
  const second = generateWebguiAccessToken();
  assert.match(first, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(first, second);
});

test("loopback and LAN hosts are classified separately", () => {
  assert.equal(isLoopbackRemoteAddress("::ffff:127.0.0.1"), true);
  assert.equal(isLoopbackRemoteAddress("192.168.1.20"), false);
  assert.equal(isLoopbackBindHost("127.0.0.1"), true);
  assert.equal(isLoopbackBindHost("0.0.0.0"), false);
  assert.equal(managerListensOnLan("::"), true);
});

test("management requests recognize the Manager PC's own LAN addresses", () => {
  const localAddresses = ["192.168.0.57", "10.0.0.8"];
  assert.equal(isLocalMachineRemoteAddress("::ffff:192.168.0.57", localAddresses), true);
  assert.equal(isLocalMachineRemoteAddress("127.0.0.1", localAddresses), true);
  assert.equal(isLocalMachineRemoteAddress("192.168.0.88", localAddresses), false);
});

test("copy-link address ordering prefers physical private LANs over virtual adapters", () => {
  assert.ok(lanAddressPriority("Wi-Fi", "192.168.0.57") < lanAddressPriority("Radmin VPN", "26.26.26.1"));
  assert.ok(lanAddressPriority("Ethernet", "10.0.0.8") < lanAddressPriority("vEthernet (WSL)", "172.23.166.58"));
});

test("WebGUI token supports the dedicated header and URL query", () => {
  assert.equal(webguiRequestToken(request("192.168.1.20", "header-token"), new URL("http://pc/meta")), "header-token");
  assert.equal(webguiRequestToken(request("192.168.1.20"), new URL("http://pc/api/events?webgui_token=query-token")), "query-token");
  assert.equal(webguiTokenMatches("same", "same"), true);
  assert.equal(webguiTokenMatches("wrong", "same"), false);
});

test("loopback requests bypass LAN token while remote requests fail closed", () => {
  const config = { enabled: true, accessToken: "expected-token" };
  assert.equal(isWebguiLanRequestAuthorized(request("127.0.0.1"), new URL("http://pc/gateways"), config), true);
  assert.equal(isWebguiLanRequestAuthorized(request("192.168.1.20", "expected-token"), new URL("http://pc/gateways"), config), true);
  assert.equal(isWebguiLanRequestAuthorized(request("192.168.1.20", "wrong"), new URL("http://pc/gateways"), config), false);
  assert.equal(isWebguiLanRequestAuthorized(request("192.168.1.20"), new URL("http://pc/gateways"), { enabled: true, accessToken: "" }), false);
});

test("only the WebGUI shell and public build assets load before authorization", () => {
  assert.equal(isPublicWebguiStaticRequest("GET", "/"), true);
  assert.equal(isPublicWebguiStaticRequest("GET", "/assets/index.js"), true);
  assert.equal(isPublicWebguiStaticRequest("GET", "/reports/benchmark.html"), true);
  assert.equal(isPublicWebguiStaticRequest("GET", "/meta"), false);
  assert.equal(isPublicWebguiStaticRequest("POST", "/"), false);
});

test("the enrollment exception admits only the immutable installer download", () => {
  const path = `/api/plugins/modules/web-${"a".repeat(32)}/${"b".repeat(64)}/web/`;
  const asset = "assets/nodeEnrollmentInstaller-signed1.mjs";
  assert.equal(isNodeEnrollmentInstallerRequest("GET", path + asset), true);
  assert.equal(isNodeEnrollmentInstallerRequest("POST", path + asset), false);
  assert.equal(isNodeEnrollmentInstallerRequest("GET", path + "client.mjs"), false);
  assert.equal(isNodeEnrollmentInstallerRequest("GET", path + "assets/%2FnodeEnrollmentInstaller-signed1.mjs"), false);
  assert.equal(isNodeEnrollmentInstallerRequest("GET", `/_rabiroute/web/${"b".repeat(64)}/web/${asset}`), true);
});
