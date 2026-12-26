import { spawn } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, toNamespacedPath } from 'node:path';
import { createInterface } from 'node:readline';
import { discoverLocalCli } from '../../io.rabiroute.manager.video/workbenchCli.mjs';
import { subscriptionTokenUsername } from './subscription-oauth.mjs';
import { createMachineQuotaProxy } from './subscription-responses-http.mjs';

const machineProxy = createMachineQuotaProxy();
const browserUrl = 'https://auth.openai.com/oauth/authorize';
const deviceUrl = 'https://auth.openai.com/codex/device';
const unavailable = () => Error('MODEL_SERVICE_CODEX_CLI_UNAVAILABLE');
const failed = () => Error('MODEL_SERVICE_CODEX_LOGIN_FAILED');

// Read only the private file written by this login after Codex confirms its loginId.
// Token claims supply expiry and labels. The provider still validates API requests.
async function readGrant(directory) {
  const { tokens } = JSON.parse(await readFile(join(directory, 'auth.json'), 'utf8'));
  const { access_token: accessToken, refresh_token: refreshToken, id_token: idToken, account_id: accountId } = tokens;
  const claims = JSON.parse(Buffer.from(accessToken.split('.')[1], 'base64url').toString('utf8'));
  const info = claims['https://api.openai.com/auth'];
  if (typeof accountId !== 'string' || !/^[a-z0-9][a-z0-9._:-]{0,255}$/i.test(accountId) ||
      (info?.chatgpt_account_id && info.chatgpt_account_id !== accountId) ||
      /[\0\r\n]/.test(accessToken) || !Number.isSafeInteger(claims.exp) || claims.exp * 1000 <= Date.now()) throw failed();
  const username = subscriptionTokenUsername(idToken) || subscriptionTokenUsername(accessToken);
  return {
    accountId, accessToken, expiresAt: claims.exp * 1000,
    ...(typeof idToken === 'string' && idToken && { idToken }),
    ...(tokens.login_owner_id && { loginOwnerId: tokens.login_owner_id }),
    ...(tokens.oauth_provenance && { oauthProvenance: tokens.oauth_provenance }),
    ...(username && { username }),
    ...(typeof refreshToken === 'string' && refreshToken && { refreshToken }),
    ...(typeof info?.chatgpt_plan_type === 'string' && { plan: info.chatgpt_plan_type }),
  };
}

// Codex owns the callback listener, state check and token exchange. Only send
// its official sign-in link to the browser, never a third-party redirect.
function challengeFor(type, result) {
  if (result?.type !== type || typeof result.loginId !== 'string' || !result.loginId) throw failed();
  if (type === 'chatgptDeviceCode') {
    if (result.verificationUrl !== deviceUrl || typeof result.userCode !== 'string' ||
        !/^[A-Z0-9-]{6,24}$/.test(result.userCode)) throw failed();
    return { verificationUrl: deviceUrl, userCode: result.userCode };
  }
  if (typeof result.authUrl !== 'string' || !result.authUrl.startsWith(browserUrl + '?')) throw failed();
  const url = new URL(result.authUrl);
  const redirects = url.searchParams.getAll('redirect_uri');
  if (url.hash || redirects.length !== 1 ||
      !/^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):\d{1,5}\/auth\/callback$/.test(redirects[0])) throw failed();
  return { verificationUrl: result.authUrl };
}

async function authenticate(child, directory, signal, show, startTimeoutMs, type) {
  const done = Promise.withResolvers();
  const closed = new Promise(resolve => child.once('close', resolve));
  const lines = createInterface({ input: child.stdout });
  const send = packet => child.stdin.write(JSON.stringify(packet) + '\n');
  const timer = setTimeout(() => done.reject(failed()), startTimeoutMs);
  const abort = () => done.reject(failed());
  let loginId, completed = false;
  child.once('error', () => done.reject(unavailable()));
  child.stdin.on('error', () => done.reject(failed()));
  lines.on('error', () => done.reject(failed()));
  closed.then(() => done.reject(failed()));
  signal.addEventListener('abort', abort, { once: true });
  try {
    lines.on('line', line => {
      try {
        const { id, result, method, params } = JSON.parse(line);
        if (id === 1) {
          if (!result?.codexHome || toNamespacedPath(result.codexHome) !== toNamespacedPath(directory)) {
            return done.reject(unavailable());
          }
          send({ method: 'initialized' });
          send({ method: 'account/login/start', id: 2, params: { type } });
        } else if (id === 2) {
          if (loginId) throw failed();
          const challenge = challengeFor(type, result);
          loginId = result.loginId;
          clearTimeout(timer);
          show(challenge);
        } else if (method === 'account/login/completed' && loginId && params?.loginId === loginId) {
          completed = true;
          if (params.success !== true) throw failed();
          done.resolve();
        }
      } catch {
        done.reject(failed());
      }
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'rabiroute', version: '1.0.0' } } });
    await done.promise;
    return await readGrant(directory);
  } finally {
    signal.removeEventListener('abort', abort);
    clearTimeout(timer);
    lines.close();
    if (loginId && !completed && child.stdin.writable) {
      send({ method: 'account/login/cancel', id: 3, params: { loginId } });
    }
    child.stdin.end();
    const kill = setTimeout(() => child.kill('SIGKILL'), 1500);
    await closed;
    clearTimeout(kill);
  }
}

/** Only the challenge goes to the UI. The account owner awaits completion and stores the grant. */
export async function startCodexLogin({
  signal, mode = 'browser', locate = discoverLocalCli, spawnProcess = spawn, proxyFor = machineProxy, startTimeoutMs = 30_000,
} = {}) {
  if (mode !== 'browser' && mode !== 'device') throw failed();
  const type = mode === 'browser' ? 'chatgpt' : 'chatgptDeviceCode';
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(15 * 60_000)].filter(Boolean));
  deadline.throwIfAborted();
  let command;
  try { command = await locate('codex'); } catch { throw unavailable(); }
  if (!command) throw unavailable();
  const proxy = await proxyFor(mode === 'browser' ? browserUrl : deviceUrl, { signal: deadline });
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|TEMP|TMP|TMPDIR|USERPROFILE|HOME|APPDATA|LOCALAPPDATA)$/i.test(key)));
  if (proxy) env.HTTPS_PROXY = proxy;
  const challenge = Promise.withResolvers();
  const completion = (async () => {
    const home = await mkdtemp(join(tmpdir(), 'rabi-codex-login-'));
    try {
      const directory = await realpath(home);
      deadline.throwIfAborted();
      let child;
      try {
        child = spawnProcess(command.executable, [...command.prefix, 'app-server', '-c', 'cli_auth_credentials_store="file"'], {
          cwd: directory, env: { ...env, CODEX_HOME: directory }, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
        });
      } catch { throw unavailable(); }
      return await authenticate(child, directory, deadline, challenge.resolve, startTimeoutMs, type);
    } finally {
      await rm(home, { recursive: true, force: true, maxRetries: 5 });
    }
  })().then(grant => {
    deadline.throwIfAborted();
    return grant;
  }).catch(error => {
    // Never expose raw CLI errors, files, parser excerpts or provider responses.
    throw error?.message === 'MODEL_SERVICE_CODEX_CLI_UNAVAILABLE' ? unavailable() : failed();
  });
  completion.catch(challenge.reject);
  return { ...await challenge.promise, completion };
}
