import { randomUUID } from 'node:crypto';
import { codexProxyStatuses } from './codex-authorization.mjs';
import { appleMailbox, checkAppleRequest, plainMailbox } from './codex-apple-login.mjs';
import { confirmAppleRelay, openAppleLogin } from './codex-apple-browser.mjs';

const expired = 'MODEL_SERVICE_LOGIN_EXPIRED';
const knownErrors = new Set([
  ...Object.keys(codexProxyStatuses),
  'MODEL_SERVICE_LOGIN_BROWSER_UNAVAILABLE', 'MODEL_SERVICE_SUBSCRIPTION_ACCOUNT_EXISTS',
  'MODEL_SERVICE_CODEX_CLI_UNAVAILABLE', 'MODEL_SERVICE_SUBSCRIPTION_ACCOUNT_MISMATCH',
  'MODEL_SERVICE_SUBSCRIPTION_MANAGEMENT_UNAVAILABLE', 'MODEL_SERVICE_SUBSCRIPTION_SIGNIN_REQUIRED',
  'MODEL_SERVICE_ACCESS_DENIED', 'MODEL_SERVICE_MANAGER_CHANGED', expired,
]);

// A browser must still be authorized when it claims the result. A detached
// login process can never add an account by itself, even after a late approval.
export function createSubscriptionLogin({ drivers, signal, lifetime = 600_000,
  openApple = openAppleLogin, confirmRelay = confirmAppleRelay }) {
  const attempts = new Map();
  function dispose(id) {
    const entry = attempts.get(id);
    if (!entry) return;
    attempts.delete(id);
    clearTimeout(entry.timer);
    entry.grant = undefined;
    entry.controller.abort();
  }
  function close() {
    for (const id of attempts.keys()) dispose(id);
  }
  function finish(id, entry, receipt, error) {
    if (attempts.get(id) !== entry) return;
    entry.result = receipt;
    entry.error = error;
    entry.expected = entry.grant = undefined;
    entry.controller.abort();
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => dispose(id), 60_000);
    entry.timer.unref?.();
  }
  signal.addEventListener('abort', close, { once: true });

  async function start({ provider, accountId, mode, email }, guard, requestSignal) {
    const pending = [...attempts.values()].filter(attempt => !attempt.result && !attempt.error);
    const expected = mode === 'apple' ? plainMailbox(email) : undefined;
    // A manual sign-in keeps its own callback and must not wait for an
    // unattended Apple confirmation. Never start Apple over a manual sign-in.
    if (pending.length >= 4 || (expected && pending.some(attempt => attempt.provider === 'codex'))) {
      throw Error('MODEL_SERVICE_LOGIN_BUSY');
    }
    const id = randomUUID();
    const controller = new AbortController();
    const timer = setTimeout(() => dispose(id), lifetime);
    timer.unref?.();
    const entry = { controller, timer, provider, accountId, expected, expiresAt: Date.now() + lifetime };
    attempts.set(id, entry);
    const cancel = () => dispose(id);
    requestSignal?.addEventListener('abort', cancel, { once: true });
    try {
      if (accountId && drivers[provider].prepare) {
        entry.binding = await drivers[provider].prepare(accountId);
        guard();
        if (controller.signal.aborted) throw Error(expired);
      }
      const options = { signal: controller.signal };
      if (provider === 'codex') options.mode = expected ? 'browser' : mode ?? 'browser';
      const { verificationUrl, userCode, completion } = await drivers[provider].start(options);
      completion.then(grant => {
        if (!controller.signal.aborted) entry.grant = grant;
      }, error => { entry.error = Object.hasOwn(codexProxyStatuses, error?.message) ? error.message : 'MODEL_SERVICE_LOGIN_FAILED'; });
      guard();
      if (controller.signal.aborted) throw Error(expired);
      if (expected) {
        await openApple(verificationUrl, controller.signal);
        guard();
        if (controller.signal.aborted) throw Error(expired);
        return { state: 'waiting', step: 'chooseApple', loginId: id, expiresAt: entry.expiresAt };
      }
      return { state: 'waiting', loginId: id, verificationUrl, ...(userCode && { userCode }), expiresAt: entry.expiresAt };
    } catch (error) {
      dispose(id);
      throw Error(knownErrors.has(error.message) ? error.message : 'MODEL_SERVICE_LOGIN_FAILED');
    } finally {
      requestSignal?.removeEventListener('abort', cancel);
    }
  }

  async function update(body, guard, requestSignal) {
    guard();
    signal.throwIfAborted();
    checkAppleRequest(body);
    if (!Object.hasOwn(drivers, body.provider)) throw Error('MODEL_SERVICE_LOGIN_INVALID');
    if (body.action === 'start') return start(body, guard, requestSignal);
    const id = body.loginId;
    const entry = attempts.get(id);
    if (!entry || entry.provider !== body.provider || entry.expiresAt <= Date.now()) throw Error(expired);
    if (body.reopenConfirmation && !entry.review) throw Error('MODEL_SERVICE_LOGIN_INVALID');
    if (entry.result) return entry.result;
    if (entry.saving) return entry.saving;
    if (body.action === 'cancel') {
      dispose(id);
      return { state: 'cancelled' };
    }
    if (entry.error) {
      dispose(id);
      throw Error(entry.error);
    }
    if (!entry.grant) return { state: 'waiting', ...(entry.expected && { step: 'chooseApple' }) };
    if (entry.expected) {
      const actual = appleMailbox(entry.grant);
      if (!actual || (actual !== entry.expected && !actual.endsWith('@privaterelay.appleid.com'))) {
        dispose(id);
        throw Error('MODEL_SERVICE_SUBSCRIPTION_ACCOUNT_MISMATCH');
      }
      if (actual.endsWith('@privaterelay.appleid.com') && entry.review !== 'approved') {
        // Never keep a poll request open over a human approval. Only a
        // subsequent authorized poll can commit the reviewed login.
        if (entry.review === 'timeout' && !body.reopenConfirmation) {
          return { state: 'waiting', step: 'confirmationTimedOut', expiresAt: entry.expiresAt };
        }
        if (entry.review !== 'open') {
          entry.review = 'open';
          confirmRelay(entry.expected, actual, entry.controller.signal).then(approved => {
            if (approved === true) entry.review = 'approved';
            else if (approved === 'timeout') entry.review = 'timeout';
            else finish(id, entry, { state: 'cancelled' });
          }, () => finish(id, entry, undefined, 'MODEL_SERVICE_LOGIN_BROWSER_UNAVAILABLE'));
        }
        return { state: 'waiting', step: 'confirmRelay' };
      }
      entry.grant = { ...entry.grant, username: actual };
    }
    const authorize = () => {
      guard();
      if (entry.controller.signal.aborted || Date.now() >= entry.expiresAt) throw Error(expired);
    };
    entry.saving = (async () => {
      try {
        const { id: accountId, username } = await drivers[entry.provider].save(entry.grant, authorize, entry.accountId,
          entry.expected ? { addOnly: true } : entry.binding);
        const receipt = entry.expected ? { state: 'connected', accountId, relayConfirmed: entry.review === 'approved' }
          : { state: 'connected', accountId, username: username || null };
        finish(id, entry, receipt);
        return receipt;
      } catch (error) {
        dispose(id);
        throw Error(knownErrors.has(error.message) ? error.message : 'MODEL_SERVICE_LOGIN_SAVE_FAILED');
      }
    })();
    return entry.saving;
  }
  return { update, close };
}
