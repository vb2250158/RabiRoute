import { definePlugin } from "@rabiroute/plugin-sdk";
import { createWeiboOperations } from "./src/operations.mjs";

export const activate = definePlugin({ async activate(context) {
  const host = context.services.require("host.message-endpoints@1");
  context.services.provide("manager.weibo@1", Object.freeze({ instanceId: context.identity.instanceId }));
  if (host.manager.readOnly) return;
  context.effects.add(async () => {
    const resources = await host.manager.routes.registerOperationsAsync(
      context.identity.instanceId, createWeiboOperations(), context.lifecycle.signal
    );
    return () => resources.dispose();
  }, "register official Weibo CLI operations");
} }).activate;
