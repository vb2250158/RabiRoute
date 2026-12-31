import childProcess from 'node:child_process';
import os from 'node:os';
import { win32 } from 'node:path';
import { plainMailbox } from './codex-apple-login.mjs';

const unavailable = () => Error('MODEL_SERVICE_LOGIN_BROWSER_UNAVAILABLE');
const authorize = 'https://auth.openai.com/oauth/authorize?';

function officialUrl(value) {
  if (typeof value !== 'string' || value.length > 16384 || !value.startsWith(authorize) ||
      !/^[A-Za-z0-9.:/?&=_~%+,*\[\]-]+$/.test(value) || /%(?![0-9a-f]{2})/i.test(value)) return false;
  const redirects = [...new URL(value).searchParams].filter(([key]) => key.toLowerCase() === 'redirect_uri');
  if (redirects.length !== 1 || redirects[0][0] !== 'redirect_uri') return false;
  const callback = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):([1-9]\d{0,4})\/auth\/callback$/.exec(redirects[0][1]);
  return Boolean(callback && Number(callback[1]) <= 65535);
}

// Only these fixed scripts reach the command line. The authorization challenge
// and addresses travel through a private pipe and are never parsed as code.
const readInput = String.raw`
$ErrorActionPreference = 'Stop'
$value = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd()))
`;
const open = readInput + String.raw`
$start = New-Object System.Diagnostics.ProcessStartInfo
$start.UseShellExecute = $true
$start.FileName = $value
[void][System.Diagnostics.Process]::Start($start)
exit 0
`;
const confirm = readInput + String.raw`
$addresses = $value.Split([char]10)
$message = "Apple 账号" + [Environment]::NewLine + $addresses[0] + [Environment]::NewLine +
  [Environment]::NewLine + "ChatGPT 返回的 Apple 隐藏邮箱" + [Environment]::NewLine +
  $addresses[1] + [Environment]::NewLine + [Environment]::NewLine +
  "确认这两个邮箱属于同一账号，并将本次授权保存到 Rabi 吗？"
$shell = New-Object -ComObject WScript.Shell
# Yes / No / Cancel, warning, default No, foreground, topmost.
$answer = $shell.Popup($message, 120, 'Rabi · 确认 Apple 登录', 0x3 + 0x30 + 0x100 + 0x10000 + 0x40000)
if ($answer -eq 6) { exit 10 }
if ($answer -eq -1) { exit 12 }
exit 11
`;

async function run(script, input, signal) {
  if (os.platform() !== 'win32' || signal?.aborted) throw unavailable();
  const root = process.env.SystemRoot || 'C:\\Windows';
  const executable = win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];
  try {
    const child = childProcess.spawn(executable, args, {
      windowsHide: true, shell: false, stdio: ['pipe', 'ignore', 'ignore'],
    });
    let timedOut = false, failed = false;
    const stop = () => {
      if (child.exitCode === null && !child.killed && !child.signalCode) child.kill('SIGKILL');
    };
    const timer = setTimeout(() => { timedOut = true; stop(); }, script === confirm ? 125_000 : 15_000);
    try {
      const code = await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('close', resolve);
        child.stdin.once('error', () => { failed = true; stop(); });
        signal?.addEventListener('abort', stop, { once: true });
        if (signal?.aborted) stop();
        else child.stdin.end(Buffer.from(input, 'utf8').toString('base64'));
      });
      if (signal?.aborted || failed) throw unavailable();
      if (script === confirm && (timedOut || code === 12)) return 'timeout';
      if (script === confirm && code === 11) return false;
      if (timedOut || code !== (script === confirm ? 10 : 0)) throw unavailable();
      return true;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      stop();
    }
  } catch {
    throw unavailable();
  }
}

export async function openAppleLogin(verificationUrl, signal) {
  if (!officialUrl(verificationUrl)) throw unavailable();
  await run(open, verificationUrl, signal);
}

/** Only literal true approves. A timeout allows a fresh prompt for the same attempt. */
export async function confirmAppleRelay(expectedEmail, relayEmail, signal) {
  if (!plainMailbox(expectedEmail) || !plainMailbox(relayEmail)?.endsWith('@privaterelay.appleid.com')) return false;
  return run(confirm, expectedEmail + '\n' + relayEmail, signal);
}
