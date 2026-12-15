import { definePlugin, ownMessageEndpoint, ownMessageEndpointEgress } from "@rabiroute/plugin-sdk";
import { createEndpoint, hostModules } from "./runtime.mjs";

export const activate = definePlugin({ async activate(context) {
  const host = context.services.require("host.message-endpoints@1").forActivation(context.config);
  await host.prepareModules(hostModules);
  context.services.provide("endpoint.bilibili@1", Object.freeze({ type: "bilibili" }));
  // The manifest is shared by both hosts. Only the Manager can submit videos.
  ownMessageEndpointEgress(context, { type: "bilibili", operations: {} });
  ownMessageEndpoint(context, createEndpoint(host));
} }).activate;
