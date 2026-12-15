import { definePlugin, ownMessageEndpointEgress, ownMessageEndpointScan } from "@rabiroute/plugin-sdk";
import { createImplementation } from "./runtime.mjs";

export const activate = definePlugin({ async activate(context) {
  createImplementation(context.services.require("host.message-endpoints@1"))
    .registerManager("xiaohongshu", context, { ownMessageEndpointEgress, ownMessageEndpointScan });
} }).activate;
