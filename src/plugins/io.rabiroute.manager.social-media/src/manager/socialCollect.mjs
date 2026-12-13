/**
 * Collection talks to a self-hosted Douyin/TikTok data API the user runs on
 * their own machine. Unlike publishing it is read-only against public content,
 * but it is still not an official platform API: the upstream project reverse
 * engineers request signing, so the account and IP risk stays with whoever runs
 * it. See docs/social-media-integration-assessment.md.
 *
 * The upstream service is asynchronous: `POST /api/v1/parse` accepts one link
 * and returns 202 with a task id, and results are read back by polling.
 */
export const COLLECT_PLATFORMS = Object.freeze([
  { id: "douyin", title: "抖音", notes: "作品、作者、评论、音乐、话题、直播间、热榜、搜索" },
  { id: "tiktok", title: "TikTok", notes: "同上，海外平台" }
]);

export const COLLECT_PLATFORM_IDS = Object.freeze(COLLECT_PLATFORMS.map(item => item.id));

export function collectPlatformSummary(platform) {
  return COLLECT_PLATFORMS.find(item => item.id === platform);
}

/**
 * Base URL comes from configuration, never from the request, so a caller cannot
 * redirect the server's credentials at another host. `http://127.0.0.1:8000` is
 * the upstream default but is only a fallback when nothing is configured.
 */
export function resolveCollectBaseUrl(configured) {
  const raw = String(configured ?? "").trim();
  if (!raw) return { url: "", error: "未配置采集服务地址（DTK_BASE_URL）。" };
  let parsed;
  try { parsed = new URL(raw); } catch { return { url: "", error: "采集服务地址不是合法 URL。" }; }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { url: "", error: "采集服务地址必须是 http 或 https。" };
  }
  if (parsed.username || parsed.password) return { url: "", error: "采集服务地址不应包含凭据。" };
  return { url: parsed.origin + parsed.pathname.replace(/\/+$/, "") };
}

/** Only the two documented hosts are accepted before a task is created. */
export function collectUrlAllowed(rawUrl) {
  const text = String(rawUrl ?? "").trim();
  if (!text) return { ok: false, error: "缺少待解析链接。" };
  let parsed;
  try { parsed = new URL(text); } catch { return { ok: false, error: "链接不是合法 URL。" }; }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return { ok: false, error: "链接必须是 http 或 https。" };
  const host = parsed.hostname.toLowerCase();
  const allowed = host === "douyin.com" || host.endsWith(".douyin.com")
    || host === "iesdouyin.com" || host.endsWith(".iesdouyin.com")
    || host === "tiktok.com" || host.endsWith(".tiktok.com");
  return allowed ? { ok: true, url: text } : { ok: false, error: "只支持抖音与 TikTok 链接。" };
}

const RESPONSE_SHAPE_HINT = "采集服务返回了非预期结构，可能是版本不匹配。";

/**
 * Parse one link into a queued task. Returns the task id instead of a result:
 * the caller polls, because the upstream renderer is not synchronous.
 */
export async function submitCollectTask(fetchImpl, options) {
  const { baseUrl, apiKey, url, signal } = options;
  let response;
  try {
    response = await fetchImpl(`${baseUrl}/api/v1/parse`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(apiKey ? { "x-api-key": apiKey } : {})
      },
      body: JSON.stringify({ url }),
      signal
    });
  } catch (error) {
    return { ok: false, error: `采集服务不可达：${error instanceof Error ? error.message : String(error)}` };
  }
  let payload;
  try { payload = await response.json(); } catch { return { ok: false, error: RESPONSE_SHAPE_HINT }; }
  if (!payload || typeof payload !== "object") return { ok: false, error: RESPONSE_SHAPE_HINT };
  if (payload.success !== true) {
    const code = payload.error?.code ?? "UNKNOWN";
    const message = payload.error?.message ?? "";
    return { ok: false, error: `采集服务拒绝：${code}${message ? ` · ${message}` : ""}` };
  }
  const taskId = String(payload.data?.task_id ?? "");
  if (!taskId) return { ok: false, error: RESPONSE_SHAPE_HINT };
  return { ok: true, taskId, state: String(payload.data?.state ?? "queued"), requestId: String(payload.meta?.request_id ?? "") };
}

/** Read one task back. A finished task carries the collected payload. */
export async function readCollectTask(fetchImpl, options) {
  const { baseUrl, apiKey, taskId, signal } = options;
  let response;
  try {
    response = await fetchImpl(`${baseUrl}/api/v1/tasks/${encodeURIComponent(taskId)}`, {
      method: "GET",
      headers: { ...(apiKey ? { "x-api-key": apiKey } : {}) },
      signal
    });
  } catch (error) {
    return { ok: false, error: `采集服务不可达：${error instanceof Error ? error.message : String(error)}` };
  }
  if (response.status === 404) return { ok: false, error: "任务不存在或已过期。" };
  let payload;
  try { payload = await response.json(); } catch { return { ok: false, error: RESPONSE_SHAPE_HINT }; }
  if (!payload || typeof payload !== "object") return { ok: false, error: RESPONSE_SHAPE_HINT };
  if (payload.success === false) {
    return { ok: false, error: `采集任务失败：${payload.error?.code ?? "UNKNOWN"}` };
  }
  const state = String(payload.data?.state ?? "");
  return {
    ok: true,
    taskId,
    state,
    pending: state === "queued" || state === "running",
    data: payload.data?.result ?? payload.data ?? null
  };
}
