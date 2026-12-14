const API_ORIGIN = "https://open.douyin.com";
const BASE = "/api/douyin/routes/:gatewayId";
const ID_PATTERN = "^[!-~]{1,512}$";
const CURSOR_PATTERN = "^(0|[1-9][0-9]{0,18})$";
const validId = new RegExp(ID_PATTERN);
const validCursor = new RegExp(CURSOR_PATTERN);
const approvedId = { type: "string", pattern: ID_PATTERN };
const empty = { type: "object", additionalProperties: false };
const noBody = { kind: "none" };
const noCache = { "cache-control": "no-store" };

function objectSchema(properties, required = Object.keys(properties)) {
  return { type: "object", additionalProperties: false, properties, required };
}

function json(schema) {
  return { mediaType: "application/json", schema };
}

function object(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function fail(httpStatus, error, extra = {}, mutationOutcome) {
  return { status: httpStatus, headers: noCache, body: { code: -1, error, ...extra },
    ...(mutationOutcome ? { mutationOutcome } : {}) };
}

function ok(data) {
  return { status: 200, headers: noCache, body: { code: 0, ...data } };
}

const optionalRoute = { routeId: approvedId };
const errorSchema = json(objectSchema({
  code: { const: -1 }, error: { type: "string" }, uncertain: { type: "boolean" }, platformCode: { type: "string" }
}, ["code", "error"]));
const successSchema = data => json(objectSchema({ code: { const: 0 }, ...data }));
const number = { type: "integer", minimum: 0 };
const text = { type: "string" };
const metricFields = { digg_count: "likes", download_count: "downloads", play_count: "plays",
  share_count: "shares", forward_count: "forwards", comment_count: "comments" };

function validNumber(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function metricRow(row) {
  const raw = object(row.statistics);
  return {
    itemId: row.item_id,
    ...(typeof row.title === "string" ? { title: row.title } : {}),
    counts: Object.fromEntries(Object.entries(metricFields).filter(([key]) => validNumber(raw[key]))
      .map(([key, name]) => [name, raw[key]]))
  };
}

function commentRow(row) {
  return {
    commentId: row.comment_id,
    ...(typeof row.content === "string" ? { content: row.content } : {}),
    ...(typeof row.top === "boolean" ? { pinned: row.top } : {}),
    ...(validNumber(row.create_time) ? { createdAt: row.create_time } : {}),
    ...(validNumber(row.digg_count) ? { likes: row.digg_count } : {}),
    ...(validNumber(row.reply_comment_total) ? { replies: row.reply_comment_total } : {})
  };
}

export function createDouyinSocialOperations({ readAccount, request = globalThis.fetch }) {
  async function call(input, upstream, body, write = false, query = {}) {
    const { gatewayId } = input.path;
    const account = readAccount({ gatewayId, routeId: input.query.routeId ?? gatewayId });
    const notStarted = write ? "not_started" : undefined;
    if (!account) return { failure: fail(404, "The selected Douyin message endpoint is unavailable.", {}, notStarted) };
    if (!account.accessToken || !/^[A-Za-z0-9_-]{1,256}$/.test(account.openId)) {
      return { failure: fail(409, "Configure the authorized Douyin account and access token on the selected message endpoint.", {}, notStarted) };
    }
    if (input.signal?.aborted) return { failure: fail(408, "Request canceled before the Douyin call started.", {}, notStarted) };
    const url = new URL(upstream, API_ORIGIN);
    url.searchParams.set("open_id", account.openId);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
    let response;
    let data;
    const timeout = AbortSignal.timeout(10000);
    const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
    const unconfirmed = () => ({
      failure: fail(502, "Douyin did not return a confirmed result.", write ? { uncertain: true } : {}, write ? "unknown" : undefined)
    });
    try {
      response = await request(url, {
        method: body === undefined ? "GET" : "POST", redirect: "error",
        headers: { "access-token": account.accessToken, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal
      });
      data = object(object(await response.json().catch(() => null)).data);
    } catch {
      return unconfirmed();
    }
    if (response.status >= 500 || response.status === 408) {
      return unconfirmed();
    }
    const code = data.error_code;
    if (code === 0 || code === "0") {
      if (response.ok) return { data };
    } else if (/^[0-9]{1,12}$/.test(String(code))) {
      return { failure: fail(response.status === 401 || response.status === 403 ? 403 : 422,
        "Douyin rejected this account or request.", { platformCode: String(code) }, write ? "not_committed" : undefined) };
    }
    return unconfirmed();
  }

  function operation(id, method, suffix, description, { requestQuery = objectSchema(optionalRoute, []),
    requestBody = noBody, result, write = false, handler }) {
    return {
      contract: {
        operationId: "manager.douyin." + id,
        contractVersion: "1.0.0", method, pathTemplate: BASE + suffix, exposure: "public", transport: "http",
        description,
        request: { path: objectSchema({ gatewayId: approvedId }), query: requestQuery, headers: { type: "object" }, body: requestBody },
        responses: { "200": successSchema(result), "400": errorSchema, "403": errorSchema, "404": errorSchema,
          "408": errorSchema, "409": errorSchema, "422": errorSchema, "502": errorSchema },
        effects: { mode: write ? "write" : "read", description: write
          ? "Publish one reply to the exact video comment from the selected authorized enterprise account." : "Read only data visible to the selected authorized Douyin account." },
        recovery: { strategy: write ? "inspect-original-state" : "repeatable-read", description: write
          ? "Inspect the original comment thread before reissuing a reply with an uncertain result." : "Repeat the read with the same account, unique video IDs and cursor." },
        validators: [{ id: "douyin-route-account", description: "The saved Douyin message endpoint owns the account and token. The platform enforces OAuth scopes." }]
      },
      handler
    };
  }

  const pageQuery = objectSchema({ ...optionalRoute, itemId: approvedId,
    count: { type: "string", pattern: "^(?:[1-9]|[1-4][0-9]|50)$" }, cursor: { type: "string", pattern: CURSOR_PATTERN }
  }, ["itemId"]);
  const counts = Object.fromEntries(Object.values(metricFields).map(key => [key, number]));
  return [
    operation("video-metrics.read", "POST", "/video-metrics", "Fetch current public metrics for the authorized account's exact video IDs (video.data).", {
      requestBody: { kind: "json", maxBytes: 8192,
        schema: objectSchema({ itemIds: { type: "array", minItems: 1, maxItems: 10, uniqueItems: true, items: approvedId } }) },
      result: { videos: { type: "array", items: objectSchema({ itemId: approvedId, title: text, counts: objectSchema(counts, []) }, ["itemId", "counts"]) } },
      async handler(input) {
        const itemIds = input.body?.itemIds;
        if (!Array.isArray(itemIds) || itemIds.length < 1 || itemIds.length > 10 ||
            new Set(itemIds).size !== itemIds.length || itemIds.some(id => typeof id !== "string" || !validId.test(id))) {
          return fail(400, "Supply one to ten unique Douyin video IDs.");
        }
        const result = await call(input, "/video/data/", { item_ids: itemIds });
        if (result.failure) return result.failure;
        if (!Array.isArray(result.data.list)) return fail(502, "Douyin did not return a video metrics list.");
        const allowed = new Set(itemIds);
        return ok({ videos: result.data.list.map(object).filter(row => allowed.has(row.item_id)).map(metricRow) });
      }
    }),
    operation("video-comments.list", "GET", "/video-comments", "Read a page of comments on an authorized enterprise account's video (video.comment).", {
      requestQuery: pageQuery,
      result: { itemId: approvedId, hasMore: { type: "boolean" }, nextCursor: { type: ["string", "null"] },
        comments: { type: "array", items: objectSchema({ commentId: approvedId, content: text, pinned: { type: "boolean" },
          createdAt: number, likes: number, replies: number }, ["commentId"]) } },
      async handler(input) {
        const { itemId, cursor = "0", count = "20" } = input.query;
        if (typeof itemId !== "string" || !validId.test(itemId) || typeof cursor !== "string" || !validCursor.test(cursor) ||
            typeof count !== "string" || !/^(?:[1-9]|[1-4][0-9]|50)$/.test(count)) return fail(400, "Invalid video ID or comment pagination.");
        const result = await call(input, "/video/comment/list/", undefined, false, { item_id: itemId, cursor, count });
        if (result.failure) return result.failure;
        const { list, has_more: hasMore, cursor: nativeCursor } = result.data;
        const nextCursor = validNumber(nativeCursor) || (typeof nativeCursor === "string" && validCursor.test(nativeCursor)) ? String(nativeCursor) : null;
        if (!Array.isArray(list) || typeof hasMore !== "boolean" || (hasMore && (!nextCursor || nextCursor === cursor))) {
          return fail(502, "Douyin returned an invalid comments page.");
        }
        const comments = list.map(object).filter(row => typeof row.comment_id === "string" && validId.test(row.comment_id)).map(commentRow);
        return ok({ itemId, hasMore, nextCursor: hasMore ? nextCursor : null, comments });
      }
    }),
    operation("video-comments.reply", "POST", "/video-comments/reply", "Reply to one exact video comment using the authorized enterprise account (video.comment).", {
      write: true, requestBody: { kind: "json", maxBytes: 8192,
        schema: objectSchema({ itemId: approvedId, commentId: approvedId, text: { type: "string", minLength: 1, maxLength: 1000 } }) },
      result: { replyCommentId: approvedId },
      async handler(input) {
        const { itemId, commentId, text: replyText } = object(input.body);
        if (typeof itemId !== "string" || !validId.test(itemId) || typeof commentId !== "string" || !validId.test(commentId) ||
            typeof replyText !== "string" || !replyText.trim() || replyText.length > 1000) {
          return fail(400, "Supply the exact video ID, comment ID and reply text.", {}, "not_started");
        }
        const result = await call(input, "/video/comment/reply/", { item_id: itemId, comment_id: commentId, content: replyText }, true);
        if (result.failure) return result.failure;
        const replyCommentId = result.data.comment_id;
        if (typeof replyCommentId !== "string" || !validId.test(replyCommentId)) {
          return fail(502, "Douyin accepted the request without confirming a reply ID. Inspect the original thread.", { uncertain: true }, "unknown");
        }
        return ok({ replyCommentId });
      }
    })
  ];
}
