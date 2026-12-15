import { execFile } from 'node:child_process';
import { request } from 'node:http';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { Socket } from 'node:net';

let system: { until: number; settings: Promise<{ ProxyEnable?: number; ProxyServer?: string; ProxyOverride?: string }> } | undefined;
async function localSettings() {
  if (process.platform !== 'win32' || !process.env.SystemRoot) return {};
  if (!system || system.until < Date.now()) {
    const shell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const settings = promisify(execFile)(shell, ['-NoProfile', '-NonInteractive', '-Command',
      "Get-ItemProperty -LiteralPath 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings' -ErrorAction Stop | Select-Object ProxyEnable, ProxyServer, ProxyOverride | ConvertTo-Json -Compress"
    ], { windowsHide: true, timeout: 3500 }).then(result => JSON.parse(result.stdout)).catch(() => ({}));
    system = { until: Date.now() + 60000, settings };
  }
  return system.settings;
}

export async function gmailProxy(host: string) {
  if (!['imap.gmail.com', 'smtp.gmail.com', 'oauth2.googleapis.com'].includes(host)) return;
  const env = process.env;
  let address = env.HTTPS_PROXY || env.https_proxy;
  let bypass = env.NO_PROXY || env.no_proxy || '';
  if (!address) {
    const settings = await localSettings();
    if (!settings.ProxyEnable || !settings.ProxyServer) return;
    const server = settings.ProxyServer;
    address = server.includes('=') ? server.split(';').find(row => /^https=/i.test(row))?.slice(6) : server;
    bypass += ';' + (settings.ProxyOverride || '');
  }
  if (!address || bypass.toLowerCase().split(/[;, ]+/).some(entry => {
    const suffix = entry.replace(/^\*?\./, '');
    return entry === '*' || host === suffix || host.endsWith('.' + suffix);
  })) return;
  try {
    const url = new URL(address.includes('://') ? address : 'http://' + address);
    if (url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname) && !url.username && !url.password) return url;
  } catch { /* Ignore invalid optional proxy settings. */ }
}

export function openTunnel(proxy: URL, host: string, port: number, signal: AbortSignal) {
  return new Promise<Socket>((resolve, reject) => {
    const target = host + ':' + port;
    const req = request({ host: proxy.hostname, port: Number(proxy.port || 80), method: 'CONNECT',
      path: target, headers: { Host: target }, signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]), agent: false });
    req.on('error', reject);
    req.on('connect', (response, socket, head) => {
      if (response.statusCode !== 200 || head.length || signal.aborted) {
        socket.destroy();
        reject(new Error('本机代理无法连接邮件服务器。'));
      } else resolve(socket);
    });
    req.end();
  });
}
