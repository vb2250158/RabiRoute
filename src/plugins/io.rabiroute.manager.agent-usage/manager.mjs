import { definePlugin } from "@rabiroute/plugin-sdk";
import { isAbsolute, join } from "node:path";
import { createUsageOwner } from "./src/usage-owner.mjs";
import { usageOperation } from "./src/usage-operation.mjs";

const label = { key: "agentUsage.navigation", fallback: "用量统计" };

export const activate = definePlugin({
  async activate(context) {
    const api = context.services.require("host.manager.operations@1");
    context.services.provide("manager.agent-usage@1", Object.freeze({ instanceId: context.identity.instanceId }));

    context.contributions.register({
      kind: "page", id: "agent-usage-page",
      value: {
        surface: "web.pages", label, routeId: "global.agent-usage",
        rendererId: "builtin.web-page.agent-usage.v1", slot: "route", hosts: ["web"], order: 72
      }
    });
    context.contributions.register({
      kind: "navigation", id: "agent-usage",
      value: {
        surface: "web.navigation", label, routeId: "global.agent-usage",
        icon: "mdi-chart-box-outline", slot: "utility", hosts: ["web"], order: 72
      }
    });

    context.effects.add(async () => {
      const stateRoot = process.env.RABIROUTE_STATE_ROOT;
      const cacheDirectory = stateRoot && isAbsolute(stateRoot) ? join(stateRoot, "data", "agent-usage") : undefined;
      const owner = createUsageOwner(cacheDirectory);
      try {
        const registration = await api.registerOperationsAsync([usageOperation(owner)], context.lifecycle.signal);
        return async () => {
          const retired = registration.dispose();
          await owner.stop();
          await retired;
        };
      } catch (error) {
        await owner.stop();
        throw error;
      }
    }, "activate Agent usage statistics");
  }
}).activate;
