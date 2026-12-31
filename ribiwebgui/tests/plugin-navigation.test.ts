import assert from "node:assert/strict";
import test from "node:test";
import { defineComponent } from "vue";
import fs from "node:fs";
import { activateDiagnostics } from "../../src/plugins/io.rabiroute.manager.diagnostics/web/contributions";
import { activateCore } from "../../src/plugins/io.rabiroute.manager.core/web/contributions";
import { activateMessageAdapterControl } from "../../src/plugins/io.rabiroute.manager.message-adapter-control/web/contributions";
import { activatePersona } from "../../src/plugins/io.rabiroute.manager.persona/web/contributions";
import { activateSpeech } from "../../src/plugins/io.rabiroute.manager.speech/web/contributions";
import { activate as activateVoiceAssistant } from "../../src/plugins/io.rabiroute.manager.voice-assistant/web/entry";
import { activate as activateWorkbench } from "../../src/plugins/io.rabiroute.manager.video/web/entry";
import { buildWebNavigation } from "../src/pluginNavigation";
import { alternateServiceLocation, serviceMenuKey } from "../src/serviceNavigation";
import { resolveWebPageCatalog } from "../src/pluginPages";
import { registeredWebPages, registerTrustedWebPage } from "../src/pluginPages";
import { rolePathForSelection } from "../src/roleScopedNavigation";
import { activateWebPluginForTest } from "./web-plugin-test-host";

const rendererByRoute: Readonly<Record<string, string>> = {
  "route.overview": "builtin.web-page.overview.v1",
  "route.adapters": "builtin.web-page.adapters.v1",
  "route.persona": "builtin.web-page.persona.v1",
  "route.knowledge": "builtin.web-page.knowledge.v1",
  "role.message-history": "builtin.web-page.message-history.v1",
  "global.message-accounts": "builtin.web-page.message-accounts.v1",
  "role.agent-sessions": "builtin.web-page.agent-sessions.v1",
  "route.persona-sync": "builtin.web-page.persona-sync.v1",
  "route.speech": "builtin.web-page.speech.v1",
  "global.voice-assistant": "builtin.web-page.voice-assistant.v1",
  "global.video": "builtin.web-page.video.v1",
  "global.performance": "builtin.web-page.performance.v1",
  "route.runtime": "builtin.web-page.runtime.v1",
  "global.settings": "builtin.web-page.settings.v1",
  "global.device-link": "builtin.web-page.device-link.v1",
  "global.model-services": "builtin.web-page.model-services.v1",
  "global.docs": "builtin.web-page.docs.v1"
};

type PluginOwner = Readonly<{
  instanceId: string;
  pluginId: string;
}>;

function builtinOwner(id: string): PluginOwner {
  return { instanceId: `manager:${id}`, pluginId: `io.rabiroute.manager.${id}` };
}


const disposeBuiltinPages = [
  activateWebPluginForTest(builtinOwner("core"), activateCore),
  activateWebPluginForTest(builtinOwner("message-adapter-control"), activateMessageAdapterControl),
  activateWebPluginForTest(builtinOwner("persona"), activatePersona),
  activateWebPluginForTest(builtinOwner("speech"), activateSpeech)
];

test.after(() => {
  for (const dispose of [...disposeBuiltinPages].reverse()) dispose();
});

function page(
  routeId: string,
  owner: PluginOwner,
  rendererId = rendererByRoute[routeId] ?? "unknown.renderer"
): unknown {
  return {
    kind: "page",
    surface: "web.pages",
    id: `${routeId}-page`,
    instanceId: owner.instanceId,
    pluginId: owner.pluginId,
    routeId,
    rendererId,
    hosts: ["web"]
  };
}

function navigation(options: {
  id: string;
  owner: PluginOwner;
  routeId: string;
  label: string;
  icon: string;
  slot: string;
  order: number;
  kind?: string;
}): unknown {
  return {
    kind: options.kind ?? "navigation",
    surface: "web.navigation",
    id: options.id,
    instanceId: options.owner.instanceId,
    pluginId: options.owner.pluginId,
    label: { fallback: options.label },
    routeId: options.routeId,
    icon: options.icon,
    slot: options.slot,
    hosts: ["web"],
    order: options.order
  };
}

function pair(options: Parameters<typeof navigation>[0]): unknown[] {
  return [page(options.routeId, options.owner), navigation(options)];
}

test("Web navigation is empty before a successful plugin catalog", () => {
  assert.deepEqual(buildWebNavigation(null, "main"), {
    routePrimary: [],
    personaSecondary: [],
    utility: [],
    interconnection: [],
    footer: []
  });
});

test("Web navigation resolves activated page routes and registered slots", () => {
  const selected = "Main /../?route=#one";
  const groups = buildWebNavigation([
    ...pair({ id: "overview", owner: builtinOwner("core"), routeId: "route.overview", label: "控制台", icon: "mdi-view-dashboard-outline", slot: "utility", order: 40 }),
    ...pair({ id: "speech", owner: builtinOwner("speech"), routeId: "route.speech", label: "语音服务", icon: "mdi-waveform", slot: "utility", order: 50 }),
    ...pair({ id: "persona-sync", owner: builtinOwner("persona"), routeId: "route.persona-sync", label: "角色同步", icon: "mdi-folder-sync-outline", slot: "persona-secondary", order: 40 }),
    ...pair({ id: "settings", owner: builtinOwner("core"), routeId: "global.settings", label: "设置", icon: "mdi-cog-outline", slot: "utility", order: 80 }),
    ...pair({ id: "docs", owner: builtinOwner("core"), routeId: "global.docs", label: "手册", icon: "mdi-book-open-page-variant-outline", slot: "footer", order: 90 })
  ], selected);

  assert.deepEqual(groups.routePrimary.map(item => item.to), []);
  assert.deepEqual(groups.personaSecondary, [], "removed persona sync contributions cannot restore a navigation entry");
  assert.deepEqual(groups.utility.map(item => item.to), [
    "/settings"
  ], "the speech page redirects to model services and no longer registers navigation");
  assert.deepEqual(groups.interconnection.map(item => item.to), ["/overview"], "Role services do not inherit a selected Route");
  assert.deepEqual(groups.footer.map(item => item.to), ["/docs"]);
});

test("Web navigation requires an exact registered page owner, renderer, slot, and icon", () => {
  const groups = buildWebNavigation([
    page("global.performance", builtinOwner("other")),
    navigation({ id: "owner-mismatch", owner: builtinOwner("performance"), routeId: "global.performance", label: "性能", icon: "mdi-chart-timeline-variant", slot: "utility", order: 10 }),
    page("global.settings", builtinOwner("core"), "plugin.remote-component.v1"),
    navigation({ id: "unknown-renderer", owner: builtinOwner("core"), routeId: "global.settings", label: "设置", icon: "mdi-cog-outline", slot: "utility", order: 20 }),
    page("global.docs", builtinOwner("core")),
    navigation({ id: "cross-plugin", owner: { instanceId: "manager:core", pluginId: "package:other" }, routeId: "global.docs", label: "手册", icon: "mdi-book-open-page-variant-outline", slot: "footer", order: 25 }),
    navigation({ id: "unknown-icon", owner: builtinOwner("core"), routeId: "global.docs", label: "手册", icon: "mdi-remote-plugin", slot: "footer", order: 30 }),
    navigation({ id: "unknown-route", owner: builtinOwner("core"), routeId: "plugin.remote-route", label: "远程", icon: "mdi-cog-outline", slot: "utility", order: 40 })
  ], "main");

  assert.equal(groups.utility.length, 0);
  assert.equal(groups.footer.length, 0);
});

test("trusted extensions can register a new route, renderer, path resolver, slot, and icon", () => {
  const routeId = "trusted.analytics";
  const rendererId = "trusted.web-page.analytics.v1";
  const owner = { instanceId: "manager:trusted-analytics", pluginId: "package:trusted-analytics" };
  const dispose = registerTrustedWebPage({
    ...owner,
    routeId,
    rendererId,
    loader: async () => defineComponent({ template: "<div>analytics</div>" }),
    paths: [
      { path: "/trusted-analytics", title: "可信分析" },
      { path: "/routes/:id/trusted-analytics", title: "可信分析" }
    ],
    navigation: {
      resolvePath: selectedRouteId => selectedRouteId
        ? `/routes/${encodeURIComponent(selectedRouteId)}/trusted-analytics`
        : "/trusted-analytics",
      allowedSlots: ["utility"],
      allowedIcons: ["mdi-flask-outline"]
    }
  });

  try {
    const groups = buildWebNavigation([
      page(routeId, owner, rendererId),
      navigation({
        id: "trusted-analytics",
        owner,
        routeId,
        label: "可信分析",
        icon: "mdi-flask-outline",
        slot: "utility",
        order: 25
      })
    ], "main route");

    assert.deepEqual(groups.utility.map(item => [item.id, item.to]), [
      ["trusted-analytics", "/routes/main%20route/trusted-analytics"]
    ]);
  } finally {
    dispose();
  }
});

test("legacy Route editing has no independent sidebar navigation", () => {
  const groups = buildWebNavigation([
    ...pair({ id: "adapters", owner: builtinOwner("message-adapter-control"), routeId: "route.adapters", label: "适配器", icon: "mdi-puzzle-outline", slot: "route-primary", order: 20 }),
    ...pair({ id: "overview", owner: builtinOwner("core"), routeId: "route.overview", label: "控制台", icon: "mdi-view-dashboard-outline", slot: "utility", order: 40 })
  ], "");

  assert.deepEqual(groups.routePrimary, []);
  assert.deepEqual(groups.interconnection.map(item => [item.id, item.to]), [
    ["overview", "/overview"]
  ]);
});

test("roles and voice assistant share one connected services entry alongside Workbench", () => {
  const voiceOwner = builtinOwner("voice-assistant");
  const workbenchOwner = builtinOwner("video");
  const register = (owner: PluginOwner, activate: typeof activateVoiceAssistant) =>
    activateWebPluginForTest(owner, api => [activate({
      instanceIds: [owner.instanceId],
      forInstance: () => api,
      registerTranslations: () => () => {}
    })]);
  const disposeVoice = register(voiceOwner, activateVoiceAssistant);
  const disposeWorkbench = register(workbenchOwner, activateWorkbench);
  try {
    const voice = pair({ id: "voice-assistant", owner: voiceOwner, routeId: "global.voice-assistant", label: "语音助手", icon: "mdi-microphone-message", slot: "utility", order: 51 });
    const groups = buildWebNavigation([
      ...voice,
      ...pair({ id: "history", owner: builtinOwner("persona"), routeId: "role.message-history", label: "消息记录", icon: "mdi-message-text-outline", slot: "route-primary", order: 35 }),
      ...pair({ id: "overview", owner: builtinOwner("core"), routeId: "route.overview", label: "角色列表", icon: "mdi-view-dashboard-outline", slot: "utility", order: 40 }),
      ...pair({ id: "workbench", owner: workbenchOwner, routeId: "global.video", label: "工作台", icon: "mdi-view-dashboard-outline", slot: "utility", order: 51 })
    ], "");
    assert.deepEqual(groups.utility, []);
    assert.deepEqual(groups.interconnection.map(item => item.routeId), [
      "route.overview",
      "role.message-history",
      "global.video"
    ]);
    assert.equal(groups.interconnection[0].title, "角色服务");
    assert.deepEqual(buildWebNavigation(voice, "").interconnection.map(item => item.to), ["/voice-assistant"]);
    const independent = buildWebNavigation([
      ...voice,
      ...pair({ id: "overview", owner: builtinOwner("core"), routeId: "route.overview", label: "角色列表", icon: "mdi-view-dashboard-outline", slot: "utility", order: 40 })
    ], "");
    assert.deepEqual(independent.interconnection.map(item => [item.title, item.to]), [
      ["连接概览", "/overview"], ["语音助手", "/voice-assistant"]
    ]);
  } finally {
    disposeWorkbench();
    disposeVoice();
  }
});


test("Agent and message services open independently while explicit role bookmarks remain available", () => {
  const owner = builtinOwner("persona");
  const contributions = [
    ...pair({ id: "agent-sessions", owner, routeId: "role.agent-sessions", label: "Agent服务", icon: "mdi-forum-outline", slot: "route-primary", order: 34 }),
    ...pair({ id: "history", owner, routeId: "role.message-history", label: "消息记录", icon: "mdi-message-text-outline", slot: "route-primary", order: 35 }),
    ...pair({ id: "device-link", owner: builtinOwner("core"), routeId: "global.device-link", label: "设备互联", icon: "mdi-monitor-cellphone", slot: "utility", order: 64 }),
    ...pair({ id: "model-services", owner: builtinOwner("core"), routeId: "global.model-services", label: "模型服务", icon: "mdi-cube-outline", slot: "utility", order: 66 }),
    ...pair({ id: "knowledge", owner, routeId: "route.knowledge", label: "计划与记忆", icon: "mdi-notebook-check-outline", slot: "route-primary", order: 30 })
  ];
  const nav = buildWebNavigation(contributions, "", "demo role");
  assert.deepEqual(nav.routePrimary.map(item => item.to), ["/roles/demo%20role/knowledge"]);
  assert.deepEqual(nav.utility, []);
  assert.equal(nav.interconnection[0].title, "消息服务");
  assert.equal(nav.interconnection[1].title, "Agent服务");
  assert.deepEqual(nav.interconnection.map(item => item.to), ["/message-services", "/roles/agent-sessions", "/device-link", "/model-services"]);
  assert.equal(nav.interconnection[2].title, "设备互联");
  assert.deepEqual(buildWebNavigation(contributions, "", "").interconnection.slice(0, 2).map(item => item.to),
    ["/message-services", "/roles/agent-sessions"]);
  assert.equal(rolePathForSelection("/roles/demo%20role/message-services", "other"), "/message-services");
  assert.equal(rolePathForSelection("/roles/demo%20role/message-history", "other"), "/roles/other/message-history");
  for (const path of ["/roles/agent-sessions", "/roles/agent-sessions/", "/roles/old/agent-sessions/", "/roles/demo%20role/agent-sessions"]) {
    assert.equal(rolePathForSelection(path, "other"), "/roles/agent-sessions");
    assert.equal(rolePathForSelection(path, "other", true), "/roles/other/agent-sessions");
  }
});


test("diagnostics keeps its direct record pages alongside the Message services sidebar link", () => {
  const owner = builtinOwner("diagnostics");
  const dispose = activateWebPluginForTest(owner, activateDiagnostics);
  try {
    const manager = fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager.diagnostics/manager.mjs", import.meta.url), "utf8");
    const start = manager.indexOf("for (const contribution of [") + "for (const contribution of ".length;
    const end = manager.indexOf("])", start);
    const declared = JSON.parse(manager.slice(start, end + 1));
    assert.ok(declared.some((item: any) => item.kind === "page" && item.value.routeId === "global.deliveries"));
    assert.ok(!declared.some((item: any) => item.kind === "navigation" && item.value.routeId === "global.deliveries"));
    const groups = buildWebNavigation([
      ...pair({ id: "diagnostics", owner, routeId: "route.runtime", label: "日志诊断", icon: "mdi-console-line", slot: "utility", order: 70 }),
      page("global.deliveries", owner, "builtin.web-page.deliveries.v1"),
      navigation({ id: "deliveries", owner, routeId: "global.deliveries", label: "投递记录", icon: "mdi-send-check-outline", slot: "utility", order: 71 }),
      ...pair({ id: "history", owner: builtinOwner("persona"), routeId: "role.message-history", label: "消息记录", icon: "mdi-message-text-outline", slot: "route-primary", order: 35 })
    ], "main", "Example");
    assert.deepEqual(groups.utility.map(item => item.to), ["/routes/main/runtime"]);
    assert.deepEqual(groups.interconnection.map(item => item.to), ["/message-services"]);
    assert.ok(registeredWebPages().find(page => page.routeId === "global.deliveries")?.paths.some(path => path.path === "/deliveries"));
  } finally { dispose(); }
});

test("message accounts retain one menu choice while role history and its old bookmarks remain scoped", () => {
  const menu = { id: "accounts", icon: "mdi-message-text-outline", slot: "route-primary", label: "消息服务", order: 33 };
  const old = pair({ ...menu, owner: builtinOwner("persona"), routeId: "role.message-history" });
  const active = pair({ ...menu, owner: builtinOwner("message-adapter-control"), routeId: "global.message-accounts" });
  const nav = (rows: unknown[]) => buildWebNavigation(rows, "discarded", "unrelated").interconnection;
  const pages = (rows: unknown[]) => resolveWebPageCatalog(rows, "ready");
  for (const items of [active, [...old, ...active], [...active, ...old]]) {
    const links = nav(items);
    assert.equal(links.length, 1);
    assert.equal(links[0]!.to, "/message-accounts");
    assert.equal(serviceMenuKey(links[0]!.routeId), "role.message-history");
  }
  for (const items of [old, [...old, active[0]], [...old, active[1]]]) {
    assert.deepEqual(nav(items).map(item => item.to), ["/message-services"]);
  }
  const query = { gatewayId: "account", adapter: "napcat", instanceId: "account-a" };
  const hash = "#position";
  const modern = { path: "/message-accounts", query, hash };
  const original = { path: "/message-services", query, hash };
  assert.deepEqual(alternateServiceLocation(original, pages(active)), modern);
  assert.deepEqual(alternateServiceLocation(modern, pages(old)), original);
  assert.equal(alternateServiceLocation(modern, pages([...old, ...active])), undefined);
  assert.equal(alternateServiceLocation(original, pages([...old, ...active])), undefined);
  assert.equal(alternateServiceLocation(original, pages([])), undefined);
  assert.equal(alternateServiceLocation({ ...original, meta: { pluginRouteId: "external" } }, pages(active)), undefined);
  assert.equal(alternateServiceLocation({ ...original, path: "/roles/a/message-history" }, pages(active)), undefined);
  const scoped = { path: "/roles/a/message-services", query: { ...query, source: "device-b" }, hash };
  assert.deepEqual(alternateServiceLocation(scoped, pages(active)), modern);
});

test("the shell keeps its overview grouping outside the installed plugin navigation API", async () => {
  const navigation = await import("../src/pluginNavigation");
  assert.deepEqual(Object.keys(navigation).sort(), ["buildWebNavigation", "roleServicesTabs", "roleServicesTitle"]);
});
