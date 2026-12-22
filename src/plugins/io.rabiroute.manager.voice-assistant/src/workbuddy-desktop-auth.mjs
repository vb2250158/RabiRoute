import { createHash } from 'node:crypto';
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

// Desktop metadata identifies a candidate. Only a provider grant owned by
// the model service can authorize API calls. Historical backups are ignored.
export function workBuddyAccountKey(account, region = 'cn') {
  const parts = [String(account.id), String(account.enterpriseId || '')];
  if (region !== 'cn') parts.unshift(region);
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

const liveNames = ['workbuddy-desktop.info', 'workbuddy-desktop-ai.info'];
const timeMs = value => Number.isFinite(value) && value > 0 ? (value < 1e12 ? value * 1000 : value) : 0;
const label = account => [account.displayName, account.enterpriseUserName, account.nickname]
  .find(value => typeof value === 'string' && value.trim())?.trim().slice(0, 100) || null;

export async function scanWorkBuddyProfiles(localAppData = process.env.LOCALAPPDATA, now = Date.now()) {
  if (!localAppData || !isAbsolute(localAppData)) return [];
  const directory = join(localAppData, 'CodeBuddyExtension', 'Data', 'Public', 'auth');
  const profiles = await Promise.all(liveNames.map(async file => {
    const record = await readAccountDocument(join(directory, file)).catch(() => undefined);
    const account = record?.account;
    const auth = record?.auth;
    if (!account?.uid || !(typeof account.uid === 'string' || Number.isSafeInteger(account.uid)) ||
        !auth?.accessToken || typeof auth.domain !== 'string') return;
    const region = isDomestic(auth.domain) ? 'cn' :
      /^(?:https:\/\/)?(?:www\.)?(?:workbuddy|codebuddy)\.ai\/?$/i.test(auth.domain) ? 'global' : undefined;
    if (!region) return;
    const expires = timeMs(Number(auth.expiresAt));
    return {
      id: workBuddyAccountKey({ id: account.uid, enterpriseId: account.enterpriseId }, region),
      username: label(account), region,
      state: !expires ? 'detected' : expires > now ? 'signed-in' : 'expired',
      lastSeen: timeMs(Number(account.lastLogin)) || timeMs(Number(auth.lastRefreshTime)),
    };
  }));
  const rank = { 'signed-in': 0, detected: 1, expired: 2 };
  const unique = new Map();
  for (const { lastSeen, ...profile } of profiles.filter(Boolean)
    .sort((a, b) => rank[a.state] - rank[b.state] || b.lastSeen - a.lastSeen)) {
    const earlier = unique.get(profile.id);
    if (!earlier) unique.set(profile.id, profile);
    else earlier.username ??= profile.username;
  }
  return [...unique.values()];
}

export async function scanWorkBuddyDesktop(localAppData, now) {
  const profiles = await scanWorkBuddyProfiles(localAppData, now);
  return profiles.map(({ region, state }) => ({ region, state }));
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
      const current = (await Promise.all(liveNames.map(file =>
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
