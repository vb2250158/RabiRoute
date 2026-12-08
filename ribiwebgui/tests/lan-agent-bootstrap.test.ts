import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { buildLanAgentBootstrapPrompt, enrollmentInstallerUrl, enrollmentOrigin } from "../src/lanAgentBootstrap";
import { peerManagerPath } from "../src/peerManagerTarget";
import { useI18n } from "../src/i18n/index";

const publicKeySha256 = "a".repeat(64);
const installerSha256 = "b".repeat(64);
const asset = `node-enrollment-${installerSha256}.mjs`;
const input = {
  managerUrl: "http://192.0.2.20:1234/#/rabilink",
  managerGuid: "fixture-host", token: "fixture-ticket", publicKeySha256,
  installerUrl: "http://192.0.2.20:1234/assets/" + asset,
  installerSha256
};

test("the same short instruction downloads and verifies the installer for all target platforms", () => {
  const prompt = buildLanAgentBootstrapPrompt(input);
  assert.ok(prompt.length < 1200);
  assert.match(prompt, /node --input-type=module -/);
  assert.match(prompt, /自动启动并确认上线/);
  assert.match(prompt, /redirect: "error"/);
  assert.ok(prompt.indexOf(installerSha256) < prompt.indexOf("await import"));
  assert.match(prompt, /"managerUrl":"http:\/\/192\.0\.2\.20:1234"/);
  assert.match(prompt, /"managerGuid":"fixture-host"/);
  assert.match(prompt, /"ticket":"fixture-ticket"/);
  assert.doesNotMatch(prompt, /--bootstrap|LaunchAgent|WebGUI|current-release|--config/);
});

test("enrollment rejects unusable addresses and missing trust information", () => {
  for (const managerUrl of ["http://127.2.3.4:1234", "http://localhost.", "http://[::1]", "file:///script", "http://user:pass@manager.test"]) {
    assert.throws(() => buildLanAgentBootstrapPrompt({ ...input, managerUrl }), /RabiRoute 地址/);
  }
  assert.throws(() => buildLanAgentBootstrapPrompt({ ...input, installerSha256: "" }), /接入信息不完整/);
  assert.throws(() => buildLanAgentBootstrapPrompt({ ...input, managerGuid: "" }), /接入信息不完整/);
});

function page(fetcher: typeof fetch, clipboard: (value: string) => Promise<void>) {
  const source = fs.readFileSync(new URL("../src/pages/LanAgentsPage.vue", import.meta.url), "utf8");
  const script = source.match(/<script setup lang="ts">([\s\S]*?)<\/script>/)![1].replace(/^import .*;\r?\n/gm, "");
  const code = ts.transpileModule(script + "\nreturn { copyInstallPrompt, connectionToken, releasePublicKeySha256, managerGuid, managerUrl, addressOverride, copied, issuingTicket, enrollmentError };",
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  const state = vm.runInNewContext(`(function() { ${code} })()`, {
    computed: (read: () => unknown) => ({ get value() { return read(); } }),
    ref: (value: unknown) => ({ value }), watch: () => {}, onMounted: () => {}, onBeforeUnmount: () => {},
    useRoute: () => ({ query: {} }), useRouter: () => ({}), useGatewayStore: () => ({}), peerManagerPath, useI18n,
    window: { location: { origin: "http://localhost:1234", href: "http://localhost:1234/#/rabilink" } }, URL,
    document: { documentElement: { dataset: {} } },
    userFacingError: String, buildLanAgentBootstrapPrompt, enrollmentInstallerUrl, enrollmentOrigin, enrollmentInstallerAsset: "/assets/" + asset, installerSha256,
    copyTextToClipboard: clipboard, fetch: fetcher
  });
  state.connectionToken.value = "fixture-admin-secret";
  state.releasePublicKeySha256.value = publicKeySha256;
  state.managerGuid.value = input.managerGuid;
  state.managerUrl.value = input.managerUrl;
  return state;
}

const ticketResponse = () => new Response(JSON.stringify({ code: 0, data: { ticket: input.token, expiresAt: Date.now() + 30 * 60_000 } }));

test("copying uses the chosen reachable address, without passing the browser credential to the installer", async () => {
  let copied = "";
  let requests = 0;
  const state = page(async (url, init) => {
    requests++;
    assert.equal(url, "/api/lan-agent/enrollments");
    assert.equal(init?.method, "POST");
    assert.equal((init?.headers as Record<string, string>)["x-rabiroute-webgui-token"], "fixture-admin-secret");
    return ticketResponse();
  }, async value => { copied = value; });
  state.addressOverride.value = "http://localhost:1234";
  await state.copyInstallPrompt();
  assert.equal(requests, 0);
  state.addressOverride.value = "";
  await state.copyInstallPrompt();
  assert.equal(requests, 1);
  assert.ok(copied.includes(input.installerUrl));
  assert.ok(copied.includes(input.token));
  assert.doesNotMatch(copied, /fixture-admin-secret/);
  assert.equal(state.copied.value, true);
});

test("copy defers authorization to the ticket endpoint and shows its error", async () => {
  let requests = 0;
  let clipboardWrites = 0;
  const state = page(async (url, init) => {
    requests++;
    assert.equal(url, "/api/lan-agent/enrollments");
    assert.equal((init?.headers as Record<string, string>)["x-rabiroute-webgui-token"], "");
    return new Response(JSON.stringify({ code: -1, message: "Verified connection required." }), { status: 401 });
  }, async () => { clipboardWrites++; });
  state.connectionToken.value = "";
  await state.copyInstallPrompt();
  assert.equal(requests, 1);
  assert.equal(clipboardWrites, 0);
  assert.match(state.enrollmentError.value, /Verified connection required/);
});

test("copy guards concurrent clicks and reports clipboard failure inside the dialog", async () => {
  let release!: () => void;
  let requested!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const issuing = new Promise<void>(resolve => { requested = resolve; });
  let requests = 0;
  const state = page(async () => { requests++; requested(); await pending; return ticketResponse(); },
    async () => { throw new Error("fixture clipboard unavailable"); });
  const first = state.copyInstallPrompt();
  await issuing;
  await state.copyInstallPrompt();
  assert.equal(requests, 1);
  assert.equal(state.issuingTicket.value, true);
  release();
  await first;
  assert.equal(state.copied.value, false);
  assert.equal(state.issuingTicket.value, false);
  assert.match(state.enrollmentError.value, /clipboard unavailable/);
});

const enrollmentInstallerAsset = `/api/plugins/modules/web-${"d".repeat(32)}/${"c".repeat(64)}/web/assets/nodeEnrollmentInstaller-test.mjs`;
const directManagerUrl = "http://192.0.2.20:1234/#/rabilink";
const printableInstallerUrl = "http://192.0.2.20:1234" + enrollmentInstallerAsset;
test("the printable installer URL points to original bytes outside the Relay management proxy", () => {
  assert.equal(enrollmentInstallerUrl("/manage/host/view" + enrollmentInstallerAsset + "?accessToken=fixture#fragment",
    "https://relay.example.test/manage/host/", directManagerUrl), printableInstallerUrl);
  assert.equal(enrollmentInstallerUrl(enrollmentInstallerAsset, directManagerUrl, ""), printableInstallerUrl);
});
