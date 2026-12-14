import { createHash, createHmac, randomUUID } from "node:crypto";
import { createBilibiliVideoOperations } from "./video.mjs";

const ORIGIN = "https://member.bilibili.com";
const UPLOAD_ORIGIN = "https://openupos.bilivideo.com";
const ACCOUNT_REF_PATTERN = "^[A-Z][A-Z0-9_]{0,47}$";
const accountRefPattern = new RegExp(ACCOUNT_REF_PATTERN);
const safeRequestId = /^[A-Za-z0-9._:-]{1,128}$/;
const noCache = { "cache-control": "no-store" };

function trimmed(value) {
  return typeof value === "string" ? value.trim() : "";
}

function readCredential(env, accountRef) {
  if (typeof accountRef !== "string" || !accountRefPattern.test(accountRef)) return undefined;
  const prefix = "RABIROUTE_BILIBILI_" + accountRef;
  const clientId = trimmed(env[prefix + "_CLIENT_ID"]);
  const appSecret = trimmed(env[prefix + "_APP_SECRET"]);
  const accessToken = trimmed(env[prefix + "_ACCESS_TOKEN"]);
  return clientId && appSecret && accessToken ? { clientId, appSecret, accessToken } : undefined;
}

export function signBilibiliV2(credential, { signedBody = "", nonce = randomUUID(), now = Date.now() } = {}) {
  const fields = {
    "x-bili-accesskeyid": credential.clientId,
    "x-bili-content-md5": createHash("md5").update(signedBody, "utf8").digest("hex"),
    "x-bili-signature-method": "HMAC-SHA256",
    "x-bili-signature-nonce": nonce,
    "x-bili-signature-version": "2.0",
    "x-bili-timestamp": String(Math.floor(now / 1000))
  };
  const canonical = Object.keys(fields).sort().map(key => key + ":" + fields[key]).join("\n");
  return {
    ...fields, accept: "application/json", "access-token": credential.accessToken,
    authorization: createHmac("sha256", credential.appSecret).update(canonical, "utf8").digest("hex")
  };
}

function object(properties, required = Object.keys(properties)) {
  return { type: "object", additionalProperties: false, properties, required };
}

function json(schema) {
  return { mediaType: "application/json", schema };
}

const textType = { type: "string" };
const error = json(object({
  code: { const: -1 }, error: textType, requestId: textType, platformCode: textType, uncertain: { type: "boolean" }
}, ["code", "error"]));
const empty = object({});
const accountRefField = { type: "string", pattern: ACCOUNT_REF_PATTERN };

function fail(status, errorMessage, metadata = {}, mutationOutcome) {
  return { status, headers: noCache, body: { code: -1, error: errorMessage, ...metadata },
    ...(mutationOutcome ? { mutationOutcome } : {}) };
}

function ok(data) {
  return { status: 200, headers: noCache, body: { code: 0, ...data } };
}

function platformObject(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function safeTextHtml(text) {
  const escapeText = value => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return text.split(/\r?\n/).map(line => "<p>" + escapeText(line) + "</p>").join("");
}

export function createBilibiliOperations({ env = process.env, request = globalThis.fetch, now, nonce } = {}) {
  async function call(input, endpoint, form, options = {}) {
    const { method = form === undefined ? "GET" : "POST", query = {}, upload = false, timeoutMs = 10000 } = options;
    const write = method === "POST";
    const credential = options.credential ?? readCredential(env, input.path.accountRef);
    if (!credential) return { failure: fail(409, "Configure the selected Bilibili Open Platform account on this host.", {}, write ? "not_started" : undefined) };
    if (input.signal?.aborted) return { failure: fail(408, "Request canceled before the platform call.", {}, write ? "not_started" : undefined) };
    const timeout = AbortSignal.timeout(timeoutMs);
    // The official article example signs an empty MD5 for multipart /article/add.
    // Fetch sets the boundary-bearing Content-Type for the exact form below.
    const signedBody = typeof form === "string" ? form : "";
    const headers = upload ? { accept: "application/json", "content-type": "application/octet-stream",
      "content-length": String(options.contentLength) } : signBilibiliV2(credential, { signedBody, now: now?.(), nonce: nonce?.() });
    if (!upload && !(form instanceof FormData)) headers["content-type"] = "application/json";
    const unconfirmed = metadata => ({
      failure: fail(502, "Bilibili did not return a confirmed result.",
        { ...metadata, ...(write ? { uncertain: true } : {}) }, write ? "unknown" : undefined)
    });
    let response;
    let body;
    try {
      const url = new URL(endpoint, upload ? UPLOAD_ORIGIN : ORIGIN);
      for (const [key, value] of Object.entries(query)) url.searchParams.set(key, String(value));
      response = await request(url, { method, headers, redirect: "error", ...(form === undefined ? {} : { body: form }),
        ...(upload ? { duplex: "half" } : {}), signal: input.signal ? AbortSignal.any([input.signal, timeout]) : timeout });
      body = platformObject(await response.json().catch(() => null));
    } catch { return unconfirmed({}); }
    const requestId = safeRequestId.test(trimmed(body.request_id)) ? { requestId: body.request_id } : {};
    if (response.status >= 500 || response.status === 408) return unconfirmed(requestId);
    if (response.ok && (body.code === 0 || body.code === "0")) {
      return { data: options.arrayData && Array.isArray(body.data) ? body.data : platformObject(body.data), requestId };
    }
    if (/^-?[0-9]{1,12}$/.test(String(body.code))) {
      return { failure: fail(response.status === 401 || response.status === 403 ? 403 : 422,
        "Bilibili rejected this account or request.", { platformCode: String(body.code), ...requestId },
        write ? "not_committed" : undefined) };
    }
    return unconfirmed(requestId);
  }

  function operation(id, method, suffix, description, result, handler, requestBody = { kind: "none" }, options = {}) {
    const write = requestBody.kind === "json" && !options.readOnly;
    return {
      contract: {
        operationId: "manager.bilibili." + id, contractVersion: "1.0.0", exposure: "public", transport: "http",
        method, pathTemplate: "/api/bilibili/accounts/:accountRef" + suffix, description,
        request: { path: object({ accountRef: accountRefField, ...options.path }), query: options.query ?? empty,
          headers: { type: "object" }, body: requestBody, ...(options.deadlineMs ? { deadlineMs: options.deadlineMs } : {}) },
        responses: { "200": json(object({ code: { const: 0 }, ...result.properties }, ["code", ...result.required])),
          "400": error, "403": error, "408": error, "409": error, "422": error, "502": error },
        effects: { mode: write ? "write" : "read", description: options.effect ?? (write
          ? "Submit one actual article for Bilibili review using the selected Open Platform account."
          : "Read configuration or the selected account's authorized public information.") },
        recovery: { strategy: write ? "inspect-original-state" : "repeatable-read", description: options.recovery ?? (write
          ? "Check the original request ID and the account's article submissions before repeating an uncertain request."
          : "Repeat the read for the original account reference.") },
        validators: [{ id: "local-oauth-account", description: "All credentials are read from the selected host-local account reference. No secrets are accepted in the API body." }]
      }, handler
    };
  }

  return [
    operation("account.status.read", "GET", "/status", "Check whether the selected Bilibili account has local Open Platform credentials.",
      object({ configured: { type: "boolean" } }), async input => ok({ configured: Boolean(readCredential(env, input.path.accountRef)) })),
    operation("account.read", "GET", "/profile", "Read the app-scoped authorized Bilibili account name and Open ID (USER_INFO).",
      object({ openId: textType, name: textType, requestId: textType }, ["openId", "name"]), async input => {
        const result = await call(input, "/arcopen/fn/user/account/info");
        if (result.failure) return result.failure;
        const openId = trimmed(result.data.openid);
        const name = trimmed(result.data.name);
        if (!openId || !name) return fail(502, "Bilibili did not supply the authorized account identity.", result.requestId);
        return ok({ openId, name, ...result.requestId });
      }),
    operation("article.submit", "POST", "/articles", "Submit a text article for Bilibili review under the selected account (ATC_BASE).",
      object({ articleId: textType, requestId: textType }, ["articleId"]), async input => {
        const title = trimmed(input.body?.title);
        const summary = trimmed(input.body?.summary);
        const content = trimmed(input.body?.content);
        const category = input.body?.category;
        if (!title || [...title].length > 40 || [...summary].length < 200 || [...content].length < 200 ||
            [...content].length > 40000 || !Number.isSafeInteger(category) || category < 1) {
          return fail(400, "Provide a title, category, summary and text article that fit the Bilibili article requirements.", {}, "not_started");
        }
        const form = new FormData();
        form.set("title", title);
        form.set("category", String(category));
        form.set("template_id", "5");
        form.set("summary", summary);
        form.set("content", safeTextHtml(content));
        if (input.body?.original === true) form.set("original", "1");
        const result = await call(input, "/arcopen/fn/article/add", form);
        if (result.failure) return result.failure;
        const id = result.data.id;
        const articleId = typeof id === "string" || Number.isSafeInteger(id) ? String(id) : "";
        if (!/^[1-9][0-9]{0,24}$/.test(articleId)) {
          return fail(502, "Bilibili acknowledged a submission without a usable article ID.", { ...result.requestId, uncertain: true }, "unknown");
        }
        return ok({ articleId, ...result.requestId });
      }, { kind: "json", maxBytes: 1024 * 1024, schema: object({
        title: { type: "string", minLength: 1, maxLength: 40 }, category: { type: "integer", minimum: 1 },
        summary: { type: "string", minLength: 200 }, content: { type: "string", minLength: 200, maxLength: 40000 },
        original: { type: "boolean" }
      }, ["title", "category", "summary", "content"]) }),
    ...createBilibiliVideoOperations({ env, now, call, operation, object, fail, ok,
      credentialFor: accountRef => readCredential(env, accountRef) })
  ];
}
