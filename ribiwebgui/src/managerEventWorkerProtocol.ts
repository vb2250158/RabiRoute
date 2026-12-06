export type ManagerEventMessage = {
  type: string;
  state: number;
  message?: { data: string; origin: string; lastEventId: string };
};

export type ManagerEventCommand =
  | { action: "connect"; url: string; types: string[] }
  | { action: "listen"; type: string }
  | { action: "disconnect" };

export function localManagerEventUrl(value: string, origin: string): URL | undefined {
  if (typeof value !== "string") return;
  let url: URL;
  try { url = new URL(value, origin); } catch { return; }
  if (url.origin !== origin || url.username || url.password || url.hash) return;
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return;
  if (url.pathname === "/api/events" || url.pathname === "/api/rabilink/peer/events") return url;
}
