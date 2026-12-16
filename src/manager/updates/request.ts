import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import type { EnvHttpProxyAgent } from "undici";

type Settings = { ProxyEnable?: number; ProxyServer?: string; ProxyOverride?: string };

export function proxySettings(env: NodeJS.ProcessEnv, settings: Settings) {
  const explicit = env.https_proxy || env.HTTPS_PROXY || env.http_proxy || env.HTTP_PROXY;
  const windows = settings.ProxyEnable === 1 && !explicit ? settings.ProxyServer?.trim() : undefined;
  const address = explicit || (windows?.includes("=") ? windows.split(";").map(v => v.trim())
    .find(v => /^https=/i.test(v))?.slice(6) : windows);
  if (!address) return;
  let parsed: URL;
  try {
    parsed = new URL(address.includes("://") ? address : "http://" + address);
    if (!["http:", "https:"].includes(parsed.protocol) || parsed.search || parsed.hash ||
        parsed.pathname !== "/") throw new Error();
  } catch { throw new Error("请检查网络代理设置后重试"); }
  const bypass = windows ? (settings.ProxyOverride || "").split(";").map(s => s.trim()).filter(s => s && s !== "<local>") : [];
  return { httpsProxy: parsed.href, noProxy: [env.no_proxy || env.NO_PROXY, ...bypass].filter(Boolean).join(",") };
}

async function windowsSettings(): Promise<Settings> {
  const env = process.env;
  if (process.platform !== "win32" || !env.SystemRoot || env.HTTPS_PROXY || env.HTTP_PROXY) return {};
  const shell = join(env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const script = "Get-ItemProperty -LiteralPath 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings' -ErrorAction Stop | Select-Object ProxyEnable, ProxyServer, ProxyOverride | ConvertTo-Json -Compress";
  try {
    const { stdout } = await promisify(execFile)(shell, ["-NoProfile", "-NonInteractive", "-Command", script],
      { windowsHide: true, timeout: 4000 });
    return JSON.parse(stdout);
  } catch { return {}; }
}

let active: { until: number; agent: Promise<EnvHttpProxyAgent | undefined> } | undefined;
async function createAgent() {
  const options = proxySettings(process.env, await windowsSettings());
  if (options) {
    const { EnvHttpProxyAgent } = await import("undici");
    return new EnvHttpProxyAgent(options);
  }
}

/** Use the user's proxy only for public GitHub assets. Keep TLS verification,
 * local Manager probes and all other traffic independent. */
export const updateRequest: typeof fetch = async (url, init) => {
  if (!active || active.until <= Date.now()) {
    void active?.agent.then(agent => agent?.close()).catch(() => undefined);
    active = { until: Date.now() + 60000, agent: createAgent() };
  }
  const dispatcher = await active.agent;
  const options = dispatcher ? { ...init, dispatcher } : init;
  return fetch(url, options);
};
