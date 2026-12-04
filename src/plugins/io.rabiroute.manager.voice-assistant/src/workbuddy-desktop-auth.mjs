import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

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

/** Read the locally approved DSH replay credential without copying it or changing either account. */
export function createWorkBuddyDesktopAuth({ dshHome, localAppData, programFiles }) {
  if (![dshHome, localAppData, programFiles].every(path => typeof path === 'string' && isAbsolute(path))) {
    const unavailable = async () => { throw Error('WORKBUDDY_CLI_AUTH_SOURCE_INVALID'); };
    return { resolveLauncher: unavailable, desktopAuth: unavailable, desktopCredential: unavailable };
  }
  const entry = join(programFiles, 'WorkBuddy', 'resources', 'app.asar.unpacked', 'cli', 'bin', 'codebuddy');
  const desktop = join(localAppData, 'CodeBuddyExtension', 'Data', 'Public', 'auth', 'workbuddy-desktop.info');
  const vault = join(dshHome, 'workbuddy-vault', 'cn');

  async function resolveLauncher() {
    try {
      if ((await lstat(entry)).isFile() && resolve(await realpath(entry)).toLowerCase() === resolve(entry).toLowerCase()) {
        return { executable: process.execPath, prefix: [entry], bundled: true };
      }
    } catch { /* Give every unresolved bundled install the same safe diagnostic. */ }
    throw Error('WORKBUDDY_CLI_AUTH_LAUNCHER_INVALID');
  }

  async function desktopCredential(command) {
    if (!command.bundled || command.executable !== process.execPath || command.prefix?.length !== 1 ||
      resolve(command.prefix[0]).toLowerCase() !== resolve(entry).toLowerCase()) {
      throw Error('WORKBUDDY_CLI_AUTH_LAUNCHER_INVALID');
    }
    try {
      await resolveLauncher();
      const current = await readAccountDocument(desktop);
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
          matches.push({id:uid,accessToken:token.trim(),expiresAt:normalizeTime(data.expiresAt),
            updatedAt:normalizeTime(data.lastRefreshTime),refreshExpiresAt:normalizeTime(data.refreshExpiresAt),
            ...(typeof saved.account.enterpriseId==='string'?{enterpriseId:saved.account.enterpriseId}:{}),
            ...(typeof data.refreshToken==='string'&&data.refreshToken?{refreshToken:data.refreshToken}:{})});
        }
      }
      if (matches.length === 1) return matches[0];
    } catch (error) {
      if (error.message === 'WORKBUDDY_CLI_AUTH_LAUNCHER_INVALID') throw error;
    }
  }
  return { resolveLauncher, desktopCredential, desktopAuth: async command=>(await desktopCredential(command))?.accessToken };
}
