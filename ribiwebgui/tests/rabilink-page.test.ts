import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { parse } from "@vue/compiler-sfc";
import ts from "typescript";
import { routeScopedPageFromPath } from "../src/routeScopedNavigation";
import { rabiLinkDraftFromMeta, rabiLinkIdentityPatch, rabiLinkManagementUrl, rabiLinkTab, rabiLinkTabs } from "../src/rabiLinkPresentation";
import type { MetaPayload } from "../src/types";
import { createRabiLinkRefreshFence } from "../src/rabiLinkRefreshFence";

const source = (file: string) => fs.readFileSync(new URL(`../../src/plugins/io.rabiroute.manager.core/web/${file}`, import.meta.url), "utf8");
test("a label save finishing after an account switch cannot close or unlock the new form", async () => {
  const page = source("pages/RabiLinkPage.vue").replaceAll("\r\n", "\n");
  const save = page.slice(page.indexOf("async function saveLabels()"), page.indexOf("\nlet managerEvents"));
  for (const failure of [false, true]) {
    let finish!: () => void;
    let writes = 0;
    let reads = 0;
    const fields = {
      labelDevice: { value: { labelRevision: "old" } }, savingLabels: { value: false },
      computerRevision: { value: 1 }, labelError: { value: "" }, disposed: false,
      tags: { value: "" }, alias: { value: "old" }, refreshHome() { reads++; },
      saveRabiLinkDeviceLabels: () => {
        writes++;
        return new Promise<void>((resolve, reject) => {
          finish = () => failure ? reject(new Error("old error")) : resolve();
        });
      }
    };
    const request = vm.runInNewContext(save + "\nsaveLabels()", fields);
    fields.computerRevision.value++;
    fields.labelDevice.value = { labelRevision: "new" };
    fields.labelError.value = "current";
    fields.savingLabels.value = true;
    finish();
    await request;
    assert.equal(fields.labelDevice.value.labelRevision, "new");
    assert.equal(fields.labelError.value, "current");
    assert.equal(fields.savingLabels.value, true);
    assert.equal(writes, 1);
    assert.equal(reads, 0);
  }
});

test("deferred pre-save read cannot replace the successful identity snapshot", async () => {
  const fence = createRabiLinkRefreshFence();
  let snapshot = "initial";
  let releaseOld!: () => void;
  const oldResponse = new Promise<void>(resolve => { releaseOld = resolve; });
  const oldRevision = fence.begin()!;
  const oldRead = oldResponse.then(() => { if (fence.accepts(oldRevision)) snapshot = "old"; });
  fence.setSaving(true);
  assert.equal(fence.begin(), undefined);
  snapshot = "saved";
  fence.setSaving(false);
  const current = fence.begin()!;
  if (fence.accepts(current)) snapshot = "saved-readback";
  releaseOld();
  await oldRead;
  assert.equal(snapshot, "saved-readback");
  const stale = fence.begin()!;
  const latest = fence.begin()!;
  assert.equal(fence.accepts(stale), false);
  assert.equal(fence.accepts(latest), true);
});
test("RabiLink tabs normalize query values without a second route", () => {
  for (const { id } of rabiLinkTabs) assert.equal(rabiLinkTab(id), id);
  for (const value of [undefined, ["config"], "invalid", "home"]) {
    assert.equal(rabiLinkTab(value), "computer");
  }
});
test("management URL only accepts credential-free HTTP(S) server roots", () => {
  assert.equal(rabiLinkManagementUrl(" https://relay.example.com/ "), "https://relay.example.com/manage");
  assert.equal(rabiLinkManagementUrl("http://localhost:8080"), "http://localhost:8080/manage");
  for (const value of ["", "//relay.example.com", "javascript:alert(1)", "data:text/html,test", "https://user:password@relay.example.com", "https://relay.example.com?token=fake", "https://relay.example.com/#token", "https://relay.example.com/prefix/", "https://relay.example.com/manage", "invalid"]) {
    assert.equal(rabiLinkManagementUrl(value), "", value);
  }
});
test("identity draft never echoes stored tokens; blank token preserves server credential", () => {
  const meta: MetaPayload = { version: "test", githubUrl: "", managerPort: 0, rabiName: "Example PC", agentUploads: { maxFileMiB: 128 }, rabiLinkRelay: { token: "fake-stored-secret", tokenConfigured: true, enabled: true, claimWaitMs: 0, speechServiceUrl: "http://localhost:8081" } };
  const draft = rabiLinkDraftFromMeta(meta);
  assert.equal(draft.token, "");
  assert.equal(draft.claimWaitMs, 0);
  const patch = rabiLinkIdentityPatch(draft);
  assert.equal("token" in patch.rabiLinkRelay, false);
  assert.equal(patch.agentUploads?.maxFileMiB, 128);
  assert.equal(patch.rabiLinkRelay.speechServiceUrl, "http://localhost:8081");
  assert.equal("speechProxyEnabled" in draft, false);
  assert.equal("speechProxyEnabled" in patch.rabiLinkRelay, false);
  draft.token = " fake-new-secret ";
  assert.equal(rabiLinkIdentityPatch(draft).rabiLinkRelay.token, "fake-new-secret");
});
test("the model service switch and scope use the same RabiLink settings draft", () => {
  const settings = source("components/RabiLinkSettings.vue");
  assert.match(settings, /v-show="section === 'models'"[\s\S]*v-model="draft\.provideModelServices"[\s\S]*<ModelServiceScope[^>]*v-model="draft\.modelOverrides"/);
  assert.match(settings, /v-model:category-scope="draft\.modelCategoryScope"/);
  assert.doesNotMatch(source("pages/ModelServicesPage.vue"), /ModelServiceScope|value="scope"/);

  const meta: MetaPayload = {
    version: "test", githubUrl: "", managerPort: 0, rabiName: "Example PC",
    rabiLinkRelay: { provideModelServices: true, modelScope: { tts: false }, modelOverrides: { "video:existing": false } }
  };
  const baseline = rabiLinkDraftFromMeta(meta);
  const draft = rabiLinkDraftFromMeta(meta);
  assert.deepEqual(draft.modelScope, { tts: false, asr: true, workbench: true });
  assert.equal("modelScope" in rabiLinkIdentityPatch(draft, baseline).rabiLinkRelay, false);
  draft.provideModelServices = false;
  draft.modelOverrides["tts:tts-qwen3-0.6b"] = true;
  draft.modelCategoryScope.tts = false;
  assert.deepEqual(JSON.parse(JSON.stringify(rabiLinkIdentityPatch(draft, baseline))), {
    rabiLinkRelay: { provideModelServices: false, modelOverrides: { "tts:tts-qwen3-0.6b": true }, modelCategoryScope: { tts: false } }
  });
  assert.deepEqual(baseline.modelScope, { tts: false, asr: true, workbench: true });
});

test("connected application settings have one save action without retired service permission forms", () => {
  const settings = source("components/RabiLinkSettings.vue");
  assert.match(settings, /保存服务器地址后，登录同一账号的电脑会自动连接。/);
  assert.match(settings, /<v-expansion-panel title="高级连接参数">[\s\S]*v-model="draft\.speechServiceUrl"/);
  assert.doesNotMatch(settings, /KnowledgeBridgeSettings|knowledgeBridgeClient|speechProxyEnabled|允许语音转接|本机知识 MCP 安全设置|设备授权 JSON/);
  for (const retired of ["components/KnowledgeBridgeSettings.vue", "knowledgeBridgeClient.ts"]) {
    assert.equal(fs.existsSync(new URL(`../src/${retired}`, import.meta.url)), false, retired);
  }
  const oldRelay = {
    enabled: true,
    speechServiceUrl: "http://localhost:8081",
    speechProxyEnabled: false,
    knowledgeBridge: { enabled: false, allowedRoles: ["legacy-role"], allowedTools: ["plan_list"], allowWrites: false, grants: [] }
  };
  const draft = rabiLinkDraftFromMeta({ version: "test", githubUrl: "", managerPort: 0, rabiLinkRelay: oldRelay });
  const patch = rabiLinkIdentityPatch(draft);
  assert.equal("speechProxyEnabled" in patch.rabiLinkRelay, false);
  assert.equal("knowledgeBridge" in patch.rabiLinkRelay, false);
  assert.equal(patch.rabiLinkRelay.speechServiceUrl, oldRelay.speechServiceUrl);
});
test("Settings retires identity editing; RabiLink has one persistent draft and legacy redirect", () => {
  assert.doesNotMatch(source("pages/SettingsPage.vue"), /api\/rabi\/identity|saveRabiIdentity|rabiLinkRelayAppToken|RabiRoute GUID/);
  const page = source("pages/RabiLinkPage.vue");
  assert.equal((page.match(/<RabiLinkSettings\b/g) || []).length, 1);
  assert.match(page, /<RabiLinkSettings v-if="settingsVisited" v-show=/);
  assert.match(page, /<LanAgentsPage v-if="tab === 'agents'"/);
  assert.match(source("components/RabiLinkSettings.vue"), /registerPageSaveAction/);
  assert.doesNotMatch(source("components/RabiLinkSettings.vue"), /onBeforeRouteLeave/);
  assert.match(source("components/RabiLinkSettings.vue"), /JSON\.stringify\(draft\.value\) === submitted/);
  assert.doesNotMatch(source("components/RabiLinkSettings.vue"), /store\.load|replaceDirtyConfig/);
  assert.match(fs.readFileSync(new URL("../src/router.ts", import.meta.url), "utf8"), /path: "\/lan-agents", redirect:.*path: "\/rabilink".*tab: "agents"/);
  assert.match(source("contributions.ts"), /pages\/RabiLinkPage\.vue/);
});
test("device list replaces the old directory and keeps administration an independent login", () => {
  const page = source("pages/RabiLinkPage.vue");
  assert.match(page, /rel="noopener noreferrer"/);
  assert.doesNotMatch(page, /rabilink-home|rabilink-devices/);
  assert.match(page, /:phones-error="homeNotice"/);
  const expression = page.slice(page.indexOf("const homeNotice ="), page.indexOf("const devices = computed"));
  const notice = (value: unknown) => vm.runInNewContext(expression + "; homeNotice", {
    computed: (read: () => string) => read(), home: { value }, t: String, locale: { value: "zh-CN" },
    rabiLinkDeviceDisplayName: (device: { name: string }) => device.name
  });
  assert.equal(notice({ phase: "loading" }), "");
  assert.equal(notice({ phase: "error", error: "unavailable" }), "unavailable");
  assert.equal(notice({ phase: "error", error: "offline", previous: { devices: [{ name: "Laptop" }] } }),
    "offline 上次读取的设备 Laptop");
  assert.match(page, /homeLoader\.dispose\(\)/);
  assert.match(page, /homeLoader\.invalidate\(\)/);
  assert.doesNotMatch(page, /iframe|frameAllowed|frameLoaded|setInterval|token=|authenticated\s*=/i);
  assert.doesNotMatch(fs.readFileSync(new URL("../src/rabiLinkPresentation.ts", import.meta.url), "utf8"), /rabiLinkFrameAllowed/);
});
test("device control lists computers and phones in one list without a second tab switch", () => {
  const page = source("pages/RabiLinkPage.vue");
  assert.doesNotMatch(page, /selectControl|deviceType/);
  assert.match(page, /<ComputerControlPage[^>]*:phones="phones"/);
  assert.match(page, /:phone-id="selectedPhoneId"/);
  assert.match(page, /:glasses="glasses"/);
  assert.match(page, /saveRabiLinkDeviceLabels/);
  const control = source("computer/ComputerControlPage.vue");
  assert.match(control, /t\('设备列表'\)/);
  assert.match(control, /<RabiPhoneControlRow\b/);
  assert.doesNotMatch(control, /selectControl|deviceType/);
  const row = source("computer/RabiPhoneControlRow.vue");
  assert.match(row, /deviceSystemIcon\(/);
  assert.match(source("computer/ComputerControlRow.vue"), /deviceSystemIcon\(/);
});

test("device connectivity exposes five tabs on the same page", () => {
  const page = source("pages/RabiLinkPage.vue");
  assert.deepEqual(rabiLinkTabs.map(tab => tab.id), ["computer", "history", "instructions", "agents", "config"]);
  assert.match(page, /<v-tab v-for="item in rabiLinkTabs"/);
  assert.match(page, /<DeviceControlHistory v-if="tab === 'history'"/);
  assert.match(page, /<DeviceInstructionCatalog v-if="tab === 'instructions'"/);
  assert.match(page, /<RabiLinkSettings v-if="settingsVisited" v-show="tab === 'config'"/);
  assert.match(page, /path === "\/rabilink".*value === "home"/);
  assert.match(page, /query: \{ \.\.\.route\.query, tab: tab\.value \}, hash: route\.hash/);
  const router = fs.readFileSync(new URL("../src/router.ts", import.meta.url), "utf8");
  assert.match(router, /to.path === "\/rabilink" && to.query.tab === "computer"/);
});


test("the Agent delivery setting defaults to steer and sends only the changed preference", () => {
  const meta: MetaPayload = { version: "test", githubUrl: "", managerPort: 0 };
  const baseline = rabiLinkDraftFromMeta(meta);
  assert.equal(baseline.agentDeliveryMode, "steer");
  assert.equal(rabiLinkIdentityPatch(baseline, baseline).agentDeliveryMode, undefined);
  assert.equal(rabiLinkIdentityPatch({ ...baseline, agentDeliveryMode: "queue" }, baseline).agentDeliveryMode, "queue");
  assert.equal(rabiLinkDraftFromMeta({ ...meta, agentDeliveryMode: "queue" }).agentDeliveryMode, "queue");
  assert.match(source("components/RabiLinkSettings.vue"), /v-show="section === 'agent-delivery'"[\s\S]*<v-autocomplete[^>]*draft.agentDeliveryMode/);
});

test("the device page and its bookmark never open the full route editor", () => {
  const shell = fs.readFileSync(new URL("../src/App.vue", import.meta.url), "utf8");
  const setup = parse(shell).descriptor.scriptSetup!.content;
  const script = ts.createSourceFile("App.ts", setup, ts.ScriptTarget.ES2022);
  const declarations = ["legacyRoleLink", "pageNeedsRouteConfig"].map(name => {
    const declaration = script.statements.find(statement => ts.isVariableStatement(statement)
      && statement.declarationList.declarations.some(item => item.name.getText(script) === name));
    assert.ok(declaration, "App.vue should declare " + name);
    return declaration.getText(script);
  });
  const expression = ts.transpileModule(declarations.join("\n"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 }
  }).outputText;
  const gate = new vm.Script(expression + "\npageNeedsRouteConfig.value");
  const needed = (path: string) => gate.runInNewContext({
    computed: (evaluate: () => unknown) => ({ value: evaluate() }), route: { path }, routeScopedPageFromPath
  });
  for (const path of ["/rabilink", "/device-link", "/lan-agents", "/agent-sessions", "/roles/agent-sessions",
    "/settings", "/settings/archived-roles", "/overview/chat", "/persona", "/knowledge", "/speech",
    "/routes/example/speech", "/automation"]) assert.equal(needed(path), false, path);
  for (const path of ["/overview", "/routes", "/runtime", "/routes/example/adapters/", "/roles/Example/config"]) {
    assert.equal(needed(path), true, path);
  }
  assert.equal(needed("/routes/example/persona"), true, "the scoped bookmark resolves the original role");
});

test("the device screen uses the shell's metadata owner across reconnect and save", () => {
  const page = source("pages/RabiLinkPage.vue");
  assert.match(page, /await store\.loadMeta\(fresh\)/);
  assert.doesNotMatch(page, /fetch\(["']\/meta["']|store\.meta\s*=/);
  assert.match(page, /if \(!value\) void refresh\(true\)/);
  assert.match(source("components/RabiLinkSettings.vue"), /beginIdentityEdit/);
});
