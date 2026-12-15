export const BRIDGE = "http://127.0.0.1:43283";
export const MENU_TITLE = "将选中的私信交给 Rabi";
export const SOURCE_PATTERNS = [
  "https://www.douyin.com/*", "https://douyin.com/*",
  "https://www.xiaohongshu.com/*", "https://xiaohongshu.com/*"
];

const trustedHosts = new Map([
  ["www.douyin.com", "douyin-personal"], ["douyin.com", "douyin-personal"],
  ["www.xiaohongshu.com", "xiaohongshu-personal"], ["xiaohongshu.com", "xiaohongshu-personal"]
]);

function platformAt(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.port || url.username || url.password) return undefined;
    const platform = trustedHosts.get(url.hostname);
    if (platform) return { platform, hostname: url.hostname };
  } catch { /* not a supported official web URL */ }
  return undefined;
}

export function readSelection(info, id, time) {
  const page = platformAt(info.pageUrl);
  const source = info.frameUrl ? platformAt(info.frameUrl) : page;
  const text = info.selectionText;
  if (!page || !source || source.platform !== page.platform || typeof text !== "string" ||
      !text.trim() || text.length > 8000) return;
  return { ...source, id, time, text };
}

export function validHandoff(senderUrl) {
  try {
    const url = new URL(senderUrl);
    return url.origin === BRIDGE && url.pathname === "/";
  } catch { return false; }
}
