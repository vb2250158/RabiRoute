// Shared source. Run node scripts/sync-agent-hook-runtime.mjs after edits.
// One foreground allowance across discovery, optional instance transport,
// dispatch and body consumption. Embedded hosts can share a signal across events.
export const HOOK_BUDGET_MS = 800;
export function hookSignal(parent, ms = HOOK_BUDGET_MS) {
  const limit = AbortSignal.timeout(Math.max(1, Math.min(HOOK_BUDGET_MS, Math.floor(ms))));
  return parent ? AbortSignal.any([parent, limit]) : limit;
}

export function withinHook(signal, run) {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    const clean = () => signal.removeEventListener("abort", abort);
    try { Promise.resolve(run()).then(resolve, reject).finally(clean); }
    catch (error) { clean(); reject(error); }
  });
}

// Keep the original input for policy decisions and write detection. Manager
// uses only a bounded head/tail of tool output, plus a full failure check.
export function hookBody(input) {
  const body = JSON.stringify(input);
  if (Buffer.byteLength(body) <= 256 * 1024 || (input.eventName ?? input.hook_event_name) !== "PostToolUse") return body;
  const key = input.tool_response != null ? "tool_response" : "toolResponse";
  const value = input[key];
  if (value == null) return body;
  const text = typeof value === "string" ? value : JSON.stringify(value);
  if (text.length <= 18000) return body;
  const failed = /(?:\bfailed\b|\berror\b|\bno changes?\b|\bunchanged\b|exit code\s*[1-9])/i.test(text);
  return JSON.stringify({ ...input, [key]: text.slice(0, 17150) + (failed ? "\n… failed …\n" : "\n…\n") + text.slice(-800) });
}

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import { pathToFileURL } from "node:url";

import { getTimeoutMs } from "./timeout-settings.mjs";


// Avoid initializing the full Fetch stack in every short-lived local Hook.
// Keep the connection for the identity check and the single business request.
function hookFetch(url, init) {
  if (!url.startsWith("http://")) return fetch(url, { ...init, redirect: "error" });
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: init.method, headers: init.headers, signal: init.signal }, res => {
      const chunks = [];
      res.on("data", chunk => chunks.push(chunk));
      res.on("error", reject);
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode,
          text: () => text, json: () => JSON.parse(text) });
      });
    });
    req.on("error", reject);
    req.end(init.body);
  });
}

// A worker may receive several events during one /meta read. Only overlap
// identical, anonymous local reads. No identity survives the in-flight GET.
// Each discovery still checks its own descriptor and pins both IDs on POST.
function discoveryTransport() {
  const pending = new Map();
  return async (url, init = {}) => {
    if (!url.startsWith("http://") || !url.endsWith("/meta") || init.headers || init.body ||
        (init.method && init.method !== "GET") || !init.signal) return hookFetch(url, init);
    init.signal.throwIfAborted();
    let entry = pending.get(url);
    if (!entry) {
      const controller = new AbortController();
      const promise = hookFetch(url, { ...init, signal: controller.signal }).finally(() => {
        if (pending.get(url) === entry) pending.delete(url);
      });
      entry = { controller, promise, users: 0 };
      pending.set(url, entry);
    }
    entry.users++;
    try { return await withinHook(init.signal, () => entry.promise); }
    finally {
      if (--entry.users === 0 && pending.get(url) === entry) {
        pending.delete(url);
        entry.controller.abort();
      }
    }
  };
}

async function responseBody(response) {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return { code: -1, message: text };
  }
}

async function send(agentType, discover, pathname, init, options, lookup) {
  if (pathname === "/api/codex-hook/context" && !options.managerUrl && !options.env) {
    const directory = process.platform === "win32" ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "RabiAgent") : process.platform === "darwin" ? path.join(os.homedir(), "Library", "Application Support", "RabiAgent") : path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"), "RabiAgent");
    const helper = path.join(directory, "hook-client.mjs");
    if (fs.existsSync(helper)) {
      const { requestInstanceHook } = await import(pathToFileURL(helper).href);
      init.signal?.throwIfAborted();
      const result = await requestInstanceHook({ ...JSON.parse(init.body || "{}"), agentType }, path.join(directory, "config.json"), withSignal(fetch, init.signal));
      if (result !== undefined) return result;
    }
  }
  const identity = options.managerUrl ? null : await discover({ env: options.env, signal: init.signal, fetch: lookup });
  const managerUrl = String(options.managerUrl || identity.managerBaseUrl).replace(/\/+$/, "");
  init.signal?.throwIfAborted();
  const controller = new AbortController();
  let unconfirmed = pathname === "/api/codex-hook/context";
  const timeoutMs = Number(options.timeoutMs ?? getTimeoutMs("hooks.manager.request", 8000, options.env ?? process.env));
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await (options.managerUrl ? fetch : hookFetch)(`${managerUrl}${pathname}`, {
      ...init,
      headers: {
        accept: "application/json",
        ...(init.body ? { "content-type": "application/json; charset=utf-8" } : {}),
        ...init.headers,
        ...(identity ? {
          "x-rabiroute-expected-application-generation-id": identity.applicationGenerationId,
          "x-rabiroute-expected-manager-instance-id": identity.managerInstanceId
        } : {})
      },
      signal: init.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal
    });
    const payload = await responseBody(response);
    // The context handler never returns 404. During plugin activation the
    // operation may not be registered yet. Never replay an ambiguous POST.
    if (response.status === 404 && pathname === "/api/codex-hook/context" && !options.rediscovered
        && !options.managerUrl && !response.redirected && payload?.commitState === "not_started") {
      await new Promise(resolve => setTimeout(resolve, 85));
      init.signal?.throwIfAborted();
      return send(agentType, discover, pathname, init, { ...options, rediscovered: true }, lookup);
    }
    if (payload?.commitState === "not_started") unconfirmed = false;
    if (!response.ok || payload?.code === -1) {
      throw new Error(String(payload?.message || `Rabi Manager request failed: HTTP ${response.status}`));
    }
    if (pathname === "/api/codex-hook/context" && (!payload?.data || typeof payload.data !== "object" || Array.isArray(payload.data))) {
      throw new Error("Missing Hook receipt");
    }
    return payload?.data;
  } catch (error) {
    if (unconfirmed) {
      const code = error?.cause?.code ?? error?.code;
      // Fetch rejects forbidden ports before it opens a socket.
      if (error?.cause?.message !== "bad port" && !["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"].includes(code)) {
        throw Object.assign(new Error("Unconfirmed Hook receipt", { cause: error }), { uncertain: true });
      }
    }
    if (error?.name === "AbortError") throw new Error(`Rabi Manager request timed out after ${timeoutMs} ms.`);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function withSignal(fetcher, signal) {
  return (url, init = {}) => fetcher(url, { ...init,
    signal: init.signal ? AbortSignal.any([signal, init.signal]) : signal });
}

export function createHookClient(agentType, discover) {
  const lookup = discoveryTransport();
  const resolveManagerUrl = async (env = process.env) => (await discover({ env, fetch: hookFetch })).managerBaseUrl;
  const requestManager = (pathname, init = {}, options = {}) => {
    if (pathname !== "/api/codex-hook/context") return send(agentType, discover, pathname, init, options, lookup);
    const signal = hookSignal(options.signal ?? init.signal);
    return withinHook(signal, () => send(agentType, discover, pathname, { ...init, signal }, options, lookup));
  };
  const submitHook = (input, options) => {
    // Bind the provider at the adapter boundary. Keep legacy untagged Codex
    // events byte-compatible. Other adapters must never default to Codex.
    const event = agentType === "codex" && input.agentType == null ? input : { ...input, agentType };
    return requestManager("/api/codex-hook/context", { method: "POST", body: hookBody(event) }, options);
  };
  return { resolveManagerUrl, requestManager, submitHook };
}

/**
 * Standalone Hook packages share this display contract. Receipt recovery stays
 * with the delivery owner; consuming a result never resends its message.
 */
export function completionDeliveryMessages(deliveries) {
  if (!Array.isArray(deliveries)) return [];
  return deliveries.flatMap(delivery => {
    if (!delivery || typeof delivery !== "object") return [];
    const status = String(delivery.status || delivery.state || "unknown");
    if (["sent", "received", "ignored", "skipped"].includes(status)) return [];
    const outcome = status === "failed" ? "发送失败"
      : status === "blocked" ? "发送受阻"
      : status === "cancelled" ? "已取消" : "送达待确认";
    const deliveryId = typeof delivery.deliveryId === "string" && delivery.deliveryId.trim() ? delivery.deliveryId : "未返回";
    const recoveryState = typeof delivery.recoveryState === "string" && delivery.recoveryState.trim() ? delivery.recoveryState : "未返回";
    const rule = typeof delivery.ruleId === "string" && delivery.ruleId ? `规则 ${delivery.ruleId}；` : "";
    const reason = typeof delivery.reason === "string" ? delivery.reason : typeof delivery.error === "string" ? delivery.error : "";
    return [`Rabi 完成通知${outcome}：${rule}投递编号 ${deliveryId}；投递状态 ${status}；恢复状态 ${recoveryState}${reason ? `；${reason}` : ""}`];
  });
}

// Used only in single-event executables. Reserve time for shell startup and exit.
export function commandSignal() {
  // Allow for process creation on a busy host while preserving a bounded
  // dispatch window. The caller still owns its hard wall-clock deadline.
  const remaining = Math.max(240, Math.min(400, Math.floor(620 - process.uptime() * 1000)));
  setTimeout(() => process.exit(0), remaining + 65).unref();
  return hookSignal(undefined, remaining);
}

function hookOutput(eventName, additionalContext, systemMessage) {
  if (!additionalContext) return null;
  return {
    ...(["SessionStart", "UserPromptSubmit"].includes(eventName) ? { continue: true } : {}),
    ...(systemMessage ? { systemMessage } : {}),
    hookSpecificOutput: {
      hookEventName: eventName,
      additionalContext
    }
  };
}

function shouldExposeManagerFailure(input) {
  return String(input?.hook_event_name || "") === "SessionStart"
    || String(input?.prompt || "").toLowerCase().includes("[rabi:");
}

export function createCommandHook({ submitHook, name, toManager = input => input }) {
  return async function handleHookInput(input, options = {}) {
    const eventName = String(input?.hook_event_name || "");
    if (!["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Stop"].includes(eventName)) return null;
    try {
      const data = await submitHook(toManager(input), options);
      if (eventName === "PreToolUse" && data?.toolDecision?.permissionDecision === "deny") {
        const reason = String(data.toolDecision.reason || "RabiRoute blocked this direct Agent task delivery.");
        return {
          systemMessage: reason,
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            permissionDecision: "deny",
            permissionDecisionReason: reason
          }
        };
      }
      if (eventName === "Stop") {
        if (!input.stop_hook_active && data?.followup?.decision === "block" && data.followup.reason) {
          return { decision: "block", reason: String(data.followup.reason) };
        }
        const completion = data?.planTaskCompletion;
        const projectFileChangeReminder = data?.projectFileChangeReminder;
        const agentRequestStop = data?.agentRequestStop;
        const messages = completionDeliveryMessages(data?.completionDeliveries);
        if (agentRequestStop?.status === "failed") {
          messages.push(`Rabi Agent request Stop check failed: ${agentRequestStop.error || agentRequestStop.reason || "unknown error"}`);
        }
        if (projectFileChangeReminder?.status === "failed") {
          messages.push(`Rabi 项目文件改动后的计划检查提醒未完成：${projectFileChangeReminder.error || projectFileChangeReminder.reason || "unknown error"}`);
        }
        if (projectFileChangeReminder?.status === "delivered") {
          messages.push("本轮已修改项目文件。请检查绑定计划的 status、currentStep、steps、证据和附件是否需要按实际进展更新；RabiRoute 没有自动修改计划。");
        }
        if (completion?.status === "failed") {
          messages.push(`Rabi plan-task completion reminder failed: ${completion.error || completion.reason || "unknown error"}`);
        }
        return messages.length > 0 ? { systemMessage: messages.join("\n") } : null;
      }
      return hookOutput(eventName, String(data?.additionalContext || ""));
    } catch (error) {
      if (eventName === "Stop") {
        if (error?.uncertain || options.signal?.aborted || error?.name === "TimeoutError") return { systemMessage: "Rabi 计划完成提醒或项目文件改动检查提醒可能未送达，结果待确认。请核对原轮次记录，勿重复发送。" };
        return { systemMessage: "Rabi 计划完成提醒或项目文件改动检查提醒未送达，请检查 Manager 连接。" };
      }
      if (!shouldExposeManagerFailure(input)) return null;
      return hookOutput(
        eventName,
        `[Rabi ${name}]\nRabi PC Manager 当前不可用，请检查连接。\n本轮没有注入角色、计划、记忆或角色技能；不得使用插件本地缓存补造上下文。`,
        `Rabi PC context service is unavailable; ${name} continued without invented Rabi context.`
      );
    }
  };
}
