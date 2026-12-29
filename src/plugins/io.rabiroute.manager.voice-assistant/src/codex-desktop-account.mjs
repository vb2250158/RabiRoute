import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { lstat, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { subscriptionTokenUsername } from './subscription-oauth.mjs';
import { desktopTarget } from './codex-sync-accounts.mjs';
import { codexFailure, codexIssue, isCodexProxyIssue, needsCodexLogin } from './codex-authorization.mjs';

const unavailable = () => Error('MODEL_SERVICE_CODEX_DESKTOP_UNAVAILABLE');
const changed = () => Error('MODEL_SERVICE_CODEX_DESKTOP_CHANGED');
const signIn = () => Error('MODEL_SERVICE_SUBSCRIPTION_SIGNIN_REQUIRED');
const uncertain = () => Error('MODEL_SERVICE_CODEX_DESKTOP_UNCONFIRMED');
const text = value => typeof value === 'string' && value.trim() && !/[\0\r\n]/.test(value);
const namespace = 'https://api.openai.com/auth';

function claims(token) {
  try { return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()); }
  catch { return undefined; }
}

function login(document) {
  const tokens = document?.tokens;
  if (!text(tokens?.account_id) || !text(tokens.access_token) ||
      (document.auth_mode && document.auth_mode !== 'chatgpt') || document.OPENAI_API_KEY) return;
  return {
    accountId: tokens.account_id, accessToken: tokens.access_token, refreshToken: tokens.refresh_token,
    idToken: tokens.id_token, username: subscriptionTokenUsername(tokens.id_token),
    expiresAt: claims(tokens.access_token)?.exp * 1000,
    loginOwnerId: tokens.login_owner_id, oauthProvenance: tokens.oauth_provenance,
  };
}

// The account ID is a workspace, not a user. Both tokens must belong to the
// selected grant. Only Codex and the issuer can authenticate these credentials.
function usable(account) {
  const access = claims(account?.accessToken);
  const id = claims(account?.idToken);
  const a = access?.[namespace], b = id?.[namespace];
  return id && text(account.refreshToken) && access?.exp * 1000 > Date.now() + 60_000 &&
    a?.chatgpt_account_id === account.accountId &&
    (!b?.chatgpt_account_id || b.chatgpt_account_id === account.accountId) &&
    (!a.chatgpt_user_id || !b?.chatgpt_user_id || a.chatgpt_user_id === b.chatgpt_user_id);
}

async function atomicReplace(path, data, check) {
  const temporary = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, data, { flag: 'wx', mode: 0o600 });
    await check?.();
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true }).catch(() => {});
  }
}

// The Windows secret service bounds both the input and the protected output
// to 64 KiB. Large native account lists can exceed that limit. Keep ordinary
// snapshots in the original format and protect larger ones in ordered parts.
function sealLogin(bytes, protect) {
  const size = 32 * 1024;
  if (Buffer.byteLength(bytes) <= size) return protect(bytes);
  const buffer = Buffer.from(bytes);
  try {
    const parts = [];
    for (let i = 0; i < buffer.length; i += size)
      parts.push(protect(buffer.toString('base64', i, i + size)));
    return { version: 2, encoding: 'base64', parts };
  } finally { buffer.fill(0); }
}

// Keep a bounded pair of protected snapshots. An older installation's single
// backup is rotated as ciphertext only, never imported as a live login.
async function backupLogin(path, sealed, check) {
  const stat = await lstat(path).catch(error => { if (error.code !== 'ENOENT') throw error; });
  if (stat) {
    if (!stat.isFile()) throw unavailable();
    const prior = await readFile(path, 'utf8');
    const old = JSON.parse(prior);
    if (!text(old) && !(old?.version === 2 && old.encoding === 'base64' &&
      Array.isArray(old.parts) && old.parts.length && old.parts.every(text))) throw unavailable();
    await atomicReplace(path + '.previous', prior, check);
  }
  await atomicReplace(path, JSON.stringify(sealed), check);
}

function prepareLogin(account, { document, active }, matches) {
  const { other_sessions, ...previous } = document ?? {};
  const others = other_sessions ?? [];
  const remaining = [];
  let saved, position;
  for (const entry of others) {
    const existing = login(entry);
    if (existing && matches(account, existing)) {
      saved ??= entry;
      position ??= remaining.length;
    } else if (existing && active && matches(active, existing)) {
      position ??= remaining.length;
    } else remaining.push(entry);
  }
  // Keep the current native login even if Rabi has never seen it. Only merge
  // duplicates of these two members. Other users in the workspace are distinct.
  if (active && !matches(account, active)) remaining.splice(position ?? remaining.length, 0, previous);
  const next = {
    ...saved, auth_mode: 'chatgpt', OPENAI_API_KEY: null,
    tokens: {
      account_id: account.accountId, access_token: account.accessToken,
      refresh_token: account.refreshToken, id_token: account.idToken,
      ...(account.loginOwnerId && { login_owner_id: account.loginOwnerId }),
      ...(account.oauthProvenance && { oauth_provenance: account.oauthProvenance }),
    },
    last_refresh: new Date().toISOString(),
  };
  if (saved?.session) next.session = { ...saved.session, last_used_at: next.last_refresh };
  if (remaining.length) next.other_sessions = remaining;
  else delete next.other_sessions;
  return JSON.stringify(next, null, 2) + '\n';
}

function switchVerification(service) {
  try {
    const result = service?.readAccountSwitchHealth?.();
    if (!['pending', 'websocket', 'http', 'unconfirmed', 'rejected'].includes(result?.transport) ||
        typeof result.modelResponded !== 'boolean') return;
    const { transport, modelResponded, previousTasks, resumedTasks } = result;
    const verification = { transport, modelResponded };
    if (Number.isSafeInteger(previousTasks) && previousTasks >= 0) {
      verification.previousTasks = previousTasks;
      if (Number.isSafeInteger(resumedTasks) && resumedTasks >= 0 && resumedTasks <= previousTasks)
        verification.resumedTasks = resumedTasks;
    }
    return verification;
  } catch { /* Older or draining adapters cannot attest to the last restart. */ }
}

export function createCodexDesktopAccount({
  desktop, home: suppliedHome,
  snapshotFile, protect, enqueue, readAccounts, persist, matches, refresh, failure, assertWritable,
}) {
  const home = suppliedHome ?? (process.env.CODEX_HOME?.trim() || join(homedir(), '.codex'));
  const path = join(home, 'auth.json');
  const revisionKey = randomBytes(32);
  let lastSwitch;
  let busy = false;

  // Opaque even for unlisted logins. Routine token renewal on the same native
  // login does not invalidate a confirmation. Older grants without an owner
  // or a stable member ID conservatively bind to the current access token.
  function revision(active) {
    const access = claims(active?.accessToken);
    const auth = access?.[namespace];
    const member = [auth?.chatgpt_user_id, auth?.user_id, access?.sub, active?.username].find(text);
    const owner = active?.loginOwnerId;
    const stamp = active ? [active.accountId, member, owner, member && text(owner) ? null : active.accessToken] : null;
    return createHmac('sha256', revisionKey).update(JSON.stringify(stamp)).digest('hex');
  }

  function result(service, currentId, currentRevision, supported, switching) {
    const verification = !switching && supported && lastSwitch?.id === currentId &&
      lastSwitch?.revision === currentRevision && switchVerification(service);
    return { currentId, currentRevision, supported, busy: switching, ...(verification && { verification }) };
  }

  async function readLogin() {
    const stat = await lstat(path).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (!stat) return {};
    if (!stat.isFile()) throw unavailable();
    const bytes = await readFile(path, 'utf8');
    const document = JSON.parse(bytes);
    const active = login(document);
    if (!active || !Array.isArray(document.other_sessions ?? [])) throw unavailable();
    return { bytes, document, active };
  }

  async function settings() {
    const config = await readFile(join(home, 'config.toml'), 'utf8').catch(error => {
      if (error.code === 'ENOENT') return '';
      throw unavailable();
    });
    // Do not change the user's credential store, provider, workspace or model.
    const root = config.split(/^\s*\[/m, 1)[0];
    const option = name => root.match(new RegExp('^\\s*["\\x27]?' + name + '["\\x27]?\\s*=\\s*["\\x27]([^"\\x27]+)', 'm'))?.[1];
    if ((option('cli_auth_credentials_store') ?? 'file') !== 'file' || option('forced_login_method') === 'api') throw unavailable();
    return option('forced_chatgpt_workspace_id');
  }

  function identify(accounts, active) {
    if (!active) return null;
    const candidates = [...accounts.values()].filter(account => matches(account, active));
    return candidates.find(account => account.accessToken === active.accessToken)?.id ?? candidates[0]?.id ?? null;
  }

  // After the handoff, Desktop owns refresh for this grant. Keep API calls
  // on the latest token without rotating the same refresh token twice.
  async function syncActive(accounts, current = {}) {
    if (!accounts.size || (!desktop && !suppliedHome && ![...accounts.values()].some(account => account.desktopGrant))) return;
    const { active } = await readLogin().catch(() => ({}));
    if (!active) return;
    const account = accounts.get(identify(accounts, active));
    if (!account) return;
    current.id = account.id;
    // Old snapshots predate the handoff flag. An exact refresh grant is shared,
    // but an independent sign-in for the same workspace member is not.
    const shared = text(active.refreshToken) && account.refreshToken === active.refreshToken;
    if (!shared && (!account.desktopGrant || (account.loginOwnerId && active.loginOwnerId !== account.loginOwnerId))) return;
    if (shared && !account.desktopGrant) accounts.set(account.id, { ...account, desktopGrant: true });
    if (active.accessToken !== account.accessToken && active.expiresAt >= account.expiresAt && usable(active)) {
      accounts.set(account.id, { ...account, ...active, desktopGrant: true, renewalRejection: undefined, pendingDesktop: undefined,
        username: active.username || account.username, lastRenewedAt: Date.now() });
    }
    if (accounts.get(account.id).refreshToken === active.refreshToken) return account.id;
  }

  async function status() {
    const service = desktop?.();
    const supported = !!(snapshotFile && assertWritable() && service?.restartForAccountSwitch);
    const observed = lastSwitch;
    try {
      const { accounts } = await readAccounts(true);
      const [{ active }] = await Promise.all([readLogin(), settings()]);
      const currentId = identify(accounts, active), currentRevision = revision(active);
      if (observed && observed === lastSwitch && (observed.id !== currentId || observed.revision !== currentRevision))
        lastSwitch = undefined;
      return result(service, currentId, currentRevision, supported, busy);
    } catch {
      return { currentId: null, supported: false, busy };
    }
  }

  async function switchAccount({ id, expectedCurrentId, expectedCurrentRevision, confirmRestart }, authorize) {
    if (busy) throw Error('MODEL_SERVICE_CODEX_DESKTOP_BUSY');
    busy = true;
    try {
      return await enqueue(async () => {
        authorize();
        const service = desktop?.();
        if (confirmRestart !== true || !snapshotFile || !assertWritable() || !service?.restartForAccountSwitch) throw unavailable();
        const { accounts } = await readAccounts(true);
        const original = await readLogin().catch(() => { throw unavailable(); });
        const stored = accounts.get(id);
        let target = desktopTarget(stored);
        const pending = target !== stored;
        if (!target) throw Error('MODEL_SERVICE_SUBSCRIPTION_ACCOUNT_NOT_FOUND');
        const currentId = identify(accounts, original.active);
        const currentRevision = revision(original.active);
        if (currentId !== expectedCurrentId || currentRevision !== expectedCurrentRevision) throw changed();
        if (id === currentId) return result(service, currentId, currentRevision, true, false);
        const workspace = await settings();
        if (workspace && workspace !== target.accountId) throw unavailable();
        const save = async () => {
          if (!await persist([...accounts.values()])) throw unavailable();
        };
        function renewalError(issue) {
          if (isCodexProxyIssue(issue)) return codexFailure(issue);
          return needsCodexLogin(issue) ? signIn() : Error('MODEL_SERVICE_CODEX_REFRESH_UNAVAILABLE');
        }
        const issue = failure(target);
        if (issue) throw renewalError(issue);
        if (!usable(target)) {
          if (target.receivedDesktop || !target.refreshToken) throw signIn();
          await save();
          authorize();
          const refreshed = await refresh(target, accounts).catch(error => { throw renewalError(codexIssue(error)); });
          if (!matches(target, refreshed)) throw signIn();
          accounts.set(id, target = refreshed);
          await save();
          if (!usable(target)) throw signIn();
        }
        const replacement = prepareLogin(target, original, matches);
        const commitDesktop = async () => {
          accounts.set(id, { ...target, desktopGrant: true });
          await save();
        };
        // Local refresh grants must be protected before Desktop takes ownership.
        // A pending peer login is already sealed. Keep the service slot intact
        // until Desktop has actually adopted that login.
        if (!pending) await commitDesktop();
        const verifyOriginal = async () => {
          if (await settings() !== workspace || (await readLogin()).bytes !== original.bytes) throw changed();
          authorize();
        };
        await service.restartForAccountSwitch({
          async beforeExit() {
            await verifyOriginal();
            if (original.bytes) await backupLogin(snapshotFile + '.desktop-backup', sealLogin(original.bytes, protect), verifyOriginal);
            lastSwitch = undefined;
          },
          whileStopped: () => atomicReplace(path, replacement, verifyOriginal),
          async rollback() {
            const check = async () => { if ((await readLogin()).bytes !== replacement) throw uncertain(); };
            if (original.bytes) await atomicReplace(path, original.bytes, check);
            else { await check(); await rm(path); }
          },
        });
        const { active } = await readLogin().catch(() => { throw uncertain(); });
        if (!active || !matches(target, active) || (text(target.loginOwnerId) && active.loginOwnerId !== target.loginOwnerId))
          throw uncertain();
        if (pending) await commitDesktop().catch(() => { throw uncertain(); });
        lastSwitch = { id, revision: revision(active) };
        return result(service, id, lastSwitch.revision, true, false);
      });
    } finally {
      busy = false;
    }
  }
  return { status, switchAccount, syncActive };
}
