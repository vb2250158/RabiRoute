import { createHash } from 'node:crypto';
import { readDshCodexQuota } from './codex-dsh-http.mjs';
import { subscriptionClaims, subscriptionTokenUsername } from './subscription-oauth.mjs';

const invalid = () => Error('MODEL_SERVICE_SUBSCRIPTION_TRANSFER_INVALID');
const unavailable = () => Error('MODEL_SERVICE_SUBSCRIPTION_MANAGEMENT_UNAVAILABLE');
const id = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const text = value => typeof value === 'string' && value.trim() && !/[\0\r\n]/.test(value);
const fingerprint = account => createHash('sha256').update(account.accessToken).digest('hex');
const workspace = value => text(value) && /^[a-z0-9][a-z0-9._:-]{0,255}$/i.test(value);

// These claims constrain matching and ordering only. A live provider read
// authenticates the access grant before it enters the sealed exchange.
function member(account) {
  if (account?.rosterOnly) return account.rosterMember;
  const claims = subscriptionClaims(account?.accessToken);
  const auth = claims?.['https://api.openai.com/auth'];
  if (auth?.chatgpt_account_id !== account?.accountId) return;
  return [auth?.chatgpt_user_id, auth?.user_id, claims?.sub].find(text);
}

// Rebuild both outbound and inbound profiles from an allowlist. A roster
// entry can carry identity across a failed probe, never authority to call.
function profile(account) {
  if (!id(account?.id) || !workspace(account.accountId)) return;
  const user = member(account);
  const name = account.rosterOnly ? account.username : subscriptionTokenUsername(account.accessToken) || account.username;
  if ((!user && !name) || (user != null && (!text(user) || user.length > 256)) ||
      (name != null && (!text(name) || name.length > 320))) return;
  return {
    id: account.id, accountId: account.accountId, rosterOnly: true,
    ...(user && { rosterMember: user }), ...(name && { username: name.trim() }),
    plan: text(account.plan) && /^[a-zA-Z0-9 _-]{1,32}$/.test(account.plan) ? account.plan : null,
  };
}

function newSlot(candidate) {
  if (candidate.rosterOnly) return { ...candidate, expiresAt: 0, models: [] };
  const { provider, depleted, ...access } = candidate;
  return { ...access, directLogin: true, models: [] };
}

function grant(account) {
  if (!id(account?.id) || !text(account.accessToken) || account.accessToken.length > 32768 ||
      !workspace(account.accountId) || account.rosterOnly ||
      !member(account) || !Number.isSafeInteger(account.expiresAt)) return;
  const { exp, iat } = subscriptionClaims(account.accessToken);
  const expiresAt = Math.min(exp * 1000, account.expiresAt);
  if (!Number.isSafeInteger(exp) || expiresAt <= Date.now() + 60_000 ||
      (iat != null && (!Number.isSafeInteger(iat) || iat <= 0 || iat >= exp || iat * 1000 > Date.now() + 60_000))) return;
  const username = subscriptionTokenUsername(account.accessToken) || account.username;
  return {
    provider: 'codex', id: account.id, accountId: account.accountId, accessToken: account.accessToken, expiresAt,
    ...(text(username) && username.length <= 320 && { username: username.trim() }),
    plan: text(account.plan) && /^[a-zA-Z0-9 _-]{1,32}$/.test(account.plan) ? account.plan : null,
  };
}

function newer(candidate, current) {
  const a = subscriptionClaims(candidate.accessToken)?.iat;
  const b = subscriptionClaims(current.accessToken)?.iat;
  if (Number.isSafeInteger(a) && Number.isSafeInteger(b) && a !== b) return a > b;
  return candidate.expiresAt > current.expiresAt;
}

// Only attach the ID and renewal grant that accompanied this exact access
// token. Never borrow them from a local slot when service access came from a peer.
function desktopFields(access, source) {
  if (!text(source?.refreshToken) || !text(source.idToken) ||
      source.refreshToken.length > 8192 || source.idToken.length > 16384) return;
  const claims = subscriptionClaims(source.idToken);
  const auth = claims?.['https://api.openai.com/auth'];
  const user = [auth?.chatgpt_user_id, auth?.user_id, claims?.sub].find(text);
  if (!user || user !== member(access) || (auth?.chatgpt_account_id && auth.chatgpt_account_id !== access.accountId)) return;
  const { refreshToken, idToken, loginOwnerId, oauthProvenance } = source;
  const fields = { refreshToken, idToken };
  if (text(loginOwnerId) && loginOwnerId.length <= 256) fields.loginOwnerId = loginOwnerId;
  if (oauthProvenance?.issuer === 'https://auth.openai.com' && text(oauthProvenance.client_id) &&
      oauthProvenance.client_id.length <= 256) {
    fields.oauthProvenance = { issuer: oauthProvenance.issuer, client_id: oauthProvenance.client_id };
  }
  return fields;
}

// Kept inside the protected account snapshot. The ordinary model and daily
// renewal paths cannot spend this grant while it waits for an explicit switch.
export function desktopTarget(account) {
  const saved = account?.pendingDesktop;
  if (!saved || saved.expiresAt <= Date.now() + 60_000 || saved.accountId !== account.accountId ||
      member(saved) !== member(account) || !desktopFields(saved, saved)) return account;
  return { ...saved, id: account.id, username: account.username, models: account.models, plan: account.plan,
    proxyUrl: account.proxyUrl, directLogin: true, receivedDesktop: true };
}

// Keep the local refresh family intact for Desktop, renewal and fallback.
// The service sees only the peer's access token until a local rotation,
// rejection, expiry or Desktop handoff supersedes this selection.
export function codexServiceAccount(account, desktopId) {
  const access = account.syncedAccess;
  if (!access || account.id === desktopId || access.expiresAt <= Date.now() + 60_000 ||
      access.local !== fingerprint(account)) return account;
  return {
    id: account.id, accountId: account.accountId, accessToken: access.accessToken,
    expiresAt: access.expiresAt, plan: access.plan ?? account.plan, username: account.username ?? access.username,
    models: account.models, proxyUrl: account.proxyUrl,
  };
}

export function createCodexAccountSync({
  enqueue, readAccounts, persist, writable, lifecycleSignal, available, invalidAccess, matches, needsLogin, readQuota = readDshCodexQuota,
}) {
  function check(authorize) {
    authorize();
    if (lifecycleSignal?.aborted || !writable()) throw unavailable();
  }
  const snapshot = authorize => enqueue(async () => {
    check(authorize);
    const { accounts, desktopId } = await readAccounts(true);
    return new Map([...accounts].map(([key, account]) => [key, codexServiceAccount(account, desktopId)]));
  });

  // Do not hold the account queue over network I/O or trigger a refresh
  // on 401. Recheck the exact access token under the queue after probing.
  async function probe(account, authorize) {
    check(authorize);
    const signal = AbortSignal.any([AbortSignal.timeout(12_000), lifecycleSignal].filter(Boolean));
    try {
      const value = await readQuota(account, signal);
      signal.throwIfAborted();
      const buckets = Array.isArray(value) ? value : value?.buckets;
      const windows = buckets?.find(bucket => bucket.id === 'codex')?.windows;
      if (!windows?.length || windows.some(w => !Number.isFinite(w.remainingPercent))) return 'unavailable';
      return windows.some(w => w.remainingPercent <= 0) ? 'empty' : 'ok';
    } catch (error) {
      return error?.status === 401 ? 'invalid' : 'unavailable';
    }
  }

  async function syncAccounts(allowedIds, authorize, stats = {}, profiles = [], includeDesktop = false) {
    if (!(Array.isArray(allowedIds) || allowedIds instanceof Set)) throw invalid();
    const ids = [...new Set(allowedIds)];
    if (ids.length > 128 || !ids.every(id)) throw invalid();
    const before = await snapshot(authorize);
    const outcomes = await Promise.all(ids.map(key => {
      const account = before.get(key);
      if (!account || invalidAccess(account) || !grant(account)) return 'invalid';
      return available(account) ? probe(account, authorize) : 'unavailable';
    }));
    const after = await snapshot(authorize);
    check(authorize);
    Object.assign(stats, { invalid: 0, empty: 0, unavailable: 0 });
    return ids.flatMap((key, index) => {
      const account = after.get(key);
      const identity = profile(account);
      if (identity) profiles.push(identity);
      const verified = account && before.get(key)?.accessToken === account.accessToken &&
        !invalidAccess(account) && grant(account);
      if (verified && includeDesktop === true && !account.receivedDesktop && !needsLogin(account) &&
          account.refreshToken === before.get(key).refreshToken && account.idToken === before.get(key).idToken) {
        const desktop = desktopFields(verified, account);
        if (desktop) verified.desktop = desktop;
      }
      if (!verified) stats.invalid++;
      else if (!available(account)) stats.unavailable++;
      else if (outcomes[index] === 'ok') return [verified];
      else {
        stats[outcomes[index]]++;
        // A successful usage read proves access even while quota is exhausted.
        if (outcomes[index] === 'empty') return [{ ...verified, depleted: true }];
      }
      return [];
    });
  }

  async function mergeAccounts(incoming, authorize, profiles = [], includeDesktop = false) {
    check(authorize);
    if (!Array.isArray(incoming) || !Array.isArray(profiles) || incoming.length + profiles.length > 128) throw invalid();
    const seen = new Set();
    const desktops = new Map();
    const grants = incoming.map(entry => {
      const clean = entry?.provider === 'codex' && grant(entry);
      if (!clean || seen.has(clean.id)) throw invalid();
      if (includeDesktop === true) {
        const fields = desktopFields(clean, entry.desktop);
        if (fields) desktops.set(clean.id, { accountId: clean.accountId, accessToken: clean.accessToken,
          expiresAt: clean.expiresAt, ...fields });
      }
      seen.add(clean.id);
      return entry.depleted === true ? { ...clean, depleted: true } : clean;
    });
    const pending = profiles.map(entry => {
      const clean = entry?.rosterOnly === true && profile(entry);
      if (!clean || seen.has(clean.id)) throw invalid();
      seen.add(clean.id);
      return clean;
    });
    const before = await snapshot(authorize);
    const checked = new Map();
    await Promise.all(grants.map(async candidate => {
      const current = before.get(candidate.id);
      if (!current || current.accountId !== candidate.accountId || member(current) !== member(candidate) ||
          current.accessToken === candidate.accessToken || !available(current) ||
          (!candidate.depleted && newer(candidate, current))) return;
      checked.set(current.accessToken, await probe(current, authorize));
    }));
    return enqueue(async () => {
      const guard = () => check(authorize);
      guard();
      const { accounts, desktopId, currentDesktopId } = await readAccounts(true);
      const result = { added: 0, updated: 0, skipped: seen.size, ids: {} };
      for (const candidate of [...grants, ...pending]) {
        const current = accounts.get(candidate.id);
        if ((!candidate.rosterOnly && !grant(candidate)) || (!current && before.has(candidate.id))) continue;
        if (!current) {
          if ([...accounts.values()].some(a => a.accountId === candidate.accountId &&
              (!member(a) || matches(a, candidate)))) continue;
          accounts.set(candidate.id, newSlot(candidate));
          result.added++;
        } else if (candidate.rosterOnly || current.rosterOnly) {
          if (!matches(current, candidate)) continue;
          result.ids[candidate.id] = current.id;
          if (candidate.rosterOnly || current.id === desktopId) continue;
          accounts.set(current.id, newSlot(candidate));
          result.updated++;
        } else {
          if (current.accountId !== candidate.accountId || member(current) !== member(candidate)) continue;
          result.ids[candidate.id] = current.id;
          const active = codexServiceAccount(current, desktopId);
          if (current.id === desktopId) continue;
          const status = checked.get(active.accessToken);
          if (!invalidAccess(active) && status !== 'invalid') {
            if (active.accessToken === candidate.accessToken) continue;
            // Prefer usable quota, then issuance time. A timeout is not a rejection.
            if (candidate.depleted && status !== 'empty') continue;
            if (!newer(candidate, active) && (candidate.depleted || status !== 'empty')) continue;
          }
          const { accessToken, expiresAt, plan, username } = candidate;
          accounts.set(current.id, { ...current,
            syncedAccess: { accessToken, expiresAt, plan, username, local: fingerprint(current) },
          });
          result.updated++;
        }
        result.ids[candidate.id] = candidate.id;
        result.skipped--;
      }
      // Evaluate desktop access independently of service quota. A peer can
      // complete an access-only slot even if the service token didn't change.
      if (includeDesktop === true) result.desktop = 0;
      for (const [id, candidate] of desktops) {
        const local = accounts.get(id);
        if (result.ids[id] !== id || id === desktopId || id === currentDesktopId || !local ||
            local.accountId !== candidate.accountId || member(local) !== member(candidate) ||
            candidate.expiresAt <= Date.now() + 60_000 ||
            (!local.receivedDesktop && !needsLogin(local)) ||
            (local.renewalRejection && local.refreshToken === candidate.refreshToken)) continue;
        const previous = local.pendingDesktop ?? (local.receivedDesktop ? local : undefined);
        if (previous && !newer(candidate, previous)) continue;
        accounts.set(id, { ...local, pendingDesktop: candidate });
        result.desktop++;
      }
      // A larger union cannot travel back in the same bounded exchange.
      if (accounts.size > 128) throw invalid();
      guard();
      if ((result.updated || result.added || result.desktop) && !await persist([...accounts.values()], guard)) throw unavailable();
      return result;
    });
  }
  async function syncRoster(authorize) {
    return [...(await snapshot(authorize)).values()].map(profile).filter(Boolean);
  }
  return { syncAccounts, mergeAccounts, syncRoster };
}
