const profileFields = "open_id,display_name,avatar_url";
const videoFields = "id,title,create_time,share_url,duration,view_count,like_count,comment_count,share_count";

export async function readTiktokDisplayData({ resource, cursor, id, accessToken, fetch, signal }) {
  if (!accessToken) return { code: -1, error: "本机尚未配置 TikTok Display API 用户授权。" };
  const headers = { authorization: `Bearer ${accessToken}` };
  const endpoint = resource === "profile" ? "user/info/" : resource === "video" ? "video/query/" : "video/list/";
  const url = new URL(endpoint, "https://open.tiktokapis.com/v2/");
  url.searchParams.set("fields", resource === "profile" ? profileFields : videoFields);
  const deadline = AbortSignal.timeout(10_000);
  const request = { headers, redirect: "error", signal: signal ? AbortSignal.any([signal, deadline]) : deadline };
  if (resource !== "profile") {
    const options = { max_count: 20 };
    if (cursor !== undefined) {
      if (!/^\d{1,15}$/.test(cursor)) return { code: -1, error: "TikTok 分页游标无效。" };
      options.cursor = Number(cursor);
    }
    if (resource === "video" && !/^\d{1,24}$/.test(id)) return { code: -1, error: "TikTok 视频 ID 格式无效。" };
    headers["content-type"] = "application/json";
    request.method = "POST";
    request.body = JSON.stringify(resource === "video" ? { filters: { video_ids: [id] } } : options);
  }
  try {
    const response = await fetch(url, request);
    if (!response.ok) {
      await response.body?.cancel();
      return { code: -1, error: `TikTok Display API 返回 HTTP ${response.status}。` };
    }
    const result = await response.json();
    if (result?.error?.code !== "ok") {
      const errorCode = result?.error?.code;
      const diagnosticCode = typeof errorCode === "string" && /^[a-z][a-z._]{0,79}$/.test(errorCode) ? `（${errorCode}）` : "";
      return { code: -1, error: `TikTok Display API 拒绝请求${diagnosticCode}。` };
    }
    if (resource === "profile" && result.data?.user?.open_id) return { code: 0, profile: result.data.user };
    if (resource === "list" && Array.isArray(result.data?.videos)) {
      const next = result.data.cursor;
      if (result.data.has_more === true && (!Number.isSafeInteger(next) || next < 0)) {
        return { code: -1, error: "TikTok Display API 返回了无效分页游标。" };
      }
      return { code: 0, videos: result.data.videos, nextCursor: result.data.has_more === true ? String(next) : null };
    }
    if (resource === "video" && Array.isArray(result.data?.videos)) {
      const video = result.data.videos.find(item => item?.id === id);
      return video ? { code: 0, video } : { code: -1, error: "该 TikTok 视频不在已授权账号的公开作品中。" };
    }
    return { code: -1, error: "TikTok Display API 返回了无法识别的数据。" };
  } catch {
    return { code: -1, error: "未能读取 TikTok Display API。" };
  }
}
