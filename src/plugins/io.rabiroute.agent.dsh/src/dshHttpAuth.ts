import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";
import fs from "node:fs/promises";
import path from "node:path";
import { pluginStorageRoot } from "@rabiroute/host-api/shared/pluginStorage";
import { applicationRuntimeLayout } from "@rabiroute/host-api/shared/runtimeLayout";
import { DshConnectionStore, DshConnectionError, dshLocalOrigin, type DshSessionCredential, dshConnectionFile } from "./dshConnectionStore.js";
import { createHash, randomUUID } from "node:crypto";
import { currentDshLaunch } from "./dshDiscovery.js";

const cookies = new Map<string, { value: string; expires: number }>();
// Only legacy calls without request-scoped authority may share an exchange.
const pending = new Map<string, Promise<string>>();
let connectionStore: DshConnectionStore | undefined;

// Preserve only the connection classification. Native errors can contain a login URL or other private details.
function fetchFailure(publicError: Error, failure: unknown): Error {
  if (!(failure instanceof Error)) return publicError;
  const system = failure as NodeJS.ErrnoException;
  const code = (failure.cause as NodeJS.ErrnoException | undefined)?.code ?? (system.syscall === 'connect' ? system.code : undefined);
  if (code === 'ECONNREFUSED' || code === 'ENETUNREACH' || code === 'EHOSTUNREACH' || code === 'UND_ERR_CONNECT_TIMEOUT') {
    Object.defineProperty(publicError, 'cause', { value: { code } });
  }
  return publicError;
}

// Only failures establishing the shared login qualify. A bot's own 401/403 must remain local to its request.
function unavailableLogin(error: Error): Error {
  return Object.defineProperty(error, 'cause', { value: { code: 'DSH_LOGIN_UNAVAILABLE' } });
}

function currentConnectionStore(): DshConnectionStore {
  const file = dshConnectionFile();
  if (connectionStore?.filePath !== file) connectionStore = new DshConnectionStore(file);
  return connectionStore;
}

function originOf(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error('DSH authentication endpoint is invalid.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash) throw new Error('DSH authentication requires a clean HTTP(S) origin.');
  return url.origin;
}

function currentLaunchLog(origin: string) {
  if (process.env.RABI_DSH_AUTH_FILE?.trim()) return undefined;
  const current = currentDshLaunch();
  return current.origin === origin ? current.logPath : undefined;
}

/** A candidate for an existing binding only. The caller must verify the native identity before use. */
export function movedDshOwner(baseUrl: string): string | undefined {
  if (process.env.RABI_DSH_AUTH_FILE?.trim() || process.env.RABI_DSH_LOCAL_OWNER_URL?.trim() || process.env.DSH_WEB_URL?.trim()) return;
  let original: string;
  try { original = dshLocalOrigin(baseUrl); } catch { return; }
  const { origin } = currentDshLaunch();
  if (!origin || origin === original) return;
  const from = new URL(original), to = new URL(origin);
  if (from.protocol !== to.protocol || from.hostname !== to.hostname) return;
  const previous = currentConnectionStore().readMetadata().connections.find(entry => entry.baseUrl === original);
  if (previous?.state === "disconnected") throw new DshConnectionError("DSH authorization was explicitly disconnected; reconnect in WebGUI.", 401);
  // Rotation can remove the original banner. Only the exact native binding can prove continuity.
  return origin;
}

/** Configuration contains only endpoint and local log paths, never credentials. */
async function launchLogFor(origin: string): Promise<string | undefined> {
  const configPath = process.env.RABI_DSH_AUTH_FILE?.trim() || path.join(pluginStorageRoot("io.rabiroute.agent.dsh", undefined, applicationRuntimeLayout(process.env)), "auth.json");
  if (!path.isAbsolute(configPath)) throw new Error('RABI_DSH_AUTH_FILE must be absolute.');
  let text: string;
  try { text = await fs.readFile(configPath, 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' && !process.env.RABI_DSH_AUTH_FILE?.trim()) {
      return currentLaunchLog(origin);
    }
    throw new Error('DSH authentication configuration is unreadable.');
  }
  let config: { endpoints?: Array<{ baseUrl: string; launchLogPath: string }> };
  try { config = JSON.parse(text); } catch { throw new Error('DSH authentication configuration is invalid JSON.'); }
  if (!config || !Array.isArray(config.endpoints)) throw new Error('DSH authentication configuration requires endpoints.');
  if (config.endpoints.some(row => !row || typeof row.baseUrl !== 'string')) throw new Error('DSH authentication endpoint configuration is invalid.');
  const matches = config.endpoints.filter(row => originOf(row.baseUrl) === origin);
  if (matches.length > 1) throw new Error('DSH authentication has duplicate endpoint configuration.');
  // Legacy credentials are optional per origin, not an allowlist of accessible owners.
  // Never borrow another origin's launch credential; let the requested owner authenticate.
  if (!matches.length) return currentLaunchLog(origin);
  const logPath = matches[0].launchLogPath;
  if (typeof logPath !== 'string' || !path.isAbsolute(logPath)) throw new Error('DSH launchLogPath must be absolute.');
  // A local launch credential must never be sent to a remote endpoint.
  if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(origin).hostname)) throw new Error('DSH local launch-log authentication requires a loopback endpoint.');
  // Older default configuration can point to a retired launcher's missing log.
  // Explicitly injected configuration remains authoritative.
  if (!process.env.RABI_DSH_AUTH_FILE?.trim()) {
    try { await fs.access(logPath); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('DSH launch log is unreadable; configure the current owner launch log.');
      const current = currentLaunchLog(origin);
      if (current) return current;
    }
  }
  return logPath;
}

async function exchange(origin: string, logPath: string, strict = false, signal?: AbortSignal, assertAuthorized?: () => void | Promise<void>): Promise<DshSessionCredential> {
  await assertAuthorized?.();
  let tail: string;
  try {
    const file = await fs.open(logPath, 'r');
    try {
      await assertAuthorized?.();
      const stat = await file.stat();
      await assertAuthorized?.();
      const length = Math.min(stat.size, 256 * 1024);
      const buffer = Buffer.alloc(length);
      const result = await file.read(buffer, 0, length, stat.size - length);
      await assertAuthorized?.();
      tail = buffer.subarray(0, result.bytesRead).toString('utf8');
    } finally { await file.close(); }
  } catch {
    await assertAuthorized?.();
    throw unavailableLogin(new Error('DSH launch log is unreadable; configure the current owner launch log.'));
  }
  await assertAuthorized?.();
  let launch: URL | undefined;
  for (const match of tail.matchAll(/dsh web: (https?:\/\/[^\s<>"']+)/g)) {
    try {
      const candidate = new URL(match[1]);
      if (candidate.origin === origin && candidate.pathname === '/' && !candidate.username && !candidate.password &&
          !candidate.hash && candidate.searchParams.size === 1 && candidate.searchParams.getAll('token').length === 1 &&
          /^[A-Za-z0-9_-]+$/.test(candidate.searchParams.get('token') || '')) launch = candidate;
    } catch { /* Ignore unrelated or malformed log entries without echoing them. */ }
  }
  if (!launch) throw unavailableLogin(new Error('DSH current launch URL is absent from the configured log.'));
  const credential = await exchangeLaunchUrl(launch, strict, signal, assertAuthorized);
  await assertAuthorized?.();
  cookies.set(`${origin}\n${logPath}`, { value: credential.cookie, expires: Math.min(credential.expiresAt, Date.now() + 5 * 60 * 1000) });
  return credential;
}

async function exchangeLaunchUrl(launch: URL, strict = false, signal?: AbortSignal, assertAuthorized?: () => void | Promise<void>): Promise<DshSessionCredential> {
  await assertAuthorized?.();
  let response: Response;
  try { response = await fetch(launch, { redirect: 'manual', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(getTimeoutMs("agent.dsh.launch", 10000))]) : AbortSignal.timeout(getTimeoutMs("agent.dsh.launch", 10000)) }); }
  catch (error) {
    await assertAuthorized?.();
    throw fetchFailure(new Error('DSH authentication exchange failed; no RPC was sent.'), error);
  }
  await assertAuthorized?.();
  const location = response.headers.get('location');
  let rootRedirect = false;
  if (location) {
    try {
      const target = new URL(location, launch);
      rootRedirect = target.origin === launch.origin && target.pathname === '/' && !target.search && !target.hash && !target.username && !target.password;
    } catch { /* malformed redirect is rejected */ }
  }
  if (response.status !== 303 || !rootRedirect) throw unavailableLogin(new Error('DSH authentication exchange rejected; reopen the current owner launch URL.'));
  const values = response.headers.getSetCookie();
  const valid = values.filter(value => /^dsh-auth-[A-Za-z0-9_-]+=[A-Za-z0-9_.-]+;/.test(value) && /;\s*HttpOnly(?:;|$)/i.test(value) && /;\s*Path=\/(?:;|$)/i.test(value));
  if (valid.length !== 1) throw new Error('DSH authentication exchange did not issue one supported session cookie.');
  const now = Date.now();
  const expectedName = `dsh-auth-${createHash('sha256').update(launch.host).digest('base64url')}`;
  if (strict && (!valid[0].startsWith(`${expectedName}=`) || /;\s*Domain=/i.test(valid[0])
    || !/;\s*SameSite=Strict(?:;|$)/i.test(valid[0]))) throw new DshConnectionError('DSH issued an unsupported authentication cookie.');
  let expires = now + (strict ? 366 * 24 * 60 * 60 * 1000 : 5 * 60 * 1000);
  const maxAge = /;\s*Max-Age=([^;]*)/i.exec(valid[0]);
  const expiry = /;\s*Expires=([^;]*)/i.exec(valid[0]);
  if (maxAge) {
    const seconds = Number(maxAge[1]);
    if (!/^\d+$/.test(maxAge[1]) || !Number.isSafeInteger(seconds) || seconds <= 0) throw new Error('DSH authentication issued an invalid or expired cookie.');
    expires = Math.min(expires, now + seconds * 1000);
  } else if (expiry) {
    const timestamp = Date.parse(expiry[1]);
    if (!Number.isFinite(timestamp) || timestamp <= now) throw new Error('DSH authentication issued an invalid or expired cookie.');
    expires = Math.min(expires, timestamp);
  }
  if (strict && !maxAge && !expiry) throw new DshConnectionError('DSH authentication cookie has no expiry.');
  return { cookie: valid[0].split(';', 1)[0], expiresAt: expires };
}

/** Explicit authorized connection management. The launch URL is never persisted or returned. */
export async function connectDshOwner(launchUrl: unknown, expectedRevision: number, store = new DshConnectionStore(), signal?: AbortSignal, assertAuthorized?: () => void) {
  assertAuthorized?.();
  if (typeof launchUrl !== 'string' || launchUrl.length > 8192) throw new DshConnectionError('Provide the current DSH login link.');
  let launch: URL;
  try { launch = new URL(launchUrl.trim()); } catch { throw new DshConnectionError('DSH login link is invalid.'); }
  if (launch.username || launch.password || launch.hash || launch.pathname !== '/' || launch.searchParams.size !== 1
    || launch.searchParams.getAll('token').length !== 1 || !/^[A-Za-z0-9_-]+$/.test(launch.searchParams.get('token') || '')) {
    throw new DshConnectionError('Use the current DSH root login link with one token.');
  }
  const origin = dshLocalOrigin(launch.origin);
  if (store.readMetadata().revision !== expectedRevision) throw new DshConnectionError('DSH connections changed; refresh before retrying.', 409);
  const credential = await exchangeLaunchUrl(launch, true, signal, assertAuthorized);
  assertAuthorized?.();
  await verifyDshCredential(origin, credential.cookie, signal, assertAuthorized);
  signal?.throwIfAborted();
  assertAuthorized?.();
  store.connect(origin, credential, expectedRevision, assertAuthorized);
  return { baseUrl: origin, state: 'connected', expiresAt: credential.expiresAt, revision: store.readMetadata().revision };
}

/** Select only the requested owner's browser cookie. The owner verifies its signature. */
function browserDshCredential(origin: string, browser?: { hostname: string; cookieHeader?: string }): DshSessionCredential | undefined {
  const target = new URL(origin);
  if (!browser?.cookieHeader || browser.hostname !== target.hostname) return undefined;
  const name = `dsh-auth-${createHash('sha256').update(target.host).digest('base64url')}`;
  const matches = browser.cookieHeader.split(';').map(value => value.trim()).filter(value => value.startsWith(`${name}=`));
  if (!matches.length) return undefined;
  if (matches.length !== 1 || matches[0].length > 8192) throw new DshConnectionError('DSH browser login is invalid; reopen the current login link.', 401);
  const cookie = matches[0];
  const parts = cookie.slice(name.length + 1).split('.');
  try {
    if (parts.length !== 3 || parts[0] !== 'v1' || !parts.slice(1).every(value => /^[A-Za-z0-9_-]+$/.test(value))) throw new Error('invalid');
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    const now = Date.now();
    if (payload.version !== 1 || payload.authority !== target.host || !Number.isSafeInteger(payload.issuedAt)
      || !Number.isSafeInteger(payload.expiresAt) || payload.issuedAt > now || payload.expiresAt <= now
      || payload.expiresAt <= payload.issuedAt || payload.expiresAt - payload.issuedAt > 366 * 24 * 60 * 60 * 1000) throw new Error('invalid');
    return { cookie, expiresAt: payload.expiresAt };
  } catch { throw new DshConnectionError('DSH browser login is invalid or expired; reopen the current login link.', 401); }
}

/** Explicit connect: reuse saved or browser login; blocked records never fall back to logs. */
export async function migrateDshOwner(baseUrl: string, expectedRevision: number, store = new DshConnectionStore(), signal?: AbortSignal,
  browser?: { hostname: string; cookieHeader?: string }, assertAuthorized?: () => void) {
  assertAuthorized?.();
  const origin = dshLocalOrigin(baseUrl);
  if (store.readMetadata().revision !== expectedRevision) throw new DshConnectionError('DSH connections changed; refresh before retrying.', 409);
  const saved = store.resolve(origin, Date.now(), assertAuthorized);
  let credential: DshSessionCredential;
  if (saved?.state === 'connected') credential = saved;
  else {
    const browserCredential = browserDshCredential(origin, browser);
    if (browserCredential) credential = browserCredential;
    else {
      if (saved) throw new DshConnectionError('Reconnect using the current DSH login link.', 401);
      const logPath = await launchLogFor(origin);
      assertAuthorized?.();
      if (!logPath) throw new DshConnectionError('Log in to DSH in this browser or provide the current login link.', 401);
      credential = await exchange(origin, logPath, true, signal, assertAuthorized);
    }
  }
  try { await verifyDshCredential(origin, credential.cookie, signal, assertAuthorized); }
  catch (error) {
    assertAuthorized?.();
    if (saved?.state === 'connected' && error instanceof DshConnectionError && error.status === 401) store.invalidate(origin, credential.cookie, assertAuthorized);
    throw error;
  }
  signal?.throwIfAborted();
  assertAuthorized?.();
  store.connect(origin, credential, expectedRevision, assertAuthorized);
  return { baseUrl: origin, state: 'connected', expiresAt: credential.expiresAt, revision: store.readMetadata().revision };
}

const DSH_CONNECTION_VERIFY_TIMEOUT_MS = 60_000;
const DSH_CONNECTION_VERIFY_MAX_RESPONSE_BYTES = 32 * 1024 * 1024;

async function verifyDshCredential(origin: string, cookie: string, signal?: AbortSignal, assertAuthorized?: () => void): Promise<void> {
  assertAuthorized?.();
  const rpcId = randomUUID();
  let response: Response;
  try {
    response = await fetch(`${origin}/api/session/list`, { method: 'POST', redirect: 'manual', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(getTimeoutMs("agent.dsh.verify", DSH_CONNECTION_VERIFY_TIMEOUT_MS))]) : AbortSignal.timeout(getTimeoutMs("agent.dsh.verify", DSH_CONNECTION_VERIFY_TIMEOUT_MS)),
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ type: 'client-request', rpcId, method: 'session/list', payload: { args: { _request: { paged: true } } } }) });
  } catch (error) {
    assertAuthorized?.();
    throw fetchFailure(new DshConnectionError('DSH connection verification failed; no task message was sent.', 502), error);
  }
  assertAuthorized?.();
  if (response.status === 401) throw unavailableLogin(new DshConnectionError('DSH rejected connection verification; reconnect using the current login link.', 401));
  if (!response.ok) throw new DshConnectionError('DSH session API verification failed; saved authorization was not changed.', 502);
  const reader = response.body?.getReader();
  if (!reader) throw new DshConnectionError('DSH connection verification returned no response.', 502);
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      assertAuthorized?.();
      if (done) break;
      length += value.byteLength;
      if (length > DSH_CONNECTION_VERIFY_MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new DshConnectionError('DSH connection verification response is too large.', 502);
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof DshConnectionError) throw error;
    throw new DshConnectionError('DSH connection verification was interrupted; no authentication was saved.', 502);
  } finally { reader.releaseLock(); }
  const text = Buffer.concat(chunks).toString('utf8');
  let value: { rpcId?: string; result?: { ok?: boolean; error?: { code?: unknown; message?: unknown } } };
  try { value = JSON.parse(text); } catch { throw new DshConnectionError('DSH connection verification returned an invalid response.', 502); }
  if (value.rpcId !== rpcId || value.result?.ok !== true) {
    throw new DshConnectionError(`DSH session API is not ready; no authentication was saved.${dshVerifyErrorDetail(value.result?.error)}`, 502);
  }
}

/** Surface DSH's own error code and message, bounded and with any credential-like text redacted. */
export function dshVerifyErrorDetail(error: { code?: unknown; message?: unknown } | undefined): string {
  if (!error || typeof error !== 'object') return '';
  const clean = (value: unknown) => typeof value === 'string' || typeof value === 'number'
    ? String(value).replace(/[\r\n\u2028\u2029]+/g, ' ').replace(/dsh-auth-[^\s;=]*=[^\s;]*|token=[^\s&;]*|cookie[^\s]*/gi, '[redacted]').slice(0, 300)
    : '';
  const code = clean(error.code);
  const message = clean(error.message);
  return code || message ? ` DSH error${code ? ` ${code}` : ''}${message ? `: ${message}` : ''}` : '';
}

/** Restore an expired local login before dispatch without changing session bindings. */
async function restoreDshOwner(origin: string, store: DshConnectionStore, signal?: AbortSignal, assertAuthorized?: () => void | Promise<void>) {
  await assertAuthorized?.();
  const revision = store.readMetadata().revision;
  const logPath = await launchLogFor(origin);
  await assertAuthorized?.();
  if (!logPath) throw unavailableLogin(new DshConnectionError('DSH authorization is expired; the current local launch log is unavailable; reconnect in WebGUI.', 401));
  const credential = await exchange(origin, logPath, true, signal, assertAuthorized);
  await verifyDshCredential(origin, credential.cookie, signal, assertAuthorized);
  await assertAuthorized?.();
  signal?.throwIfAborted();
  if (store.readMetadata().revision !== revision) {
    const current = store.resolve(origin);
    if (current?.state === 'connected') return current;
    throw new DshConnectionError('DSH authorization changed; refresh the connection before sending.', 409);
  }
  store.connect(origin, credential, revision);
  return { state: 'connected' as const, ...credential };
}

/** Authenticate before dispatch. A rejected list read may recover once; writes never replay. */
export async function dshAuthenticatedFetch(baseUrl: string, method: string, body: string, assertAuthorized?: () => void | Promise<void>, signal?: AbortSignal): Promise<Response> {
  return authenticatedFetch(baseUrl, method, body, assertAuthorized, signal, true);
}

async function authenticatedFetch(baseUrl: string, method: string, body: string, assertAuthorized: (() => void | Promise<void>) | undefined, signal: AbortSignal | undefined, recoverRead: boolean): Promise<Response> {
  if (method !== 'bot' && !/^[A-Za-z][A-Za-z0-9]*(?:[./][A-Za-z][A-Za-z0-9]*)+$/.test(method)) throw new Error('DSH RPC method is invalid.');
  const { origin, cookie, invalidate } = await prepareDshAuthentication(baseUrl, assertAuthorized, signal);
  let response: Response;
  try {
    response = await dispatchDshRpc(origin, method, body, cookie, signal);
  } catch (error) {
    await assertAuthorized?.();
    throw fetchFailure(new Error('DSH RPC transport failed; result may be unknown, check the original receipt before retrying.'), error);
  }
  await assertAuthorized?.();
  if (response.status === 401) {
    invalidate();
    if (recoverRead && method.replace('.', '/') === 'session/list') {
      await response.body?.cancel();
      return authenticatedFetch(baseUrl, method, body, assertAuthorized, signal, false);
    }
    throw new DshConnectionError('DSH authentication required or expired. Reconnect DSH in the local RabiRoute WebGUI; this RPC was not replayed.', 401);
  }
  return response;
}

function dispatchDshRpc(origin: string, method: string, body: string, cookie?: string, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(getTimeoutMs("agent.dsh.request", 30_000));
  return fetch(`${origin}/api/${method}`, {
    method: 'POST', redirect: 'manual', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body
  });
}

/** Read only the exact authenticated owner's plugin inventory; never refresh, invalidate, or replay its login. */
export async function fetchDshPluginInventory(baseUrl: string, body: string, assertAuthorized?: () => void, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const origin = dshLocalOrigin(baseUrl);
  // Windows DPAPI unprotect does not write. The shared non-Windows key reader can create a key or change its permissions.
  if (process.platform !== 'win32') throw new DshConnectionError('Read-only DSH credential access is not supported on this platform.', 501);
  const store = currentConnectionStore();
  const saved = store.resolve(origin, Date.now(), assertAuthorized);
  if (saved?.state !== 'connected') throw new DshConnectionError('An existing authorized DSH connection is required.', 401);
  const assertSameCredential = () => {
    signal?.throwIfAborted();
    assertAuthorized?.();
    const current = store.resolve(origin, Date.now(), assertAuthorized);
    if (current?.state !== 'connected' || current.cookie !== saved.cookie || current.expiresAt !== saved.expiresAt) {
      throw new DshConnectionError('DSH connection authorization changed during inspection.', 409);
    }
  };
  assertSameCredential();
  const response = await dispatchDshRpc(origin, 'pluginManager/listPlugins', body, saved.cookie, signal);
  if (!response.ok) {
    await response.body?.cancel();
    assertSameCredential();
    if (response.status === 401 || response.status === 403) {
      throw new DshConnectionError('DSH plugin inspection was not authorized.', response.status);
    }
  }
  return { response, assertSameCredential };
}

/** Prepare the original owner's credential for either HTTP or the Gateway WebSocket. */
export async function prepareDshAuthentication(baseUrl: string, assertAuthorized?: () => void | Promise<void>, signal?: AbortSignal) {
  await assertAuthorized?.();
  signal?.throwIfAborted();
  const origin = originOf(baseUrl);
  const store = currentConnectionStore();
  let saved = store.resolve(origin);
  if (saved?.state === 'disconnected') throw new DshConnectionError('DSH authorization was explicitly disconnected; reconnect in WebGUI.', 401);
  if (saved?.state === 'expired') saved = await restoreDshOwner(origin, store, signal, assertAuthorized);
  let logPath: string | undefined;
  try { logPath = saved ? undefined : await launchLogFor(origin); }
  catch (error) { await assertAuthorized?.(); throw error; }
  await assertAuthorized?.();
  let cookie: string | undefined = saved?.cookie;
  if (logPath) {
    const cacheKey = `${origin}\n${logPath}`;
    const cached = cookies.get(cacheKey);
    if (cached && cached.expires > Date.now()) cookie = cached.value;
    else if (assertAuthorized || signal) {
      // A revoked caller must neither populate a shared exchange nor poison another caller.
      cookie = (await exchange(origin, logPath, false, signal, assertAuthorized)).cookie;
      await assertAuthorized?.();
    } else {
      let work = pending.get(cacheKey);
      if (!work) {
        work = exchange(origin, logPath).then(credential => credential.cookie);
        pending.set(cacheKey, work);
      }
      try { cookie = await work; } finally { if (pending.get(cacheKey) === work) pending.delete(cacheKey); }
    }
  }
  // An explicit disconnect/reconnect may commit while the legacy exchange awaits IO.
  // Check again immediately before dispatch; never send with the previous authorization.
  const current = currentConnectionStore().resolve(origin);
  if (current && (current.state !== 'connected' || !saved || current.cookie !== saved.cookie)) {
    throw new DshConnectionError('DSH authorization changed; refresh the connection before sending.', 409);
  }
  if (current?.state === 'connected') cookie = current.cookie;
  await assertAuthorized?.();
  signal?.throwIfAborted();
  return { origin, cookie, invalidate() {
    if (current?.state === 'connected' && cookie) currentConnectionStore().invalidate(origin, cookie);
    if (logPath && cookies.get(`${origin}\n${logPath}`)?.value === cookie) cookies.delete(`${origin}\n${logPath}`);
  } };
}
