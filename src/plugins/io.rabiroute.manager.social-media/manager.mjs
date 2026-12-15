import { definePlugin, ownPluginAcceptedWork } from "@rabiroute/plugin-sdk";
import os from "node:os";
import path from "node:path";
import { createImplementation } from "./manager-runtime.mjs";

/**
 * Social publishing is an action capability, not a message endpoint: nothing
 * here receives inbound events. Each platform message endpoint owns its
 * callbacks and account context, and contributes its own connector picker entry.
 */

/**
 * Where the duplicate check keeps its read-only credential.
 *
 * The plugin context exposes no data directory, so the location is resolved here once and can be
 * overridden by config or environment. It deliberately does not fall back to `process.cwd()`:
 * that is the install root, and a write there would end up inside the release payload.
 */
function resolveInventoryRoot(config) {
  const configured = config && typeof config === "object" ? config : {};
  const explicit = String(configured.inventoryDataRoot ?? "").trim();
  if (explicit) return explicit;
  const env = String(process.env.RABIROUTE_DATA_ROOT ?? "").trim();
  if (env) return env;
  const base = process.env.LOCALAPPDATA || process.env.USERPROFILE || os.homedir();
  return path.join(base, "RabiRoute", "data");
}

export const activate = definePlugin({ async activate(context) {
  const host = context.services.require("host.message-endpoints@1");
  const service = { instanceId: context.identity.instanceId };
  context.contributions.register({
    kind: "page", id: "social-publish-page",
    value: {
      surface: "web.pages", label: { fallback: "社媒投稿" }, routeId: "global.social-publish",
      rendererId: "builtin.web-page.social-publish.v1", slot: "global", hosts: ["web"], order: 67
    }
  });
  if (host.manager.readOnly) {
    context.services.provide("manager.social-media@1", Object.freeze(service));
    return;
  }
  // X publishes through a browser compose page owned by the login-browser plugin. This stays
  // optional so the social-media manager still loads when that plugin is absent.
  const { createSocialMediaOperations } = createImplementation(host);
  const loginBrowser = context.services.optional("manager.login-browser@1");
  const dataRoot = resolveInventoryRoot(context.config);
  const operations = createSocialMediaOperations({
    config: context.config, dataRoot, routeSnapshots: type => host.routeSnapshots(type),
    browserAccounts: loginBrowser
      ? { summary: platform => loginBrowser.accountSummary?.(platform),
          postX: input => loginBrowser.postX?.(input),
          startLogin: (platform, account) => loginBrowser.startLogin?.(platform, account),
          loginState: (platform, account) => loginBrowser.loginState?.(platform, account),
          cancelLogin: (platform, account) => loginBrowser.cancelLogin?.(platform, account) }
      : undefined
  });
  const work = ownPluginAcceptedWork(context, "Bilibili video submissions");
  context.services.provide("manager.social-media@1", Object.freeze({ ...service,
    submitBilibiliVideo: input => work.runAcceptedWork(() => operations.submitBilibiliVideo(input))
  }));
  context.effects.add(async () => {
    const registered = await host.manager.routes.registerOperationsAsync(
      context.identity.instanceId, operations, context.lifecycle.signal);
    return () => {
      // Sign-in sessions hold child processes; retiring this generation must release them.
      operations.shutdown?.();
      registered.dispose();
    };
  }, "register social-media operations");
} }).activate;
