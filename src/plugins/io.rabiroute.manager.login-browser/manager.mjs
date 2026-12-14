import { definePlugin } from "@rabiroute/plugin-sdk";
import { createLoginBroker } from "./loginBroker.mjs";
import { createBrowserAccountStore, resolveDataRoot } from "./accountStore.mjs";
import { createXPublisher } from "./xPublisher.mjs";
import { ENDPOINT_OWNED_PLATFORMS, publicSessionState } from "./sessionView.mjs";

const path = "/api/message/login-browser/:platform/sessions/:id";
const empty = { type: "object", additionalProperties: false };
const envelope = { type: "object", additionalProperties: true };
// A single-letter platform name is valid (X); the first character still has to be a letter.
const platformField = { type: "string", pattern: "^[a-z][a-z0-9-]{0,39}$" };
const idField = { type: "string", pattern: "^[A-Za-z0-9_-]{8,64}$" };

/**
 * One shared login surface for every message endpoint that needs a real browser to log in.
 *
 * Commands are `start`, `status`, `events` and `cancel`. The broker owns the browser's lifetime:
 * it releases the process as soon as a login succeeds, fails, is cancelled, idles out or the
 * plugin unloads.
 */
export const activate = definePlugin({ activate(context) {
  const host = context.services.require("host.message-endpoints@1");
  const store = createBrowserAccountStore(resolveDataRoot(context.config));
  /**
   * Store the session the moment sign-in succeeds. Reading is not a prerequisite: a login
   * nobody happens to poll must still leave a credential the publisher can use.
   */
  const onReady = (session, state) => {
    if (state?.state !== "ready" || !state.cookies) return;
    try { store.save(session.platform, state.cookies); } catch { /* endpoint-owned platforms keep their own sink */ }
  };
  const broker = createLoginBroker({ onReady });
  const publishX = createXPublisher({ host: broker.browserHost });
  const signal = context.lifecycle.signal;
  context.effects.add(async () => () => broker.shutdown(), "浏览器扫码登录会话");
  signal.addEventListener("abort", () => { void broker.shutdown(); }, { once: true });

  /**
   * The session state a caller may read. For X the cookie never leaves the server: this plugin
   * already stored it and the publisher reads it from the store. Xiaohongshu and Douyin are
   * endpoint-owned: their card writes the captured cookies into that Route's own account
   * store, so it still needs them in the ready state.
   */
  const storedSessions = new WeakSet();
  function publicState(platform, state) {
    if (!state || typeof state !== "object") return undefined;
    const { cookies } = state;
    if (state.state === "ready" && cookies && typeof cookies === "object" && !storedSessions.has(state)) {
      storedSessions.add(state);
      try { store.save(platform, cookies); } catch { /* endpoint-owned platforms keep their own sink */ }
    }
    return publicSessionState(platform, state);
  }

  context.services.provide("manager.login-browser@1", Object.freeze({
    instanceId: context.identity.instanceId,
    async open(platform, id) { return broker.start(platform, id); },
    get(id) { return broker.get(id); },
    async cancel(id) { return broker.cancel(id); },
    list() { return broker.list(); },
    /** Summary only: a cookie value never leaves the store through a read. */
    accountSummary(platform) { return store.summary(platform); },
    /**
     * Start a browser sign-in for a platform that has no CLI path (X). The broker inserts the
     * session synchronously, so the caller gets its state immediately while the page loads.
     */
    startLogin(platform, account) {
      const id = `${platform}:${account}`;
      const existing = broker.get(id);
      if (existing) return { started: true, platform, account, state: publicState(platform, existing.state) };
      void broker.start(platform, id).catch(() => undefined);
      const session = broker.get(id);
      return { started: true, platform, account,
        state: publicState(platform, session?.state ?? { state: "starting" }) ?? { state: "starting" } };
    },
    loginState(platform, account) {
      const session = broker.get(`${platform}:${account}`);
      return session ? publicState(platform, session.state) : undefined;
    },
    async cancelLogin(platform, account) {
      const state = await broker.cancel(`${platform}:${account}`);
      return Boolean(state);
    },
    /** Post through the X compose page using the saved session. */
    async postX(input) {
      const saved = store.load("x");
      if (!saved) return { posted: false, uncertain: false, error: "X 尚未登录，请先在社媒页完成浏览器登录。" };
      return publishX(input ?? {}, saved);
    },
    /** Endpoint plugins own the credential sink; they receive captured cookies here. */
    platforms: () => [...ENDPOINT_OWNED_PLATFORMS, "x"]
  }));

  const operations = [];
  const failure = (status, message) => ({ status, headers: { "cache-control": "no-store" }, body: { code: -1, message } });
  const success = data => ({ status: 200, headers: { "cache-control": "no-store" }, body: { code: 0, data } });

  function contract(operationId, method, suffix, description, transport = "http") {
    return {
      operationId, contractVersion: "1.0.0", method, pathTemplate: path + suffix, transport, exposure: "public",
      description,
      request: { path: { ...empty, properties: { platform: platformField, id: idField }, required: ["platform", "id"] },
        query: transport === "sse"
          ? { ...empty, properties: { applicationGenerationId: { type: "string", minLength: 1, maxLength: 128 } },
              required: ["applicationGenerationId"] }
          : empty,
        headers: { type: "object", additionalProperties: true }, body: { kind: "none" } },
      responses: transport === "sse"
        ? { "200": { mediaType: "text/event-stream", stream: { framing: "sse-json", maxFrameBytes: 256 * 1024,
            frameSchema: { ...empty, required: ["event", "data"], properties: { event: { const: "login_state" },
              data: envelope } },
            completion: "Return the current state on connection, then every newer state until a terminal one.",
            cancellation: "Detach this reader when the stream closes. The session belongs to start and cancel." } },
          default: { mediaType: "application/json", schema: envelope } }
        : { "200": { mediaType: "application/json", schema: envelope }, default: { mediaType: "application/json", schema: envelope } },
      effects: { mode: method === "GET" ? "native-read" : "credential-management", description },
      recovery: { strategy: "original-qr-session", receiptPath: path,
        description: "用原平台和会话编号查询同一登录会话的状态。" },
      validators: [{ id: "login-browser-manager-fence", description: "所有请求都绑定当前 Manager 实例。" }]
    };
  }

  operations.push({
    contract: contract("manager.login-browser.start", "POST", "", "打开本机浏览器并开始平台扫码登录。"),
    discovery: { title: "开始浏览器扫码登录", summary: "由 Rabi 打开可见浏览器窗口，用户扫码或验证码登录，成功后自动关闭。",
      tags: ["登录", "扫码", "浏览器"], provider: "login-browser" },
    async handler(input) {
      if (signal.aborted) return failure(503, "登录服务暂不可用。");
      try {
        const session = await broker.start(input.path.platform, input.path.id);
        return success(publicState(input.path.platform, session.state));
      } catch (error) {
        return failure(400, error instanceof Error ? error.message : "无法开始登录。");
      }
    }
  });

  operations.push({
    contract: contract("manager.login-browser.status", "GET", "/status", "查询浏览器扫码登录会话状态。"),
    discovery: { title: "查询浏览器扫码登录", summary: "读取同一登录会话的二维码、扫码进度或结果。",
      tags: ["登录", "扫码"], provider: "login-browser" },
    handler(input) {
      const session = broker.get(input.path.id);
      if (!session) return failure(404, "登录会话已结束。");
      // Never hand cookies back over a read: a successful login is stored server-side.
      return success(publicState(session.platform, session.state));
    }
  });

  operations.push({
    contract: contract("manager.login-browser.cancel", "DELETE", "/cancel", "结束登录会话并释放浏览器。"),
    discovery: { title: "结束浏览器扫码登录", summary: "立即关闭该会话的浏览器窗口。", tags: ["登录"], provider: "login-browser" },
    async handler(input) {
      const state = await broker.cancel(input.path.id);
      if (!state) return failure(404, "登录会话已结束。");
      // Only the terminal state name: a cancel must not leak the cookies a session had captured.
      return success({ state: state.state });
    }
  });

  operations.push({
    contract: contract("manager.login-browser.events", "GET", "/events", "订阅浏览器扫码登录状态变化。", "sse"),
    discovery: { title: "订阅浏览器扫码登录", summary: "持续接收同一登录会话的二维码与结果。",
      tags: ["登录", "扫码", "订阅"], provider: "login-browser" },
    handler(input) {
      const session = broker.get(input.path.id);
      if (!session) return failure(404, "登录会话已结束。");
      const reader = new AbortController();
      const active = AbortSignal.any([signal, reader.signal]);
      const frames = (async function* () {
        let sent;
        try {
          while (!active.aborted) {
            if (sent !== session.state) {
              sent = session.state;
              // Cookies stay server-side; the stream carries the state, never the credential.
              yield { event: "login_state", data: publicState(session.platform, sent) };
              if (sent?.state !== "starting" && sent?.state !== "waiting") return;
            } else {
              await new Promise(resolve => session.updates.once("changed", resolve));
            }
          }
        } catch (error) { if (!active.aborted) throw error; }
      })();
      return { status: 200, headers: { "cache-control": "private, no-store, no-transform", "x-accel-buffering": "no" },
        stream: { frames, signal: active, cancel: () => reader.abort() } };
    }
  });

  /**
   * A platform session captured by browser sign-in, for platforms that have no message endpoint
   * of their own (X). `GET` reports whether one is saved, `PUT` stores what a login returned,
   * `DELETE` removes it. The cookies never appear in a read response.
   */
  const accountPath = "/api/message/login-browser/:platform/account";
  const accountOps = [["GET", "read"], ["PUT", "save"], ["DELETE", "delete"]].map(([method, action]) => ({
    contract: {
      operationId: `manager.login-browser.account.${action}`, contractVersion: "1.0.0", method,
      pathTemplate: accountPath, exposure: "public", transport: "http", description:
        action === "read" ? "读取浏览器登录保存的本机账号凭据摘要"
          : action === "save" ? "保存浏览器登录得到的本机账号凭据" : "移除本机账号凭据",
      request: {
        path: { ...empty, properties: { platform: platformField }, required: ["platform"] },
        query: empty, headers: { type: "object", additionalProperties: true },
        body: action === "save"
          ? { kind: "json", maxBytes: 32_768, schema: { ...empty, properties: {
              cookies: { type: "object", additionalProperties: { type: "string" } } }, required: ["cookies"] } }
          : { kind: "none" }
      },
      responses: { "200": { mediaType: "application/json", schema: envelope },
        default: { mediaType: "application/json", schema: envelope } },
      effects: { mode: action === "read" ? "read-only" : "credential-management",
        description: "浏览器登录捕获的本机账号凭据，加密保存在 Rabi 自己的数据目录。" },
      recovery: { strategy: "read-current-state", description: "重新读取同一平台的凭据摘要。" },
      validators: [{ id: "login-browser-manager-fence", description: "所有请求都绑定当前 Manager 实例。" }]
    },
    discovery: { title: `浏览器登录凭据 ${action}`, summary: "保存浏览器登录捕获的平台账号会话。",
      tags: ["登录", "凭据"], provider: "login-browser" },
    handler(input) {
      if (signal.aborted) return failure(503, "登录服务暂不可用。");
      const platform = String(input.path?.platform ?? "");
      try {
        if (action === "read") {
          return success({ platform, saved: store.summary(platform) ?? null });
        }
        if (action === "delete") {
          return success({ platform, removed: store.clear(platform) });
        }
        const saved = store.save(platform, input.body?.cookies ?? {});
        return success({ platform, saved });
      } catch (error) {
        return failure(400, error instanceof Error ? error.message : "账号凭据操作未完成。");
      }
    }
  }));

  /**
   * X has no published write API and no CLI support, so posting drives the compose page in the
   * same browser host the sign-in uses. The outcome is only `posted` when the dialog actually
   * closed; anything else is uncertain and the caller must check the profile before retrying.
   */
  const xPath = "/api/message/login-browser/x/posts";
  operations.push(...accountOps, {
    contract: {
      operationId: "manager.login-browser.x.publish", contractVersion: "1.0.0", method: "POST",
      pathTemplate: xPath, exposure: "public", transport: "http",
      description: "在 X 上发布一条帖子或媒体（通过浏览器投稿页）。",
      request: {
        path: empty, query: empty, headers: { type: "object", additionalProperties: true },
        body: { kind: "json", maxBytes: 64 * 1024, schema: { ...empty, properties: {
          text: { type: "string", maxLength: 2000 },
          media: { type: "array", items: { type: "string" }, maxItems: 4 } } }, required: [] }
      },
      responses: { "200": { mediaType: "application/json", schema: envelope },
        default: { mediaType: "application/json", schema: envelope } },
      effects: { mode: "write", description: "在 X 投稿页真实发布一条内容，不可撤销。" },
      recovery: { strategy: "inspect-original-state",
        description: "结果未知时先到 X 主页核对，不要直接重发。" },
      validators: [{ id: "login-browser-manager-fence", description: "所有请求都绑定当前 Manager 实例。" }]
    },
    discovery: { title: "在 X 发布帖子", summary: "用已保存的浏览器登录态，在 X 投稿页发布文字与媒体。",
      tags: ["X", "投稿", "浏览器"], provider: "login-browser" },
    async handler(input) {
      if (signal.aborted) return failure(503, "登录服务暂不可用。");
      const saved = store.load("x");
      if (!saved) return failure(409, "X 尚未登录，请先在社媒页完成浏览器登录。");
      const result = await publishX({ text: input.body?.text ?? "", media: input.body?.media ?? [] }, saved);
      return result.posted
        ? success({ posted: true, uncertain: false, text: result.text, media: result.media })
        : { status: 400, headers: { "cache-control": "no-store" },
            body: { code: -1, posted: false, uncertain: result.uncertain === true, error: String(result.error ?? "投稿未完成。") } };
    }
  });

  context.effects.add(async () => {
    const registration = await host.manager.routes.registerOperationsAsync(
      context.identity.instanceId, operations, signal);
    return () => registration.dispose();
  }, "浏览器扫码登录 operations");
} }).activate;
