import { definePlugin } from "@rabiroute/plugin-sdk";
import { createBilibiliOperations } from "./src/platform.mjs";

export const activate = definePlugin({ async activate(context) {
  const { manager } = context.services.require("host.message-endpoints@1");
  context.services.provide("manager.bilibili@1", Object.freeze({ instanceId: context.identity.instanceId }));
  if (manager.readOnly) return;
  context.effects.add(async () => {
    const routes = await manager.routes.registerOperationsAsync(
      context.identity.instanceId, createBilibiliOperations(), context.lifecycle.signal
    );
    return () => routes.dispose();
  }, "register Bilibili Open Platform operations");
} }).activate;
