import { createImplementation as createEgress, hostModules as egressModules } from "./egress-runtime.mjs";
import { definePlugin, ownMessageEndpointEgress, ownMessageEndpoint } from "@rabiroute/plugin-sdk";
import { createEndpoint, hostModules } from "./runtime.mjs";
export const activate = definePlugin({ async activate(context) {
  const runtime = context.services.require("host.message-endpoints@1");
  // Email owns every transport field. The shared boot config has no mail defaults to inherit.
  const host = runtime.forActivation({ ...context.config, __routeInheritedFields: [] });
  await host.prepareModules(egressModules);
  const egress = createEgress(host);
  ownMessageEndpointEgress(context, { type: "email", operations: egress, sendVariants: [egress.emailTextVariant], dispose: () => egress.disposeEmailClients() });
  await host.prepareModules(hostModules);
  const endpoint = createEndpoint(host);
  context.services.provide("endpoint.email@1", Object.freeze({ type: "email" }));
  ownMessageEndpoint(context, endpoint);
} }).activate;
