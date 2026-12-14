import { EventEmitter, once } from "node:events";
import { existsSync, watch } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";

const statusFileName = "gateway-status.json";
const empty = { type: "object", additionalProperties: false };
const object = { type: "object", additionalProperties: true };

function availableDirectory(directory) {
  let parent = directory;
  while (!existsSync(parent)) {
    const next = dirname(parent);
    if (next === parent) return undefined;
    parent = next;
  }
  return parent;
}

async function readLoginState(path, signal) {
  let raw;
  try {
    raw = JSON.parse(await readFile(path, { encoding: "utf8", signal })).messageAdapters?.weixin;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  if (!raw || typeof raw !== "object") return null;
  return {
    loginRequired: raw.loginRequired === true,
    loggedIn: raw.loggedIn === true,
    credentialsRetained: raw.credentialsRetained === true,
    ...Object.fromEntries(["accountId", "qrStatus", "qrCodeDataUrl", "loginAttemptId", "lastError"]
      .filter(key => typeof raw[key] === "string").map(key => [key, raw[key]]))
  };
}

export function weixinLoginEvents(manager, ownerSignal) {
  function routeDirectory(routeId) {
    const route = manager.readRoute(routeId);
    if (!route || route.enabled === false || !route.messageAdapters?.includes("weixin") ||
        route.messageAdaptersDisabled?.includes("weixin")) return undefined;
    return manager.routeDataDir?.(routeId);
  }
  const fail = (status, message) => ({ status, headers: { "cache-control": "no-store" }, body: { code: -1, message } });
  return {
    contract: {
      operationId: "manager.weixin.login.events", contractVersion: "1.0.0", method: "GET",
      pathTemplate: "/api/message/weixin/routes/:routeId/login/events", exposure: "public", transport: "sse",
      description: "订阅当前 Route 的微信二维码、验证码要求和授权状态。",
      request: {
        path: { ...empty, required: ["routeId"], properties: { routeId: { type: "string", minLength: 1, maxLength: 256 } } },
        query: empty, headers: object, body: { kind: "none" }
      },
      responses: {
        "200": { mediaType: "text/event-stream", stream: {
          framing: "sse-json", maxFrameBytes: 256 * 1024,
          frameSchema: { ...empty, required: ["event", "data"], properties: {
            event: { const: "weixin_login_status" }, data: object
          } },
          completion: "Emit an initial projection and changed login state until disconnect or route retirement.",
          cancellation: "Close the active directory watcher and discard queued reads."
        } },
        default: { mediaType: "application/json", schema: object }
      },
      effects: { mode: "subscription", description: "Observe the original Gateway status file without sending a provider request." },
      recovery: { strategy: "reconnect-and-refresh", description: "Reconnect to the same Route to obtain its current login status." },
      validators: [{ id: "weixin-route", description: "当前 Route 必须启用微信机器人。" }]
    },
    handler(input) {
      const authorized = () => manager.access(input.request, input.url);
      if (!authorized()) return fail(403, "当前连接无权管理微信机器人。");
      if (ownerSignal.aborted) return fail(503, "微信机器人状态暂不可用。");
      const { routeId } = input.path;
      const directory = routeDirectory(routeId);
      if (!directory) return fail(404, "此 Route 未启用微信机器人。");
      const controller = new AbortController();
      const signal = AbortSignal.any([ownerSignal, controller.signal]);
      const notify = new EventEmitter();
      const statusPath = join(directory, statusFileName);
      let watcher;
      let watchedDirectory;
      let debounce;
      let dirty = true;

      function cleanup() {
        watcher?.close();
        watcher = undefined;
        if (debounce !== undefined) clearTimeout(debounce);
        debounce = undefined;
      }

      function cancel() {
        controller.abort();
        cleanup();
      }

      function watchDirectory() {
        const parent = availableDirectory(directory);
        if (parent === watchedDirectory) return;
        watcher?.close();
        watchedDirectory = parent;
        if (!parent) return;
        const matchingName = parent === directory ? statusFileName : relative(parent, directory).split(/[\\/]/)[0];
        watcher = watch(parent, { persistent: false }, (_, name) => {
          if (name && basename(name) !== matchingName) return;
          if (debounce !== undefined) return;
          debounce = setTimeout(() => {
            debounce = undefined;
            dirty = true;
            notify.emit("changed");
          }, 30);
        });
        watcher.once("error", cancel);
        // A directory can be created between discovery and attaching the parent watcher.
        if (parent !== directory && existsSync(join(parent, matchingName))) dirty = true;
      }

      const frames = (async function* () {
        let previous;
        try {
          while (!signal.aborted && authorized() && routeDirectory(routeId) === directory) {
            if (!dirty) {
              await once(notify, "changed", { signal });
              continue;
            }
            dirty = false;
            watchDirectory();
            let state;
            try { state = await readLoginState(statusPath, signal); }
            catch (error) { if (error instanceof SyntaxError) continue; throw error; }
            if (signal.aborted || !authorized() || routeDirectory(routeId) !== directory) return;
            const signature = JSON.stringify(state);
            if (signature === previous) continue;
            previous = signature;
            yield { event: "weixin_login_status", data: { routeId, state } };
          }
        } catch (error) { if (!signal.aborted) throw error; }
        finally { cleanup(); }
      })();
      return { status: 200, headers: { "cache-control": "private, no-store, no-transform", "x-accel-buffering": "no" },
        stream: { frames, signal, cancel } };
    }
  };
}
