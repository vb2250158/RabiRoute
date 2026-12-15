import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";

const stateLimit = 8 * 1024 * 1024;
const responseLimit = 1024 * 1024;
const requestTimeout = 12_000;
const eventLimit = 200;
const platforms = new Set(["douyin-personal", "xiaohongshu-personal"]);

function identifier(value, limit = 512) {
  return typeof value === "string" && value.length > 0 && value.length <= limit
    && value === value.trim() && !/[\u0000-\u0020\u007f]/u.test(value);
}

function messageText(value) {
  return typeof value === "string" && value.length <= 10_000 && value.trim().length > 0
    && !/[\u0000\u007f]/u.test(value);
}

function loopbackBase(value) {
  if (typeof value !== "string" || !/^http:\/\/(?:127\.0\.0\.1|\[::1\])(?::\d{1,5})?\/?$/u.test(value)) {
    throw new Error("Personal inbox bridge URL must use a literal loopback address.");
  }
  const url = new URL(value);
  if (url.port === "0") throw new Error("Personal inbox bridge requires a listening port.");
  return url;
}

// Native HTTP keeps this local credential off environment proxies. Redirects
// are returned as status codes and rejected by the caller, never followed.
function localFetch(url, { method, headers, body, signal }) {
  return new Promise((resolve, reject) => {
    const request = http.request(url, { method, headers, signal, agent: false }, response => {
      try {
        const status = response.statusCode ?? 502;
        if (status === 204 || status === 205 || status === 304) {
          response.resume();
          resolve(new Response(null, { status, headers: response.headers }));
          return;
        }
        resolve(new Response(Readable.toWeb(response), { status, headers: response.headers }));
      } catch (error) {
        response.destroy();
        reject(error);
      }
    });
    request.once("error", reject);
    request.end(body);
  });
}

function transport(base, tokenEnv, env, fetcher) {
  function token() {
    const value = env[tokenEnv];
    if (typeof value !== "string" || !/^[\x21-\x7e]{1,4096}$/u.test(value)) throw new Error("Personal inbox bridge token is unavailable.");
    return value;
  }
  async function readJson(response) {
    if (!response.body) throw new Error("Personal inbox bridge returned no receipt.");
    const reader = response.body.getReader();
    const chunks = [];
    let bytes = 0;
    try {
      while (true) {
        const next = await reader.read();
        if (next.done) break;
        bytes += next.value.byteLength;
        if (bytes > responseLimit) {
          await reader.cancel().catch(() => {});
          throw new Error("Personal inbox bridge response exceeded its size limit.");
        }
        chunks.push(Buffer.from(next.value));
      }
    } finally { reader.releaseLock(); }
    try { return JSON.parse(Buffer.concat(chunks, bytes).toString("utf8")); }
    catch { throw new Error("Personal inbox bridge returned invalid JSON."); }
  }
  async function request(route, { query = {}, body, signal, authorization = token() }) {
    const url = new URL(route, base);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
    const deadline = AbortSignal.timeout(requestTimeout);
    const lifetime = signal ? AbortSignal.any([signal, deadline]) : deadline;
    lifetime.throwIfAborted();
    let response;
    try {
      response = await fetcher(url, {
        method: body === undefined ? "GET" : "POST", redirect: "error", signal: lifetime,
        headers: {
          accept: "application/json", authorization: `Bearer ${authorization}`,
          ...(body === undefined ? {} : { "content-type": "application/json" })
        },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
    } catch {
      throw new Error("Personal inbox bridge request ended without a verified response.");
    }
    if (response.redirected || (response.status >= 300 && response.status < 400)) {
      await response.body?.cancel().catch(() => {});
      throw new Error("Personal inbox bridge redirected the request.");
    }
    try {
      return { status: response.status, data: await readJson(response) };
    } catch {
      throw new Error("Personal inbox bridge response could not be verified.");
    }
  }
  return { token, request };
}

function pairMap(rows, name) {
  if (!Array.isArray(rows) || rows.some(row => !Array.isArray(row) || row.length !== 2 || !identifier(row[0]))) {
    throw new Error(`Personal inbox bridge ${name} state cannot be verified.`);
  }
  const map = new Map(rows);
  if (map.size !== rows.length) throw new Error(`Personal inbox bridge ${name} state contains duplicate keys.`);
  return map;
}

function stateStore(filename, scope) {
  const folder = path.dirname(filename);
  const lockPath = filename + ".lock";
  const fresh = () => ({ cursor: "", events: new Map(), conversations: new Map(), replies: new Map() });
  async function read() {
    let saved;
    try {
      const stat = await fs.lstat(filename);
      if (!stat.isFile() || stat.size > stateLimit) throw new Error("File is invalid.");
      saved = JSON.parse(await fs.readFile(filename, "utf8"));
    } catch (error) {
      if (error?.code === "ENOENT") return fresh();
      throw new Error("Personal inbox bridge state cannot be read safely.");
    }
    if (saved?.version !== 1 || saved.platform !== scope.platform || saved.accountId !== scope.accountId
      || typeof saved.cursor !== "string" || saved.cursor.length > 2048) {
      throw new Error("Personal inbox bridge state belongs to a different account or version.");
    }
    const events = pairMap(saved.events, "events");
    const conversations = pairMap(saved.conversations, "conversations");
    const replies = pairMap(saved.replies, "replies");
    if ([...events.values()].some(row => !["pending", "accepted"].includes(row?.status)
      || !identifier(row.conversationId) || !/^[a-f0-9]{64}$/u.test(row.digest))
      || [...conversations.values()].some(row => row !== true)
      || [...replies.values()].some(row => !["unknown", "sent", "failed"].includes(row?.status)
        || !identifier(row.conversationId) || !/^[a-f0-9]{64}$/u.test(row.digest)
        || (row.status === "sent" && !identifier(row.messageId)))) {
      throw new Error("Personal inbox bridge stored records cannot be verified.");
    }
    return { cursor: saved.cursor, events, conversations, replies };
  }

  async function write(state) {
    const content = JSON.stringify({ version: 1, ...scope, cursor: state.cursor, events: [...state.events],
      conversations: [...state.conversations], replies: [...state.replies] }) + "\n";
    if (Buffer.byteLength(content) > stateLimit) throw new Error("Personal inbox bridge state reached its durable storage limit.");
    const temporary = path.join(folder, `.${path.basename(filename)}.${randomUUID()}.tmp`);
    const handle = await fs.open(temporary, "wx", 0o600);
    try {
      try { await handle.writeFile(content, "utf8"); await handle.sync(); }
      finally { await handle.close(); }
      for (let attempt = 0; ; attempt++) {
        try { await fs.rename(temporary, filename); break; }
        catch (error) {
          if (attempt >= 5 || !["EACCES", "EPERM", "EBUSY"].includes(error?.code)) throw error;
          await delay(10 * (attempt + 1));
        }
      }
    } finally {
      await fs.unlink(temporary).catch(() => {});
    }
  }

  async function change(update) {
    await fs.mkdir(folder, { recursive: true, mode: 0o700 });
    let lock;
    for (let attempt = 0; ; attempt++) {
      try { lock = await fs.open(lockPath, "wx", 0o600); break; }
      catch (error) {
        if (error?.code !== "EEXIST") throw error;
        if (attempt >= 24) throw new Error("Personal inbox bridge state is locked by another transaction.");
        await delay(25);
      }
    }
    try {
      const state = await read();
      const { value, save = false } = update(state);
      if (save) await write(state);
      return value;
    } finally {
      await lock.close();
      await fs.unlink(lockPath);
    }
  }
  return { read, change };
}

function digest(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function scoped(value, scope) {
  return value?.platform === scope.platform && value.accountId === scope.accountId;
}

function normalizePage(page, scope) {
  if (!scoped(page, scope) || !Array.isArray(page.events) || page.events.length > eventLimit
    || typeof page.nextCursor !== "string" || page.nextCursor.length > 2048 || /[\u0000-\u001f\u007f]/u.test(page.nextCursor)) {
    throw new Error("Personal inbox bridge returned an invalid inbox page.");
  }
  const events = page.events.map(row => {
    if (!identifier(row?.id) || !identifier(row.conversationId) || !identifier(row.senderId)
      || !messageText(row.text) || !Number.isSafeInteger(row.time) || row.time < 1
      || typeof row.isSelf !== "boolean" || (row.platform !== undefined && row.platform !== scope.platform)
      || (row.accountId !== undefined && row.accountId !== scope.accountId)) {
      throw new Error("Personal inbox bridge returned an invalid inbox event.");
    }
    return { id: row.id, ...scope, conversationId: row.conversationId, senderId: row.senderId,
      text: row.text, time: row.time, isSelf: row.isSelf || row.senderId === scope.accountId };
  });
  return { events, nextCursor: page.nextCursor };
}

function noDispatch(outcome) {
  return outcome === "not_started" || outcome === "not_committed";
}

function publicReceipt(record) {
  return { status: record.status, ...(record.messageId ? { messageId: record.messageId } : {}),
    ...(record.error ? { error: record.error } : {}), ...(record.confirmation ? { confirmation: record.confirmation } : {}) };
}

function resolveReceipt(receipt, scope, conversationId, deliveryId) {
  const data = receipt.data;
  if (!scoped(data, scope) || data.conversationId !== conversationId || data.deliveryId !== deliveryId) {
    return { status: "unknown", error: "Bridge reply identity could not be verified." };
  }
  if (receipt.status >= 200 && receipt.status < 300 && data.status === "sent" && identifier(data.messageId)) {
    return { status: "sent", messageId: data.messageId };
  }
  if (data.status === "failed" && noDispatch(data.outcome)) {
    return { status: "failed", error: "Bridge confirmed the reply was not committed." };
  }
  return { status: "unknown", error: "Bridge reply is awaiting a verified platform receipt.",
    ...(data.confirmation === "operator-observed" ? { confirmation: data.confirmation } : {}) };
}

/**
 * Loopback connector, version 1.
 *
 * GET /v1/inbox?platform&accountId&cursor -> {platform, accountId, events,
 *   nextCursor}. Return stable event IDs in delivery order until acknowledged
 *   by the input cursor. An event carries id, conversationId, senderId, text,
 *   time (Unix milliseconds), isSelf, and optional matching platform/accountId.
 *
 * POST /v1/reply -> payload {platform,accountId,conversationId,text,deliveryId}.
 * GET /v1/reply?platform&accountId&conversationId&deliveryId reads the same
 * receipt. Both reply responses carry the matching scope, conversationId,
 * deliveryId, and status. Only sent + actual platform messageId proves success.
 * An explicit failed + outcome:not_started|not_committed proves failure.
 * Both endpoints authenticate the Authorization: Bearer token. The caller
 * configures the connector and token separately from any platform login.
 */
export function createInboxBridge({ platform, accountId, baseUrl, tokenEnv, stateFile, env = process.env, fetcher = localFetch }) {
  if (!platforms.has(platform) || !identifier(accountId) || typeof tokenEnv !== "string"
    || !/^RABIROUTE_PERSONAL_[A-Z][A-Z0-9_]{0,95}$/u.test(tokenEnv) || typeof stateFile !== "string" || !path.isAbsolute(stateFile)) {
    throw new Error("Personal inbox bridge configuration is invalid.");
  }
  const scope = { platform, accountId };
  const state = stateStore(path.resolve(stateFile), scope);
  const bridge = transport(loopbackBase(baseUrl), tokenEnv, env, fetcher);

  async function settleEvent({ eventId, outcome }) {
    if (!identifier(eventId) || (outcome !== "accepted" && !noDispatch(outcome))) {
      throw new Error("Personal inbox bridge event settlement requires an exact outcome.");
    }
    return state.change(saved => {
      const original = saved.events.get(eventId);
      if (original?.status !== "pending") return { value: false };
      if (outcome === "accepted") original.status = "accepted";
      else saved.events.delete(eventId);
      return { value: true, save: true };
    });
  }

  async function poll({ signal, onEvent }) {
    if (typeof onEvent !== "function") throw new Error("Personal inbox bridge requires an event handler.");
    const { cursor } = await state.read();
    const response = await bridge.request("/v1/inbox", { query: { ...scope, cursor }, signal });
    if (response.status !== 200) throw new Error("Personal inbox bridge could not read the inbox.");
    const page = normalizePage(response.data, scope);
    if (page.events.length && page.nextCursor === cursor) throw new Error("Personal inbox bridge page did not advance its cursor.");
    let received = 0;
    for (const event of page.events) {
      signal?.throwIfAborted();
      if (event.isSelf) continue;
      const record = { status: "pending", conversationId: event.conversationId, digest: digest(event) };
      const admit = await state.change(saved => {
        const previous = saved.events.get(event.id);
        if (previous) {
          if (previous.digest !== record.digest) throw new Error("Personal inbox bridge reused a platform event ID.");
          return { value: previous.status };
        }
        saved.events.set(event.id, record);
        saved.conversations.set(event.conversationId, true);
        return { value: "claimed", save: true };
      });
      if (admit === "accepted") continue;
      if (admit === "pending") throw new Error("Personal inbox bridge event still needs its original settlement evidence.");
      try {
        const outcome = await onEvent(event);
        if (noDispatch(outcome?.outcome)) throw Object.assign(new Error("Event was not dispatched."), { outcome: outcome.outcome });
      } catch (error) {
        if (noDispatch(error?.outcome)) await settleEvent({ eventId: event.id, outcome: error.outcome });
        throw new Error("Personal inbox bridge could not confirm delivery of the original event.");
      }
      await settleEvent({ eventId: event.id, outcome: "accepted" });
      received++;
    }
    signal?.throwIfAborted();
    const advanced = await state.change(saved => {
      if (saved.cursor !== cursor || cursor === page.nextCursor) return { value: saved.cursor };
      saved.cursor = page.nextCursor;
      return { value: saved.cursor, save: true };
    });
    return { received, cursor: advanced };
  }

  async function storeReceipt(deliveryId, result) {
    return state.change(saved => {
      const original = saved.replies.get(deliveryId);
      if (!original) return { value: { status: "unknown", error: "Original bridge reply is unavailable." } };
      if (original.status !== "unknown") return { value: publicReceipt(original) };
      const next = { ...original, ...result, error: result.error };
      saved.replies.set(deliveryId, next);
      return { value: publicReceipt(next), save: true };
    });
  }

  async function reply({ conversationId, text, deliveryId, signal }) {
    if (!identifier(conversationId) || !identifier(deliveryId) || !messageText(text)) {
      return { status: "failed", error: "Personal inbox bridge reply parameters are invalid." };
    }
    const payload = { ...scope, conversationId, deliveryId, text };
    const hash = digest(payload);
    const admission = await state.change(saved => {
      const original = saved.replies.get(deliveryId);
      if (original) return { value: original.digest === hash
        ? { result: publicReceipt(original) }
        : { result: { status: "failed", error: "Personal inbox bridge delivery ID belongs to another request." } } };
      if (!saved.conversations.has(conversationId)) {
        return { value: { result: { status: "failed", error: "Personal inbox bridge has no matching inbox conversation." } } };
      }
      let authorization;
      try { signal?.throwIfAborted(); authorization = bridge.token(); }
      catch { return { value: { result: { status: "failed", error: "Personal inbox bridge cannot start the reply." } } }; }
      saved.replies.set(deliveryId, { conversationId, digest: hash, status: "unknown", error: "Original bridge reply outcome is unresolved." });
      return { value: { authorization }, save: true };
    });
    if (admission.result) return admission.result;
    let result;
    try {
      result = resolveReceipt(await bridge.request("/v1/reply", { body: payload, signal, authorization: admission.authorization }),
        scope, conversationId, deliveryId);
    } catch {
      return { status: "unknown", error: "Original bridge reply outcome is unresolved." };
    }
    try { return await storeReceipt(deliveryId, result); }
    catch { return { status: "unknown", error: "Bridge reply could not be recorded safely." }; }
  }

  async function readReply({ deliveryId, signal }) {
    if (!identifier(deliveryId)) return { status: "failed", error: "Personal inbox bridge delivery ID is invalid." };
    const record = (await state.read()).replies.get(deliveryId);
    if (!record) return { status: "failed", error: "Original bridge reply is unavailable." };
    if (record.status !== "unknown") return publicReceipt(record);
    const { conversationId } = record;
    try {
      const response = await bridge.request("/v1/reply", { query: { ...scope, conversationId, deliveryId }, signal });
      return await storeReceipt(deliveryId, resolveReceipt(response, scope, conversationId, deliveryId));
    } catch {
      return publicReceipt(record);
    }
  }

  return { poll, reply, readReply, settleEvent };
}
