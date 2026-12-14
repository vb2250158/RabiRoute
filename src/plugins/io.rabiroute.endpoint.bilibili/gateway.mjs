import { definePlugin, ownMessageEndpoint } from "@rabiroute/plugin-sdk";
import { createEndpoint, hostModules } from "./runtime.mjs";

export const activate = definePlugin({ async activate(context) {
  const host = context.services.require("host.message-endpoints@1").forActivation(context.config);
  await host.prepareModules(hostModules);
  context.services.provide("endpoint.bilibili@1", Object.freeze({ type: "bilibili" }));
  ownMessageEndpoint(context, createEndpoint(host));
} }).activate;
