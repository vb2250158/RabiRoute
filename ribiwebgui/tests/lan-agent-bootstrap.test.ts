import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import vm from "node:vm";
import { resolveObjectURL } from "node:buffer";
import { createHash } from "node:crypto";
import ts from "typescript";
import { buildLanAgentBootstrapPrompt, buildLanAgentBootstrapScript, enrollmentInstallerUrl, enrollmentOrigin } from "../src/lanAgentBootstrap";
import { peerManagerPath } from "../src/peerManagerTarget";
import { useI18n } from "../src/i18n/index";

const publicKeySha256 = "a".repeat(64);
const installerSha256 = "b".repeat(64);
const enrollmentInstallerAsset = `/api/plugins/modules/web-${"d".repeat(32)}/${"c".repeat(64)}/web/assets/nodeEnrollmentInstaller-test.mjs`;
const input = {
  managerUrl: "http://192.0.2.20:1234/#/rabilink",
  managerGuid: "fixture-host", token: "fixture-ticket", publicKeySha256,
  installerUrl: "http://192.0.2.20:1234" + enrollmentInstallerAsset,
  installerSha256
};

test("the prompt provides the installer, integrity hash and stdin parameters without inline code", () => {
  const prompt = buildLanAgentBootstrapPrompt(input, true);
  assert.match(prompt, /node node-enrollment\.mjs --invitation-stdin/);
  assert.ok(prompt.includes(input.installerUrl));
  assert.ok(prompt.includes(installerSha256));
  assert.match(prompt, /"managerUrl":"http:\/\/192\.0\.2\.20:1234"/);
  assert.match(prompt, /"managerGuid":"fixture-host"/);
  assert.match(prompt, /"ticket":"fixture-ticket"/);
  assert.doesNotMatch(prompt, /```|await import|--bootstrap|LaunchAgent|WebGUI|current-release|--config/);
  const legacyPrompt = buildLanAgentBootstrapPrompt(input, false);
  assert.match(legacyPrompt, /connect 函数/);
  assert.doesNotMatch(legacyPrompt, /--invitation-stdin/);
  const params = prompt.split("\n").find(line => line.startsWith("{"))!;
  assert.ok(buildLanAgentBootstrapScript(input).includes(`await connect(${params})`));
});

test("enrollment rejects unusable addresses and missing trust information", () => {
  for (const managerUrl of ["http://127.2.3.4:1234", "http://localhost.", "http://[::1]", "file:///script", "http://user:pass@manager.test"]) {
    assert.throws(() => buildLanAgentBootstrapPrompt({ ...input, managerUrl }, true), /RabiRoute 地址/);
  }
  assert.throws(() => buildLanAgentBootstrapPrompt({ ...input, installerSha256: "" }, true), /接入信息不完整/);
  assert.throws(() => buildLanAgentBootstrapPrompt({ ...input, managerGuid: "" }, true), /接入信息不完整/);
});

test("the printable installer URL points to original bytes outside the Relay management proxy", () => {
  assert.equal(enrollmentInstallerUrl("/manage/host/view" + enrollmentInstallerAsset + "?accessToken=fixture#fragment",
    "https://relay.example.test/manage/host/", input.managerUrl), input.installerUrl);
  assert.equal(enrollmentInstallerUrl(enrollmentInstallerAsset, input.managerUrl, ""), input.installerUrl);
});

test("the enrollment dialog offers separate copy and download buttons", () => {
  const source = fs.readFileSync(new URL("../src/pages/LanAgentsPage.vue", import.meta.url), "utf8");
  assert.match(source, /<v-btn [^>]+@click="prepareEnrollment\('copy'\)"[^>]*>复制接入指令<\/v-btn>/);
  assert.match(source, /<v-btn [^>]+@click="prepareEnrollment\('script'\)"[^>]*>生成接入脚本<\/v-btn>/);
});

function page(fetcher: typeof fetch, clipboard: (value: string) => Promise<void>) {
  const source = fs.readFileSync(new URL("../src/pages/LanAgentsPage.vue", import.meta.url), "utf8");
  const script = source.match(/<script setup lang="ts">([\s\S]*?)<\/script>/)![1].replace(/^import .*;\r?\n/gm, "");
  const code = ts.transpileModule(script + "\nreturn { prepareEnrollment, connectionToken, releasePublicKeySha256, managerGuid, managerUrl, addressOverride, completedEnrollment, issuingTicket, enrollmentError };",
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  const downloads: Array<{ filename: string; blob: Blob }> = [];
  const state = vm.runInNewContext(`(function() { ${code} })()`, {
    computed: (read: () => unknown) => ({ get value() { return read(); } }),
    ref: (value: unknown) => ({ value }), watch: () => {}, onMounted: () => {}, onBeforeUnmount: () => {},
    useRoute: () => ({ query: {} }), useRouter: () => ({}), useGatewayStore: () => ({}), peerManagerPath, useI18n,
    window: { location: { origin: "http://localhost:1234", href: "http://localhost:1234/#/rabilink" } }, URL,
    Blob, setTimeout: (callback: () => void) => callback(),
    document: { createElement: () => ({ href: "", download: "", click() {
      downloads.push({ filename: this.download, blob: resolveObjectURL(this.href)! });
    } }) },
    userFacingError: String, buildLanAgentBootstrapPrompt, buildLanAgentBootstrapScript, enrollmentInstallerUrl, enrollmentOrigin,
    copyTextToClipboard: clipboard, fetch: fetcher, enrollmentInstallerAsset, installerSha256
  });
  state.connectionToken.value = "fixture-admin-secret";
  state.releasePublicKeySha256.value = publicKeySha256;
  state.managerGuid.value = input.managerGuid;
  state.managerUrl.value = input.managerUrl;
  return { ...state, downloads };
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
  await state.prepareEnrollment("copy");
  assert.equal(requests, 0);
  state.addressOverride.value = "";
  await state.prepareEnrollment("copy");
  assert.equal(requests, 1);
  assert.ok(copied.includes(input.installerUrl));
  assert.ok(copied.includes(input.token));
  assert.match(copied, /--invitation-stdin/);
  assert.doesNotMatch(copied, /fixture-admin-secret/);
  assert.equal(state.completedEnrollment.value, "copy");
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
  await state.prepareEnrollment("copy");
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
  const first = state.prepareEnrollment("copy");
  await issuing;
  await state.prepareEnrollment("script");
  assert.equal(requests, 1);
  assert.equal(state.issuingTicket.value, "copy");
  release();
  await first;
  assert.equal(state.completedEnrollment.value, undefined);
  assert.equal(state.issuingTicket.value, undefined);
  assert.match(state.enrollmentError.value, /clipboard unavailable/);
});

test("generating an enrollment script downloads the new ticket with no browser credential", async () => {
  let requests = 0;
  const state = page(async (url, init) => {
    requests++;
    assert.equal(url, "/api/lan-agent/enrollments");
    assert.equal(init?.method, "POST");
    return ticketResponse();
  }, async () => { assert.fail("A download should not write to the clipboard"); });
  await state.prepareEnrollment("script");
  assert.equal(requests, 1);
  assert.equal(state.completedEnrollment.value, "script");
  assert.equal(state.downloads.length, 1);
  assert.equal(state.downloads[0].filename, "rabi-node-enroll.mjs");
  const script = await state.downloads[0].blob.text();
  assert.equal(script, buildLanAgentBootstrapScript(input));
  assert.doesNotMatch(script, /fixture-admin-secret/);
});

test("Node runs the generated module and calls the installer only after verification", async () => {
  const installer = "export const connect = ({ ticket, managerGuid }) => ({ ticket, managerGuid });";
  const sha256 = createHash("sha256").update(installer).digest("hex");
  const run = (installerSha256: string) => {
    const source = `const fetch = async () => new Response(${JSON.stringify(installer)});\n` +
      "export const results = []; const console = { log: value => results.push(JSON.parse(value)) };\n" +
      buildLanAgentBootstrapScript({ ...input, installerSha256 });
    return import("data:text/javascript;base64," + Buffer.from(source).toString("base64"));
  };
  assert.deepEqual((await run(sha256)).results, [{ ticket: input.token, managerGuid: input.managerGuid }]);
  await assert.rejects(run(installerSha256), /installer integrity check failed/);
});
