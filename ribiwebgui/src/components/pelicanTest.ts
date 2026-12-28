import { sha256 } from "@noble/hashes/sha256";
import type { QuotaAccount } from "./modelQuotaPresentation";

export const pelicanPrompt = "创建一个HTML，内容是SVG绘制一个鹈鹕骑自行车的 2D 动画，不要看本地任何文件";

// Resolve cached results against the current roster. Never use a service ID,
// the result's display name, or its position in the grid for desktop login.
export function pelicanLoginAccount(row: { account: string; phase: string; end?: number }, accounts: ReadonlyMap<string, QuotaAccount>) {
  if (row.end === undefined || row.phase === "stopped") return;
  return accounts.get(row.account);
}

type Service = { provider: string; model: string; id: string; callable: boolean; invocation: string };

// Keep ID checks synchronous inside IndexedDB transactions and on HTTP LAN origins.
export function pelicanServiceId(id: string, model: string) {
  const bytes = new TextEncoder().encode(id + "\0" + model);
  const digest = sha256(bytes);
  return "codex-sub-" + Array.from(digest.slice(0, 20), b => b.toString(16).padStart(2, "0")).join("");
}

// Match codex-subscription-services.mjs. Never fall back to a pool or a different login.
export async function pelicanTargets(ids: string[], services: Service[], candidates?: Map<string, Map<string,string>>) {
  const available = services.filter(s => s.provider === "codex-subscription" && s.callable && s.invocation === "generate-text");
  const known = new Set(services.map(s=>s.id));
  const catalog = new Map(available.map(s => [s.id, s.model]));
  const targets = new Map<string, Map<string, string>>();
  for (const model of new Set(available.map(s => s.model))) {
    const missing = new Map<string,string>();
    const matches = new Map<string, string>();
    await Promise.all(ids.map(async id => {
      const service = await pelicanServiceId(id, model);
      if (catalog.get(service) === model) matches.set(id, service);
      else if (!known.has(service)) missing.set(id, service);
    }));
    if (matches.size) { targets.set(model, matches); candidates?.set(model, missing); }
  }
  return targets;
}

export function previewDocument(text: string, requireClosed = false) {
  const block = /\x60{3}(?:html|svg|xml)?\s*([\s\S]*?)\x60{3}/gi;
  const code = Array.from(text.matchAll(block), m => m[1]).find(s => /<svg\b/i.test(s)) ?? text;
  const start = code.search(/<!doctype html|<html\b|<svg\b/i);
  if (start < 0 || !/<svg\b/i.test(code)) return "";
  const html = code.slice(start).replace(/<meta\b[^>]*>/gi, "");
  if (requireClosed) {
    const source = html.trimEnd().replace(/\x60{3}$/, "").trimEnd();
    if (!/<\/svg\s*>/i.test(source)) return "";
    if (/^<svg\b/i.test(source) ? !/<\/svg\s*>$/i.test(source) : !/<\/html\s*>$/i.test(source)) return "";
  }
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; object-src 'none'"><style>body{margin:0}svg{max-width:100%;max-height:100vh}</style>` + html.replace(/^<!doctype html[^>]*>/i, "");
}
