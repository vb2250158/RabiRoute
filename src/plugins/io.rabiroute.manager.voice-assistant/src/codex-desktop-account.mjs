import { randomUUID } from 'node:crypto';
import { lstat, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { subscriptionTokenUsername } from './subscription-oauth.mjs';
import { codexIssue, needsCodexLogin } from './codex-authorization.mjs';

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

function prepareLogin(account, document, matches) {
  const { other_sessions: others = [], ...previous } = document ?? {};
  const index = others.findIndex(other => login(other) && matches(account, login(other)));
  const saved = others[index];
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
  // When the target is already a native saved login, exchange the slots.
  if (others.length) next.other_sessions = others.map((entry, i) => i === index ? previous : entry);
  return JSON.stringify(next, null, 2) + '\n';
}

export function createCodexDesktopAccount({
  desktop, home: suppliedHome,
  snapshotFile, protect, enqueue, readAccounts, persist, matches, refresh, failure, assertWritable,
}) {
  const home = suppliedHome ?? (process.env.CODEX_HOME?.trim() || join(homedir(), '.codex'));
  const path = join(home, 'auth.json');
  let busy = false;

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
  async function syncActive(accounts) {
    if (!accounts.size || (!desktop && !suppliedHome && ![...accounts.values()].some(account => account.desktopGrant))) return;
    const { active } = await readLogin().catch(() => ({}));
    if (!active) return;
    const account = accounts.get(identify(accounts, active));
    if (!account) return;
    // Old snapshots predate the handoff flag. An exact refresh grant is shared,
    // but an independent sign-in for the same workspace member is not.
    const shared = text(active.refreshToken) && account.refreshToken === active.refreshToken;
    if (!shared && (!account.desktopGrant || (account.loginOwnerId && active.loginOwnerId !== account.loginOwnerId))) return;
    if (shared && !account.desktopGrant) accounts.set(account.id, { ...account, desktopGrant: true });
    if (active.accessToken !== account.accessToken && active.expiresAt >= account.expiresAt && usable(active)) {
      accounts.set(account.id, { ...account, ...active, desktopGrant: true, renewalRejection: undefined,
        username: active.username || account.username, lastRenewedAt: Date.now() });
    }
    if (accounts.get(account.id).refreshToken === active.refreshToken) return account.id;
  }

  async function status() {
    const supported = !!(snapshotFile && assertWritable() && desktop?.()?.restartForAccountSwitch);
    try {
      const [{ active }] = await Promise.all([readLogin(), settings()]);
      const { accounts } = await readAccounts(true);
      return { currentId: identify(accounts, active), supported, busy };
    } catch {
      return { currentId: null, supported: false, busy };
    }
  }

  async function switchAccount({ id, expectedCurrentId, confirmRestart }, authorize) {
    if (busy) throw Error('MODEL_SERVICE_CODEX_DESKTOP_BUSY');
    busy = true;
    try {
      return await enqueue(async () => {
        authorize();
        const service = desktop?.();
        if (confirmRestart !== true || !snapshotFile || !assertWritable() || !service?.restartForAccountSwitch) throw unavailable();
        const { accounts } = await readAccounts(true);
        const original = await readLogin().catch(() => { throw unavailable(); });
        let target = accounts.get(id);
        if (!target) throw Error('MODEL_SERVICE_SUBSCRIPTION_ACCOUNT_NOT_FOUND');
        const currentId = identify(accounts, original.active);
        if (currentId !== expectedCurrentId) throw changed();
        if (id === currentId) return { currentId, supported: true, busy: false };
        const workspace = await settings();
        if (workspace && workspace !== target.accountId) throw unavailable();
        const save = async () => {
          if (!await persist([...accounts.values()])) throw unavailable();
        };
        function renewalError(issue) {
          return needsCodexLogin(issue) ? signIn() : Error('MODEL_SERVICE_CODEX_REFRESH_UNAVAILABLE');
        }
        const issue = failure(target);
        if (issue) throw renewalError(issue);
        if (!usable(target)) {
          if (!target.refreshToken) throw signIn();
          await save();
          authorize();
          const refreshed = await refresh(target, accounts).catch(error => { throw renewalError(codexIssue(error)); });
          if (!matches(target, refreshed)) throw signIn();
          accounts.set(id, target = refreshed);
          await save();
          if (!usable(target)) throw signIn();
        }
        const replacement = prepareLogin(target, original.document, matches);
        accounts.set(id, { ...target, desktopGrant: true });
        await save();
        // Preserve the exact previous file outside CODEX_HOME, protected by the
        // same Windows account as the subscription vault. Never log its bytes.
        if (original.bytes) await atomicReplace(snapshotFile + '.desktop-backup', JSON.stringify(protect(original.bytes)));
        const verifyOriginal = async () => {
          if ((await readLogin()).bytes !== original.bytes || await settings() !== workspace) throw changed();
          authorize();
        };
        await service.restartForAccountSwitch({
          beforeExit: verifyOriginal,
          whileStopped: () => atomicReplace(path, replacement, verifyOriginal),
          async rollback() {
            const check = async () => { if ((await readLogin()).bytes !== replacement) throw uncertain(); };
            if (original.bytes) await atomicReplace(path, original.bytes, check);
            else { await check(); await rm(path); }
          },
        });
        const { active } = await readLogin().catch(() => { throw uncertain(); });
        if (!active || !matches(target, active)) throw uncertain();
        return { currentId: id, supported: true, busy: false };
      });
    } finally {
      busy = false;
    }
  }
  return { status, switchAccount, syncActive };
}
