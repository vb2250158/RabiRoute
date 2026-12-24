import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export const validQqAccount = value => typeof value === 'string' && /^[1-9]\d{4,14}@qq\.com$/.test(value);

export function qqProfile(root, account) {
  if (!root || !path.isAbsolute(root) || !validQqAccount(account)) throw Error('MAIL_WEB_INVALID');
  return path.join(root, 'mail', 'qq-web', createHash('sha256').update(account).digest('hex'));
}

export function findMailBrowser(env = process.env, platform = process.platform) {
  const roots = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter(Boolean);
  const candidates = platform === 'win32' ? [
    ...roots.map(root => path.join(root, 'Google/Chrome/Application/chrome.exe')),
    ...roots.map(root => path.join(root, 'Microsoft/Edge/Application/msedge.exe'))
  ] : platform === 'darwin' ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'] : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/microsoft-edge'];
  return candidates.find(c => path.isAbsolute(c) && fs.existsSync(c));
}

// Each connection is owned by one newly launched browser. No port, external browser attachment or cookie access.
function privatePipe(child) {
  let serial = 0, pendingText = '', stopped = false;
  const pending = new Map();
  const rejectAll = () => {
    stopped = true;
    for (const op of pending.values()) op.reject(Error('MAIL_WEB_CLOSED'));
    pending.clear();
  };
  const input = child.stdio[3], output = child.stdio[4];
  child.once('error', rejectAll);
  child.once('exit', rejectAll);
  input.on('error', rejectAll);
  output.on('error', rejectAll);
  output.on('end', rejectAll);
  output.setEncoding('utf8');
  output.on('data', chunk => {
    pendingText += chunk;
    if (pendingText.length > 12 * 1024 * 1024) { rejectAll(); output.destroy(); return; }
    for (;;) {
      const end = pendingText.indexOf('\0');
      if (end < 0) return;
      const line = pendingText.slice(0, end);
      pendingText = pendingText.slice(end + 1);
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      const op = pending.get(msg.id);
      if (!op) continue;
      pending.delete(msg.id);
      if (msg.error) op.reject(Error('MAIL_WEB_COMMAND'));
      else op.resolve(msg.result);
    }
  });
  return async function send(method, params = {}, sessionId) {
    if (stopped) throw Error('MAIL_WEB_CLOSED');
    const id = ++serial;
    let timer;
    try {
      return await new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        timer = setTimeout(() => reject(Error('MAIL_WEB_TIMEOUT')), 10000);
        input.write(JSON.stringify({ id, method, params, sessionId }) + '\0');
      });
    } finally { clearTimeout(timer); pending.delete(id); }
  };
}

export async function openQqWindow(root, account, signal, executable = findMailBrowser()) {
  if (!executable) throw Error('MAIL_WEB_NO_BROWSER');
  signal.throwIfAborted();
  const profile = qqProfile(root, account);
  fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
  const child = spawn(executable, ['--user-data-dir=' + profile, '--remote-debugging-pipe',
    '--no-first-run', '--no-default-browser-check', '--disable-background-mode', '--window-size=1180,900',
    '--new-window', 'https://mail.qq.com/'], { shell: false, windowsHide: false, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const send = privatePipe(child);
  let stopped = false;
  child.once('exit', () => { stopped = true; signal.removeEventListener('abort', close); });
  async function close() {
    if (stopped) return;
    stopped = true;
    signal.removeEventListener('abort', close);
    await send('Browser.close').catch(() => {});
    if (child.exitCode === null) {
      const timer = setTimeout(() => { if (child.exitCode === null) child.kill(); }, 3500);
      child.once('exit', () => clearTimeout(timer));
      timer.unref();
    }
  }
  signal.addEventListener('abort', close, { once: true });
  let attached;
  async function page() {
    if (stopped) throw Error('MAIL_WEB_CLOSED');
    const { targetInfos } = await send('Target.getTargets');
    const pages = targetInfos.filter(t => t.type === 'page' && /^https:\/\/(?:wx\.)?mail\.qq\.com\//.test(t.url));
    const target = pages.find(t => t.url.startsWith('https://wx.mail.qq.com/home/')) ?? pages[0];
    if (!target) return;
    if (attached?.targetId === target.targetId) return attached.sessionId;
    const { sessionId } = await send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
    attached = { sessionId, targetId: target.targetId };
    return sessionId;
  }
  // Only packaged, fixed mail UI operations enter this closure. No API accepts script, URL or selector input.
  async function run(fn, args = {}) {
    const sessionId = await page();
    if (!sessionId) return { state: 'waiting' };
    const expression = '(' + fn.toString() + ')(' + JSON.stringify(account) + ',' + JSON.stringify(args) + ')';
    const result = await send('Runtime.evaluate', { expression, returnByValue: true }, sessionId);
    if (result.exceptionDetails) throw Error('MAIL_WEB_PAGE_CHANGED');
    return result.result.value;
  }
  async function probe() {
    if (stopped) return { state: 'closed' };
    return run(expected => {
      if (location.origin !== 'https://wx.mail.qq.com' || !location.pathname.startsWith('/home/')) return { state: 'waiting' };
      const address = document.querySelector('.frame-header .profile-user-info')?.innerText
        ?.match(/\b\d+@qq\.com\b/i)?.[0]?.toLowerCase();
      return { state: !address ? 'waiting' : address === expected ? 'ready' : 'other-account' };
    });
  }
  try {
    const until = Date.now() + 12000;
    while (!await page() && Date.now() < until) await delay(150, undefined, { signal });
    signal.throwIfAborted();
    return { probe, run, close, get closed() { return stopped; },
      onClosed(callback) {
        if (stopped) queueMicrotask(callback);
        else child.once('exit', callback);
      }
    };
  } catch (error) { await close(); throw error; }
}
