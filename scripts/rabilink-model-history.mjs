import { readFile } from "node:fs/promises";

const root = "/api/rabilink/model-history";
const assets = new Map([
  [root + "/", ["index.html", "text/html; charset=utf-8"]],
  [root + "/app.css", ["app.css", "text/css; charset=utf-8"]],
  [root + "/app.mjs", ["app.mjs", "text/javascript; charset=utf-8"]],
]);

export async function serveModelHistory(req, url, res) {
  if (req.method !== "GET" && req.method !== "HEAD") return false;
  if (url.pathname === root) {
    res.writeHead(308, { location: root + "/" }).end();
    return true;
  }
  const asset = assets.get(url.pathname);
  if (!asset) return false;
  const bytes = await readFile(new URL("model-history/" + asset[0], import.meta.url));
  res.writeHead(200, {
    "content-type": asset[1],
    "content-length": bytes.length,
    "cache-control": "no-store",
    "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self' https:; img-src blob:; media-src blob:; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
  });
  res.end(req.method === "HEAD" ? undefined : bytes);
  return true;
}

export function validModelApiQuery(pathname, query) {
  if (!query.size) return true;
  if (pathname.endsWith("/assets")) return [...query.keys()].every(key => key === "kind");
  if (!pathname.endsWith("/models") || query.get("view") !== "jobs") return false;
  const fields = new Set(["view", "status", "cursor", "limit"]);
  return [...query.keys()].every(key => fields.has(key) && query.getAll(key).length === 1) &&
    (!query.has("status") || /^(active|finished)$/.test(query.get("status"))) &&
    (!query.has("limit") || /^(?:[1-9][0-9]?|100)$/.test(query.get("limit"))) &&
    (!query.has("cursor") || /^[\w-]{1,400}$/.test(query.get("cursor")));
}

export function modelHistoryCors(req, pathname) {
  if (!req.headers.origin || !["GET", "OPTIONS"].includes(req.method) ||
      !/(?:\/models|\/(?:images|videos)\/[a-f0-9-]{36}\/content)$/.test(pathname)) return {};
  return {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET",
    "access-control-allow-headers": "authorization, range",
    "access-control-expose-headers": "content-range",
  };
}
