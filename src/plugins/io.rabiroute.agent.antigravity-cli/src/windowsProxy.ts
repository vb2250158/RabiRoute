import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

type InternetSettings = { ProxyEnable?: number; ProxyServer?: string; ProxyOverride?: string };
const run = promisify(execFile);

function serverUrl(server: string | undefined): string | undefined {
  if (!server) return undefined;
  try {
    const url = new URL(server.includes("://") ? server : `http://${server}`);
    if (["http:", "https:"].includes(url.protocol) && url.hostname) return url.href;
  } catch { /* Preserve the existing environment if Windows has an invalid proxy value. */ }
  return undefined;
}

export function applyWindowsProxy(env: NodeJS.ProcessEnv, settings: InternetSettings): NodeJS.ProcessEnv {
  const server = settings.ProxyServer?.trim();
  if (settings.ProxyEnable !== 1 || !server) return env;
  const entries = server.split(";").map(item => item.trim());
  const proxyFor = (scheme: string) => serverUrl(server.includes("=")
    ? entries.find(item => item.toLowerCase().startsWith(`${scheme}=`))?.slice(scheme.length + 1)
    : server);
  const httpProxy = env.HTTP_PROXY || env.http_proxy || proxyFor("http");
  const httpsProxy = env.HTTPS_PROXY || env.https_proxy || proxyFor("https");
  const bypass = (settings.ProxyOverride || "").split(";").map(item => item.trim().replace(/^\*\./, "."))
    .filter(item => item && item !== "<local>" && (!item.includes("*") || item === "*"));
  return { ...env, ...(httpProxy ? { HTTP_PROXY: httpProxy } : {}), ...(httpsProxy ? { HTTPS_PROXY: httpsProxy } : {}),
    ...(bypass.length ? { NO_PROXY: [env.NO_PROXY || env.no_proxy, ...bypass].filter(Boolean).join(",") } : {}) };
}

export async function acpProcessEnvironment(env: NodeJS.ProcessEnv, signal: AbortSignal): Promise<NodeJS.ProcessEnv> {
  if (process.platform !== "win32" || env.HTTPS_PROXY || env.https_proxy || !env.SystemRoot) return env;
  const powershell = path.join(env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  try {
    const { stdout } = await run(powershell, ["-NoProfile", "-NonInteractive", "-Command",
      "Get-ItemProperty -LiteralPath 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings' -ErrorAction Stop | Select-Object ProxyEnable, ProxyServer, ProxyOverride | ConvertTo-Json -Compress"
    ], { windowsHide: true, timeout: 3500, signal });
    return applyWindowsProxy(env, JSON.parse(stdout) as InternetSettings);
  } catch {
    signal.throwIfAborted();
    return env;
  }
}
