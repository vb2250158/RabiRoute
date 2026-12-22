import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { resolveWorkBuddyDesktopEntry } from '../../../../packages/desktop-voice-service/src/workbuddy-desktop-launcher.mjs';

const domesticDomains = new Set([
  'copilot.tencent.com', 'codebuddy.cn', 'www.codebuddy.cn', 'workbuddy.cn', 'www.workbuddy.cn',
]);
const maxDocumentBytes = 256 * 1024;

export function createWorkBuddyDesktopAuthDiscovery({ dshHome, homeDir = homedir(), env = process.env,
  platform = process.platform } = {}) {
  if (platform !== 'win32') return async () => undefined;
  const auth = createWorkBuddyDesktopAuth({
    dshHome: dshHome || env.DSH_HOME?.trim() || join(homeDir, '.dsh'),
    localAppData: env.LOCALAPPDATA,
    programFiles: env.ProgramFiles,
  });
  if (dshHome) return async () => auth;
  return async () => {
    try {
      if (await auth.desktopAuth(await auth.resolveLauncher())) return auth;
    } catch { /* The native CLI remains available when desktop authorization cannot be discovered. */ }
  };
}

async function readAccountDocument(file) {
  if (!(await lstat(file)).isFile()) return;
  const handle = await open(file, 'r');
  try {
    const buffer = Buffer.alloc(maxDocumentBytes + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length);
    if (bytesRead > maxDocumentBytes) return;
    return JSON.parse(buffer.subarray(0, bytesRead).toString('utf8'));
  } finally {
    await handle.close();
  }
}

function isDomestic(domain) {
  if (typeof domain !== 'string') return false;
  try {
    const url = new URL(domain.includes('://') ? domain : `https://${domain}`);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port && domesticDomains.has(url.hostname);
  } catch {
    return false;
  }
}

// Only the live profiles represent a desktop sign-in. Historical backups may
// belong to a signed-out user. Never expose desktop tokens, UIDs or file paths.
export async function scanWorkBuddyDesktop(localAppData = process.env.LOCALAPPDATA, now = Date.now()) {
  if (!localAppData || !isAbsolute(localAppData)) return [];
  const directory = join(localAppData, 'CodeBuddyExtension', 'Data', 'Public', 'auth');
  const profiles = await Promise.all(['workbuddy-desktop.info', 'workbuddy-desktop-ai.info'].map(async file => {
    const record = await readAccountDocument(join(directory, file)).catch(() => undefined);
    const auth = record?.auth;
    if (!record?.account?.uid || !auth?.accessToken || typeof auth.domain !== 'string') return;
    const region = isDomestic(auth.domain) ? 'cn' :
      /^(?:https:\/\/)?(?:www\.)?(?:workbuddy|codebuddy)\.ai\/?$/i.test(auth.domain) ? 'global' : undefined;
    if (!region) return;
    const expiry = Number(auth.expiresAt);
    const expiresAt = expiry < 1e12 ? expiry * 1000 : expiry;
    return { region, state: !Number.isFinite(expiresAt) || expiresAt <= 0 ? 'detected' :
      (expiresAt > now ? 'signed-in' : 'expired') };
  }));
  return profiles.filter(Boolean);
}

/** Resolve an optional, already authorized compatibility import for the active account. */
export function createWorkBuddyDesktopAuth({ dshHome, localAppData, programFiles }) {
  if (![dshHome, localAppData, programFiles].every(path => typeof path === 'string' && isAbsolute(path))) {
    const unavailable = async () => { throw Error('WORKBUDDY_CLI_AUTH_SOURCE_INVALID'); };
    return { resolveLauncher: unavailable, desktopAuth: unavailable, desktopCredential: unavailable };
  }
  const directory = join(localAppData, 'CodeBuddyExtension', 'Data', 'Public', 'auth');
  const vault = join(dshHome, 'workbuddy-vault', 'cn');

  async function resolveLauncher() {
    const entry = await resolveWorkBuddyDesktopEntry(programFiles);
    if (entry) return { executable: process.execPath, prefix: [entry], bundled: true };
    throw Error('WORKBUDDY_CLI_AUTH_LAUNCHER_INVALID');
  }

  async function desktopCredential(command) {
    const [entry] = (await resolveLauncher()).prefix;
    if (!command.bundled || command.executable !== process.execPath || command.prefix?.length !== 1 ||
      resolve(command.prefix[0]).toLowerCase() !== resolve(entry).toLowerCase()) {
      throw Error('WORKBUDDY_CLI_AUTH_LAUNCHER_INVALID');
    }
    try {
      const current = (await Promise.all(['workbuddy-desktop.info', 'workbuddy-desktop-ai.info'].map(file =>
        readAccountDocument(join(directory, file)).catch(() => undefined)))).find(doc => doc?.account?.uid && isDomestic(doc.auth?.domain));
      const uid = current?.account?.uid;
      if (typeof uid !== 'string' || !uid || !isDomestic(current.auth?.domain)) return;
      if (resolve(await realpath(vault)).toLowerCase() !== resolve(vault).toLowerCase()) return;
      const files = await readdir(vault, { withFileTypes: true });
      const matches = [];
      for (const file of files) {
        if (!file.isFile() || !file.name.endsWith('.json')) continue;
        const saved = await readAccountDocument(join(vault, file.name)).catch(() => undefined);
        const token = saved?.auth?.accessToken;
        if (saved?.account?.uid === uid && isDomestic(saved.auth?.domain) &&
          typeof token === 'string' && token.trim() && token.length <= 16384 && !/[\r\n\0]/.test(token)) {
          const data=saved.auth;
          const normalizeTime=value=>Number.isFinite(value)&&value>0?(value<1e12?value*1000:value):0;
          const domain = new URL(data.domain.includes('://') ? data.domain : 'https://' + data.domain).hostname;
          matches.push({id:uid,accessToken:token.trim(),domain,expiresAt:normalizeTime(data.expiresAt),
            updatedAt:normalizeTime(data.lastRefreshTime),refreshExpiresAt:normalizeTime(data.refreshExpiresAt),
            ...(typeof saved.account.enterpriseId==='string'?{enterpriseId:saved.account.enterpriseId}:{}),
            ...(typeof data.refreshToken==='string'&&data.refreshToken?{refreshToken:data.refreshToken}:{})});
        }
      }
      if (matches.length === 1) return matches[0];
    } catch { /* Native login remains available if the local account records are unreadable. */ }
  }
  return { resolveLauncher, desktopCredential, desktopAuth: async command=>(await desktopCredential(command))?.accessToken };
}
