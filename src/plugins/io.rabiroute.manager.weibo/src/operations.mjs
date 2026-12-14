import { locateWeiboCli, nativeWeiboPayload, runWeiboCli } from "./cli.mjs";

const replyHeaders = { "cache-control": "no-store" };
const empty = { type: "object", additionalProperties: false, properties: {} };
const text = { type: "string" };
const bool = { type: "boolean" };
const json = schema => ({ mediaType: "application/json", schema });
const object = (properties, required = Object.keys(properties)) =>
  ({ type: "object", properties, required, additionalProperties: false });
const errorSchema = json(object({ code: { const: -1 }, error: text }));

function definition(id, suffix, description, schema, handler, query = empty) {
  return {
    contract: {
      operationId: `manager.weibo.${id}`, aliases: [], contractVersion: "1.0.0",
      method: "GET", pathTemplate: `/api/weibo/${suffix}`, transport: "http", exposure: "public", description,
      request: { path: empty, query, headers: { type: "object" }, body: { kind: "none" } },
      responses: { 200: json(schema), 400: errorSchema, 404: errorSchema, 502: errorSchema, 503: errorSchema },
      effects: { mode: "read", description },
      recovery: { strategy: "repeatable-read", description: "Retry the read after checking the official CLI session." },
      validators: [{ id: "official-weibo-cli", description: "Only fixed official CLI reads with bounded arguments are issued." }]
    },
    handler
  };
}

const idString = (idstr, id) => typeof idstr === "string" && /^\d+$/.test(idstr) ? idstr
  : typeof id === "string" && /^\d+$/.test(id) ? id
    : Number.isSafeInteger(id) && id > 0 ? String(id) : null;
const stringOrEmpty = input => typeof input === "string" ? input : "";
const integerOrNull = input => Number.isSafeInteger(input) && input >= 0 ? input : null;
const optionalId = { type: ["string", "null"] };
const optionalCount = { type: ["integer", "null"], minimum: 0 };
const postSchema = object({
  id: optionalId, text, createdAt: text, commentCount: optionalCount,
  repostCount: optionalCount, reactionCount: optionalCount
});
const commentSchema = object({ id: optionalId, postId: optionalId, text, createdAt: text, authorName: text });
const listQuery = object({ count: { type: "integer", minimum: 1, maximum: 100 } }, []);

function post(item) {
  return { id: idString(item.idstr, item.id), text: stringOrEmpty(item.text),
    createdAt: stringOrEmpty(item.created_at), commentCount: integerOrNull(item.comments_count),
    repostCount: integerOrNull(item.reposts_count), reactionCount: integerOrNull(item.attitudes_count) };
}

function comment(item) {
  return { id: idString(item.idstr, item.id), postId: idString(item.status?.idstr, item.status?.id),
    text: stringOrEmpty(item.text), createdAt: stringOrEmpty(item.created_at), authorName: stringOrEmpty(item.user?.screen_name) };
}

const response = (status, body) => ({ status, body, headers: replyHeaders });
const failure = (status, error) => response(status, { code: -1, error });

export function createWeiboOperations({ locate = locateWeiboCli, run = runWeiboCli } = {}) {
  const readList = (command, listField, serialize) => async input => {
    const count = Number(input?.query?.count ?? 20);
    if (!Number.isInteger(count) || count < 1 || count > 100) return failure(400, "微博列表数量必须在 1 到 100 之间。");
    const launcher = locate();
    if (!launcher) return failure(503, "未找到微博官方 CLI。");
    try {
      const result = await run(launcher, [...command, "--count", String(count), "--output", "json"]);
      if (result.outcome !== "completed") return failure(502, "微博 CLI 读取失败，请核对登录状态、接口权限和网络。");
      const native = nativeWeiboPayload(result.stdout);
      const items = native[listField];
      if (!Array.isArray(items)) return failure(502, "微博 API 未返回预期的列表。");
      return response(200, { code: 0, source: "weibo-official-cli", total: integerOrNull(native.total_number),
        items: items.slice(0, count).filter(item => item && typeof item === "object" && !Array.isArray(item)).map(serialize) });
    } catch {
      return failure(502, "微博 CLI 未返回有效 JSON。");
    }
  };
  const list = item => object({
    code: { const: 0 }, source: { const: "weibo-official-cli" }, total: optionalCount, items: { type: "array", items: item }
  });
  return [
    definition("status.read", "status", "Check whether the Weibo Open Platform CLI can be located locally.",
      object({ code: { const: 0 }, installed: bool, loginVerified: { const: false }, capabilities: { type: "array", items: text } }),
      () => response(200, { code: 0, installed: Boolean(locate()), loginVerified: false,
        capabilities: ["own-posts.read", "received-public-comments.read"] })),
    definition("posts.read", "posts", "Read posts authored by the account selected in Weibo's official CLI.",
      list(postSchema), readList(["statuses", "user_timeline/biz"], "statuses", post), listQuery),
    definition("comments.read", "comments", "Read public comments received by the account selected in Weibo's official CLI.",
      list(commentSchema), readList(["comments", "to_me/biz"], "comments", comment), listQuery)
  ];
}
