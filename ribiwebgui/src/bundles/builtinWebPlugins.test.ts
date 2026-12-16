/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import type { Component } from "vue";
import type { TrustedWebPageRegistration } from "../pluginPages";
import type { TrustedWebSettingsRendererRegistration, TrustedWebStatusRendererRegistration } from "../pluginRenderers";
import type { TrustedWebThemeResourceRegistration } from "../pluginThemes";
import { activate as activateCore } from "../../../src/plugins/io.rabiroute.manager.core/web/entry";
import { activate as activatePersona } from "../../../src/plugins/io.rabiroute.manager.persona/web/entry";
import { activate as activateDesktop } from "../../../src/plugins/io.rabiroute.manager.desktop/web/entry";
import { activate as activateXiaomiHome } from "../../../src/plugins/io.rabiroute.manager.xiaomi-home/web/entry";
import { activate as activateRouteControl } from "../../../src/plugins/io.rabiroute.manager.route-control/web/entry";
import type { TrustedWebCommandRegistration } from "../pluginCommands";
import { registerPluginTranslations, type PluginTranslationCatalogs } from "../i18n/translationRegistry";

type Registration = {
  kind: string;
  instanceId: string;
  routeId?: string;
  rendererId?: string;
  placementId?: string;
  themeId?: string;
  handlerId?: string;
};
type InstanceApi = Readonly<{
  instanceId: string; pluginId: string; asComponent(value: Component): Component;
  registerPage(input: Omit<TrustedWebPageRegistration, "instanceId" | "pluginId">): () => void;
  registerSettingsRenderer(input: Omit<TrustedWebSettingsRendererRegistration, "instanceId" | "pluginId">): () => void;
  registerStatusRenderer(input: Omit<TrustedWebStatusRendererRegistration, "instanceId" | "pluginId">): () => void;
  registerTheme(input: Omit<TrustedWebThemeResourceRegistration, "instanceId" | "pluginId">): () => void;
  registerCommand(input: Omit<TrustedWebCommandRegistration, "instanceId" | "pluginId">): () => void;
}>;
function moduleApi(instanceId: string, registrations: Registration[]) {
  const register = (kind: string, input: object) => {
    const value = input as Record<string, unknown>;
    const item = {
      kind,
      instanceId,
      routeId: value.routeId as string | undefined,
      rendererId: value.rendererId as string | undefined,
      placementId: value.placementId as string | undefined,
      themeId: value.themeId as string | undefined,
      handlerId: value.handlerId as string | undefined
    };
    registrations.push(item);
    return () => { const index = registrations.indexOf(item); if (index >= 0) registrations.splice(index, 1); };
  };
  const api: InstanceApi = {
    instanceId, pluginId: `io.rabiroute.${instanceId}`, asComponent: value => value,
    registerPage: input => register("page", input), registerSettingsRenderer: input => register("settings", input),
    registerStatusRenderer: input => register("status", input), registerTheme: input => register("theme", input),
    registerCommand: input => register("command", input)
  };
  return { instanceIds: [instanceId], forInstance: () => api, registerTranslations: (catalogs: PluginTranslationCatalogs) => registerPluginTranslations(api.pluginId, catalogs) };
}
test("independent Web plugin entries register only their own contributions", () => {
  const registrations: Registration[] = [];
  activateCore(moduleApi("manager:core", registrations));
  activatePersona(moduleApi("manager:persona", registrations));
  activateDesktop(moduleApi("manager:desktop", registrations));
  activateXiaomiHome(moduleApi("manager:xiaomi-home", registrations));
  assert.deepEqual(registrations.filter(item => item.instanceId === "manager:core" && item.kind === "page").map(item => item.routeId), ["route.overview", "global.device-link", "global.model-services", "global.settings", "global.docs"]);
  assert.deepEqual(registrations.filter(item => item.instanceId === "manager:persona" && item.kind === "page").map(item => item.routeId), ["route.persona", "role.agent-sessions", "role.message-history", "route.persona-document", "route.knowledge"]);
  assert.deepEqual(registrations.filter(item => item.instanceId === "manager:desktop").map(item => item.rendererId), ["builtin.desktop-settings.v1", "builtin.agent-overlay.v1"]);
  assert.deepEqual(registrations.filter(item => item.instanceId === "manager:desktop").map(item => item.placementId), ["global.settings.sections", "global.settings.sections"]);
  assert.deepEqual(registrations.filter(item => item.instanceId === "manager:xiaomi-home").map(item => item.rendererId), ["builtin.xiaomi-home-message-endpoint.v1", "builtin.xiaomi-home-auth.v1", "builtin.xiaomi-home-devices.v1", "endpoint.xiaomiHome.card.v1"]);
  assert.equal(registrations.filter(item => item.instanceId === "manager:xiaomi-home").every(item => item.placementId === "route.adapters.message-endpoint-settings"), true);
});

test("route-control Web entry registers and releases its own route commands", () => {
  const registrations: Registration[] = [];
  const dispose = activateRouteControl(moduleApi("manager:route-control", registrations));
  assert.deepEqual(registrations.map(item => [item.kind, item.instanceId, item.handlerId]), [
    ["command", "manager:route-control", "web.create-role"],
    ["command", "manager:route-control", "web.open-manager-config"]
  ]);
  dispose();
  assert.deepEqual(registrations, []);
});
