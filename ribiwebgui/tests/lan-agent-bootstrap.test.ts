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
import { pageRefreshEvent, requestPageRefresh, trackPageRefresh } from "../src/pageRefreshEvent";

const publicKeySha256 = "a".repeat(64);
const installerSha256 = "b".repeat(64);
const enrollmentInstallerAsset = `/api/plugins/modules/web-${"d".repeat(32)}/${"c".repeat(64)}/web/assets/nodeEnrollmentInstaller-test.mjs`;
const input = {
  managerUrl: "http://192.0.2.20:1234/#/rabilink",
  managerGuid: "fixture-host", token: "fixture-ticket", publicKeySha256,
  installerUrl: "http://192.0.2.20:1234" + enrollmentInstallerAsset,
  installerSha256
};

test("the prompt explains remote access and provides verified setup through the online check", () => {
  const prompt = buildLanAgentBootstrapPrompt(input, true);
  assert.match(prompt, /后台连接器.*远程终端/);
  assert.match(prompt, /node node-enrollment\.mjs --invitation-stdin/);
  assert.ok(prompt.includes(input.installerUrl));
  assert.ok(prompt.includes(installerSha256));
  assert.match(prompt, /"managerUrl":"http:\/\/192\.0\.2\.20:1234"/);
  assert.match(prompt, /"managerGuid":"fixture-host"/);
  assert.match(prompt, /"ticket":"fixture-ticket"/);
  assert.match(prompt, /已有节点优先沿用原登记和有效凭据.*该节点提供的签名版本.*connected: true.*nodeId 和安装器确认的运行版本/);
  assert.match(prompt, /生成接入脚本.*node rabi-node-enroll\.mjs/);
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

function page(fetcher: typeof fetch, clipboard: (value: string) => Promise<void>, previews = new Map<string, unknown>()) {
  const source = fs.readFileSync(new URL("../src/pages/LanAgentsPage.vue", import.meta.url), "utf8");
  const script = source.match(/<script setup lang="ts">([\s\S]*?)<\/script>/)![1].replace(/^import .*;\r?\n/gm, "");
  const code = ts.transpileModule(script + "\nreturn { enrollmentOpen, refresh, refreshFromPage, loading, instances, displayedInstances, hasLiveInstances, nodes, tasks, hosts, hostError, invalidRows, incompleteCatalog, prepareEnrollment, requestUpdate, error, connectionToken, releasePublicKeySha256, managerGuid, managerUrl, addressOverride, completedEnrollment, issuingTicket, enrollmentError, manualCopy };",
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;
  const downloads: Array<{ filename: string; blob: Blob }> = [];
  let exposed!: { openEnrollment: () => void };
  const state = vm.runInNewContext(`(function() { ${code} })()`, {
    defineExpose: (actions: typeof exposed) => { exposed = actions; },
    computed: (read: () => unknown) => ({ get value() { return read(); } }),
    ref: (value: unknown) => ({ value }), watch: () => {}, onMounted: () => {}, onBeforeUnmount: () => {},
    useRoute: () => ({ query: {} }), useRouter: () => ({}), useGatewayStore: () => ({ meta: {} }), peerManagerPath, useI18n, trackPageRefresh,
    window: { location: { origin: "http://localhost:1234", href: "http://localhost:1234/#/rabilink" } }, URL,
    Blob, AbortController, AbortSignal, getTimeoutMs: (_key: string, fallback: number) => fallback,
    readPersistentPreview: (key: string[]) => previews.get(JSON.stringify(key)),
    writePersistentPreview: (key: string[], value: unknown) => {
      if (value === undefined) previews.delete(JSON.stringify(key));
      else previews.set(JSON.stringify(key), value);
    },
    previewAccessDenied: (status: number) => [401, 403, 404].includes(status),
    managerAccessToken: () => "fixture-admin-secret", setTimeout: (callback: () => void) => callback(),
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
  return { ...state, downloads, exposed };
}

test("the device toolbar opens enrollment without issuing a ticket or changing the clipboard", () => {
  const f = page(async () => assert.fail("unexpected request"), async () => assert.fail("unexpected clipboard write"));
  assert.equal(f.enrollmentOpen.value, false);
  f.exposed.openEnrollment();
  assert.equal(f.enrollmentOpen.value, true);
  assert.equal(f.downloads.length, 0);
});

const ticketResponse = () => new Response(JSON.stringify({ code: 0, data: { ticket: input.token, expiresAt: Date.now() + 30 * 60_000 } }));

test("node updates dispatch only for the currently eligible node and use its server selection once", async () => {
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  let reply!: (response: Response) => void;
  const pending = new Promise<Response>(resolve => { reply = resolve; });
  const f = page(async (url, init) => {
    requests.push({ url: String(url), init });
    return pending;
  }, async () => {});
  f.nodes.value = [
    { nodeId: "offline", connected: false },
    { nodeId: "invalid", connected: true, releaseSelectionIssue: "invalid_selection" },
    { nodeId: "node:original", connected: true }
  ];
  await Promise.all([f.requestUpdate("unknown"), f.requestUpdate("offline"), f.requestUpdate("invalid")]);
  assert.equal(requests.length, 0);
  const update = f.requestUpdate("node:original");
  await f.requestUpdate("node:original");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "/api/lan-agent/nodes/node%3Aoriginal/update");
  assert.equal(requests[0].init?.method, "POST");
  assert.equal(requests[0].init?.body, "{}");
  assert.equal(new Headers(requests[0].init?.headers).get("x-rabiroute-webgui-token"), "fixture-admin-secret");
  reply(Response.json({ code: -1, message: "Fixture update selection changed." }, { status: 409 }));
  await update;
  assert.match(f.error.value, /selection changed/);
  assert.equal(requests.length, 1);
});

test("node instance preview survives a reopen and is removed when access is revoked", async () => {
  const previews = new Map<string, unknown>();
  let instanceStatus = 200;
  const fetcher: typeof fetch = async url => {
    if (url === "/api/lan-agent/instances") {
      return Response.json({ code: instanceStatus === 200 ? 0 : -1, instances: [{
        instanceId: "fixture-node", name: "Fixture computer", local: false, connected: true,
        agents: [{ agentId: "fixture-agent", name: "Fixture agent", provider: "codex", enabled: true, workspace: "C:/private", sessionId: "private-id" }],
      }] }, { status: instanceStatus });
    }
    if (url === "/api/lan-agent/nodes") return Response.json({ code: 0, nodes: [], tasks: [] });
    if (url === "/api/rabilink/peer/servers") return Response.json({ peers: [] });
    return Response.json({ code: 0, data: {} });
  };
  await page(fetcher, async () => {}, previews).refresh();
  const reopened = page(fetcher, async () => {}, previews);
  assert.equal(reopened.displayedInstances.value[0]?.name, "Fixture computer");
  assert.equal(reopened.displayedInstances.value[0]?.agents[0]?.workspace, undefined);
  assert.equal(reopened.displayedInstances.value[0]?.agents[0]?.sessionId, undefined);
  assert.equal(reopened.hasLiveInstances.value, false);
  instanceStatus = 503;
  await reopened.refresh();
  assert.equal(reopened.displayedInstances.value.length, 1);
  instanceStatus = 403;
  await reopened.refresh();
  assert.equal(reopened.displayedInstances.value.length, 0);
  assert.equal(previews.size, 0);
});

test("toolbar waits for the node list and acknowledges only a completed, current read", async () => {
  const target = new EventTarget();
  let oldListener = 0;
  target.addEventListener(pageRefreshEvent, () => { oldListener++; });
  assert.deepEqual(await requestPageRefresh(target), []);
  assert.equal(oldListener, 1);
  const pending: Array<(response: Response) => void> = [];
  const state = page(async url => {
    if (url === "/api/lan-agent/instances") return new Promise<Response>(resolve => { pending.push(resolve); });
    if (url === "/api/lan-agent/nodes") return Response.json({ code: 0, nodes: [], tasks: [] });
    if (url === "/api/rabilink/peer/servers") return Response.json({ peers: [] });
    return Response.json({ code: 0, data: {} });
  }, async () => {});
  target.addEventListener(pageRefreshEvent, state.refreshFromPage);
  let settled = false;
  const first = requestPageRefresh(target).then(result => { settled = true; return result; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.loading.value, true);
  assert.equal(settled, false);
  pending.shift()!(Response.json({ code: -1, message: "HTTP 503" }, { status: 503 }));
  assert.equal((await first)[0].updated, false);
  assert.equal(state.loading.value, false);
  const stale = requestPageRefresh(target);
  const latest = requestPageRefresh(target);
  await new Promise(resolve => setImmediate(resolve));
  pending.pop()!(Response.json({ code: 0, instances: [] }));
  assert.equal((await latest)[0].updated, true);
  pending.pop()!(Response.json({ code: -1 }, { status: 503 }));
  assert.deepEqual(await stale, []);
  assert.equal(state.error.value, "");
});

test("a late peer-directory failure suppresses toolbar success without delaying nodes; a good read recovers", async () => {
  const target = new EventTarget();
  const pending: Array<(response: Response) => void> = [];
  const state = page(async url => {
    if (url === "/api/rabilink/peer/servers") return new Promise<Response>(resolve => pending.push(resolve));
    if (url === "/api/lan-agent/instances") return Response.json({ code: 0, instances: [] });
    if (url === "/api/lan-agent/nodes") return Response.json({ code: 0, nodes: [{ nodeId: "local", connected: true }], tasks: [] });
    return Response.json({ code: 0, data: {} });
  }, async () => {});
  target.addEventListener(pageRefreshEvent, state.refreshFromPage);
  const directory = () => Response.json({ selectedDeviceId: "", peers: [{ deviceId: "remote", online: true }] });
  for (const [reply, updated, count] of [
    [directory(), true, 1],
    [new Response(null, { status: 503 }), false, 1],
    [Response.json({ data: { peers: [] } }), false, 1],
    [new Response(null, { status: 403 }), false, 0],
    [directory(), true, 1]
  ] as const) {
    let complete = false;
    const read = requestPageRefresh(target).then(result => { complete = true; return result; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(complete, false);
    assert.equal(state.loading.value, false);
    assert.equal(state.nodes.value[0]?.nodeId, "local");
    pending.shift()!(reply);
    assert.equal((await read)[0].updated, updated);
    assert.equal(state.hosts.value.length, count);
    assert.equal(Boolean(state.hostError.value), !updated);
  }
  const stale = requestPageRefresh(target);
  const fresh = requestPageRefresh(target);
  await new Promise(resolve => setImmediate(resolve));
  pending.pop()!(directory());
  assert.equal((await fresh)[0].updated, true);
  pending.pop()!(new Response(null, { status: 403 }));
  assert.deepEqual(await stale, []);
  assert.equal(state.hosts.value[0].deviceId, "remote");
  assert.equal(state.hostError.value, "");
});

test("the node list and enrollment finish loading while the peer directory is pending", async () => {
  let finishPeers!: (response: Response) => void;
  const peers = new Promise<Response>(resolve => { finishPeers = resolve; });
  const json = (body: unknown) => Response.json(body);
  const state = page(async url => {
    switch (url) {
      case "/api/webgui-access": return json({ code: 0, data: { enabled: true, listeningOnLan: true, urls: [{ url: input.managerUrl }] } });
      case "/api/lan-agent/instances": return json({ code: 0, instances: [{ instanceId: "fixture-mac", connected: true, local: false, agents: [] }] });
      case "/api/lan-agent/nodes": return json({ code: 0, nodes: [{ nodeId: "fixture-mac", connected: true }], releasePublicKeySha256: publicKeySha256 });
      case "/api/rabilink/peer/servers": return peers;
      case "/meta": return json({ rabiGuid: input.managerGuid });
      default: return assert.fail(`Unexpected request: ${String(url)}`);
    }
  }, async () => {});
  const refresh = state.refresh();
  try {
    const completed = await Promise.race([refresh.then(() => true), new Promise(resolve => setTimeout(() => resolve(false), 200))]);
    assert.equal(completed, true);
    assert.equal(state.loading.value, false);
    assert.equal(state.instances.value[0]?.instanceId, "fixture-mac");
    assert.equal(state.nodes.value[0]?.nodeId, "fixture-mac");
    assert.equal(state.managerGuid.value, input.managerGuid);
    assert.equal(state.releasePublicKeySha256.value, publicKeySha256);
  } finally {
    finishPeers(json({ peers: [{ deviceId: "fixture-peer", online: true }] }));
    await refresh;
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.hosts.value[0]?.deviceId, "fixture-peer");
});

test("copy starts during initial loading and shares only the required host reads", async () => {
  let finishInstances!: (response: Response) => void;
  const instances = new Promise<Response>(resolve => { finishInstances = resolve; });
  const reads: string[] = [];
  let copied = "";
  const state = page(async (url, init) => {
    reads.push(String(url));
    switch (url) {
      case "/api/webgui-access": return Response.json({ code: 0, data: { enabled: true, listeningOnLan: true, urls: [{ url: input.managerUrl }] } });
      case "/api/lan-agent/instances": return instances;
      case "/api/lan-agent/nodes": return Response.json({ code: 0, nodes: [], releasePublicKeySha256: publicKeySha256 });
      case "/api/rabilink/peer/servers": return Response.json({ peers: [] });
      case "/meta": return Response.json({ rabiGuid: input.managerGuid });
      case "/api/lan-agent/enrollments":
        assert.equal(init?.method, "POST");
        return ticketResponse();
      default: return assert.fail(`Unexpected request: ${String(url)}`);
    }
  }, async value => { copied = value; });
  state.managerGuid.value = "";
  state.managerUrl.value = "";
  state.releasePublicKeySha256.value = "";
  const refresh = state.refresh();
  try {
    await state.prepareEnrollment("copy");
    assert.equal(state.loading.value, true);
    assert.equal(state.completedEnrollment.value, "copy");
    assert.ok(copied.includes(input.token));
    for (const route of ["/api/webgui-access", "/api/lan-agent/nodes", "/meta", "/api/lan-agent/enrollments"]) {
      assert.equal(reads.filter(call => call === route).length, 1, route);
    }
  } finally {
    finishInstances(Response.json({ code: 0, instances: [] }));
    await refresh;
  }
});

test("authenticated catalog reads finish while access settings are unavailable", async () => {
  let rejectAccess!: (reason: Error) => void;
  const access = new Promise<Response>((_resolve, reject) => { rejectAccess = reject; });
  const state = page(async (url, init) => {
    if (url === "/api/webgui-access") return access;
    assert.equal((init?.headers as Record<string, string>)["x-rabiroute-webgui-token"], "fixture-admin-secret");
    switch (url) {
      case "/api/lan-agent/instances": return Response.json({ code: 0, instances: [{ instanceId: "fixture", connected: true, local: false, agents: [] }] });
      case "/api/lan-agent/nodes": return Response.json({ code: 0, nodes: [{ nodeId: "fixture", connected: true }], tasks: [], releasePublicKeySha256: publicKeySha256 });
      case "/api/rabilink/peer/servers": return Response.json({ peers: [] });
      case "/meta": return Response.json({ rabiGuid: input.managerGuid });
      default: return assert.fail(`Unexpected request: ${String(url)}`);
    }
  }, async () => {});
  const refresh = state.refresh();
  try {
    const completed = await Promise.race([refresh.then(() => true), new Promise(resolve => setTimeout(() => resolve(false), 300))]);
    assert.equal(completed, true);
    assert.equal(state.instances.value[0]?.connected, true);
    assert.equal(state.nodes.value[0]?.connected, true);
    assert.equal(state.loading.value, false);
  } finally {
    rejectAccess(new Error("Access settings unavailable"));
    await refresh;
  }
});

test("bad rows do not erase neighboring nodes, nested agents, tasks, or a previous valid list", async () => {
  let badEnvelope = false;
  const first = { instanceId: "healthy-a", local: false, connected: true, agents: [null, { agentId: "agent-a", provider: "codex", enabled: true, name: "A" }] };
  const last = { instanceId: "healthy-b", local: false, connected: false, agents: null };
  const state = page(async url => {
    switch (url) {
      case "/api/webgui-access": return Response.json({ code: 0, data: {} });
      case "/api/lan-agent/instances": return Response.json({ code: 0, instances: badEnvelope ? {} : [first, null, { instanceId: "broken", local: false, connected: "false" }, last] });
      case "/api/lan-agent/nodes": return Response.json({ code: 0, nodes: badEnvelope ? {} : [{ nodeId: "healthy-a", connected: true }, null, { nodeId: "healthy-b", connected: false }], tasks: [{ taskId: "work-a", nodeId: "healthy-a", status: "running" }, null, { taskId: "work-b", nodeId: "healthy-b", status: "completed" }], releasePublicKeySha256: publicKeySha256 });
      case "/api/rabilink/peer/servers": return Response.json({ peers: [{ deviceId: "peer-a", online: true }, null, { deviceId: "peer-b", online: false }] });
      case "/meta": return Response.json({ rabiGuid: input.managerGuid });
      default: return assert.fail(`Unexpected request: ${String(url)}`);
    }
  }, async () => {});
  const ids = (rows: unknown[], key: string) => Array.from(rows, row => (row as Record<string, unknown> | null)?.[key]);
  await state.refresh();
  assert.deepEqual(ids(state.instances.value, "instanceId"), ["healthy-a", "healthy-b"]);
  assert.deepEqual(ids(state.instances.value[0].agents, "agentId"), ["agent-a"]);
  assert.equal(state.instances.value[1].agents.length, 0);
  assert.deepEqual(ids(state.nodes.value, "nodeId"), ["healthy-a", "healthy-b"]);
  assert.deepEqual(ids(state.tasks.value, "taskId"), ["work-a", "work-b"]);
  assert.deepEqual(ids(state.hosts.value, "deviceId"), ["peer-a", "peer-b"]);
  assert.equal(state.invalidRows.value, 6);
  assert.equal(state.incompleteCatalog.value, false);
  assert.equal(state.releasePublicKeySha256.value, publicKeySha256);
  badEnvelope = true;
  await state.refresh();
  assert.deepEqual(ids(state.instances.value, "instanceId"), ["healthy-a", "healthy-b"]);
  assert.deepEqual(ids(state.nodes.value, "nodeId"), ["healthy-a", "healthy-b"]);
  assert.deepEqual(ids(state.tasks.value, "taskId"), ["work-a", "work-b"]);
  assert.equal(state.incompleteCatalog.value, true);
});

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
  let attempts = 0;
  const state = page(async () => { requests++; requested(); await pending; return ticketResponse(); },
    async () => { if (++attempts === 1) throw new Error("fixture clipboard unavailable"); });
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
  assert.ok(state.manualCopy.value.prompt.includes(input.token));
  await state.prepareEnrollment("copy");
  assert.equal(requests, 1);
  assert.equal(state.completedEnrollment.value, "copy");
  assert.equal(state.manualCopy.value, undefined);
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
