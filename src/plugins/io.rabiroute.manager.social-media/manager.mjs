import { definePlugin } from "@rabiroute/plugin-sdk";
import { createSocialMediaOperations } from "./src/manager/socialMediaOperations.mjs";

/**
 * Social publishing is an action capability, not a message endpoint: nothing
 * here receives inbound events, so it is deliberately absent from the message
 * connector picker. Private messages and comment ingestion have no lawful route
 * on Chinese platforms — see docs/social-media-integration-assessment.md.
 */
export const activate = definePlugin({ async activate(context) {
  const host = context.services.require("host.message-endpoints@1");
  context.services.provide("manager.social-media@1", Object.freeze({ instanceId: context.identity.instanceId }));
  if (host.manager.readOnly) return;
  context.effects.add(async () => {
    const operations = await host.manager.routes.registerOperationsAsync(
      context.identity.instanceId, createSocialMediaOperations({ config: context.config }), context.lifecycle.signal
    );
    return () => operations.dispose();
  }, "register social-media operations");
} }).activate;
