const resources = Object.freeze({
  video: {
    collection: "videos",
    idPattern: /^[A-Za-z0-9_-]{11}$/,
    parts: "snippet,contentDetails,statistics"
  },
  channel: {
    collection: "channels",
    idPattern: /^UC[A-Za-z0-9_-]{22}$/,
    parts: "snippet,contentDetails,statistics"
  },
  comments: {
    collection: "commentThreads",
    idPattern: /^[A-Za-z0-9_-]{11}$/,
    parts: "snippet,replies"
  }
});

export async function readYoutubePublicData({ resource, id, pageToken, apiKey, fetch, signal }) {
  const definition = resources[resource];
  if (!definition?.idPattern.test(id)) return { code: -1, error: "YouTube 资源 ID 格式无效。" };
  if (!apiKey) return { code: -1, error: "本机尚未配置 YouTube Data API 密钥。" };

  const url = new URL(`https://youtube.googleapis.com/youtube/v3/${definition.collection}`);
  if (resource === "comments") {
    url.search = new URLSearchParams({ videoId: id, part: definition.parts, textFormat: "plainText", moderationStatus: "published" });
    if (pageToken) url.searchParams.set("pageToken", pageToken);
  } else {
    url.search = new URLSearchParams({ id, part: definition.parts });
  }
  const deadline = AbortSignal.timeout(10_000);
  try {
    const response = await fetch(url, {
      headers: { "x-goog-api-key": apiKey },
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline
    });
    if (!response.ok) {
      await response.body?.cancel();
      return { code: -1, error: `YouTube Data API 返回 HTTP ${response.status}。` };
    }
    const result = await response.json();
    if (!Array.isArray(result?.items)) return { code: -1, error: "YouTube Data API 返回了无法识别的资源列表。" };
    if (resource === "comments") {
      return { code: 0, videoId: id, threads: result.items, nextPageToken: typeof result.nextPageToken === "string" ? result.nextPageToken : null };
    }
    const item = result.items.find(candidate => candidate?.id === id);
    if (!item) return { code: -1, error: "该 YouTube 资源不可公开读取。" };
    return { code: 0, resource, id, item };
  } catch {
    return { code: -1, error: "未能读取 YouTube Data API。" };
  }
}
