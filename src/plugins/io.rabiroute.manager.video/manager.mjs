import { createImplementation, hostModules } from "./manager-runtime.mjs";
import { definePlugin } from "@rabiroute/plugin-sdk";
import fs from "node:fs/promises";
import { createVideoPluginLifecycle } from "./lifecycle.mjs";

export const activate = definePlugin({ async activate(context) {
  const http = context.services.require("host.manager.http@1");
  const shared = context.services.require("host.manager.video@2");
        await shared.prepareModules(hostModules);
        const host = createImplementation(shared).createOwnedRuntime(shared);
  const api = context.services.require("host.manager.operations@1");
  const catalog = JSON.parse(await fs.readFile(new URL("./catalog.json", import.meta.url), "utf8"));
  context.lifecycle.signal.throwIfAborted();
  const modelServices = context.services.optional("manager.model-services.text@1");
  const relay = context.services.optional("manager.rabilink-relay@1");
  const runtime = Object.freeze({ ...host.createRuntime(context.identity), stageModelInput: relay?.stageModelInput,
    workbenchSpeech: context.services.optional("manager.speech@1") });
  const lifecycle = createVideoPluginLifecycle({ identity: context.identity, signal: context.lifecycle.signal, http, host, api, runtime, catalog, modelServices, inference: context.services.optional("manager.model-services.inference@1"), videoModels: context.services.optional("manager.model-services.video@1") });
  context.effects.adopt(lifecycle.publication.retire, "prepared video native owner");
  context.services.provide("manager.video@1", Object.freeze({ instanceId: context.identity.instanceId }));
  context.services.provide("manager.workbench.automation@1", lifecycle.automation);
  const common = { label: { fallback: "工作台" }, routeId: "global.video", hosts: ["web"], order: 51 };
  context.contributions.register({ kind: "page", id: "video-page", value: { ...common, surface: "web.pages", rendererId: "builtin.web-page.video.v1", slot: "route" } });
  context.contributions.register({ kind: "navigation", id: "video", value: { ...common, surface: "web.navigation", icon: "mdi-view-dashboard-outline", slot: "utility" } });
  context.effects.add(lifecycle.prepare, "prepare video snapshots and operations");
  context.publication.add(lifecycle.publication, "publish video recovery and component ownership");
} }).activate;
