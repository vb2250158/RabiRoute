import { randomUUID } from 'node:crypto';
import { codexProxyStatuses } from './codex-authorization.mjs';

const expired = 'MODEL_SERVICE_LOGIN_EXPIRED';
const knownErrors = new Set([
  ...Object.keys(codexProxyStatuses),
  'MODEL_SERVICE_CODEX_CLI_UNAVAILABLE', 'MODEL_SERVICE_SUBSCRIPTION_ACCOUNT_MISMATCH',
  'MODEL_SERVICE_SUBSCRIPTION_MANAGEMENT_UNAVAILABLE', 'MODEL_SERVICE_SUBSCRIPTION_SIGNIN_REQUIRED',
  'MODEL_SERVICE_ACCESS_DENIED', 'MODEL_SERVICE_MANAGER_CHANGED', expired,
]);

// A browser must still be authorized when it claims the result. A detached
// login process can never add an account by itself, even after a late approval.
export function createSubscriptionLogin({ drivers, signal, lifetime = 600_000 }) {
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
  signal.addEventListener('abort', close, { once: true });

  async function start({ provider, accountId, mode }, guard, requestSignal) {
    if ([...attempts.values()].filter(attempt => !attempt.saved).length >= 4) throw Error('MODEL_SERVICE_LOGIN_BUSY');
    const id = randomUUID();
    const controller = new AbortController();
    const timer = setTimeout(() => dispose(id), lifetime);
    timer.unref?.();
    const entry = { controller, timer, provider, accountId, expiresAt: Date.now() + lifetime };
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
      if (provider === 'codex') options.mode = mode ?? 'browser';
      const { verificationUrl, userCode, completion } = await drivers[provider].start(options);
      completion.then(grant => {
        if (!controller.signal.aborted) entry.grant = grant;
      }, error => { entry.error = Object.hasOwn(codexProxyStatuses, error?.message) ? error.message : 'MODEL_SERVICE_LOGIN_FAILED'; });
      guard();
      if (controller.signal.aborted) throw Error(expired);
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
    if (!Object.hasOwn(drivers, body.provider)) throw Error('MODEL_SERVICE_LOGIN_INVALID');
    if (body.action === 'start') return start(body, guard, requestSignal);
    const id = body.loginId;
    const entry = attempts.get(id);
    if (!entry || entry.provider !== body.provider || entry.expiresAt <= Date.now()) throw Error(expired);
    if (entry.saved) return entry.saved;
    if (entry.saving) return entry.saving;
    if (body.action === 'cancel') {
      dispose(id);
      return { state: 'cancelled' };
    }
    if (entry.error) {
      dispose(id);
      throw Error(entry.error);
    }
    if (!entry.grant) return { state: 'waiting' };
    const authorize = () => {
      guard();
      if (entry.controller.signal.aborted || Date.now() >= entry.expiresAt) throw Error(expired);
    };
    entry.saving = (async () => {
      try {
        const { id: accountId, username } = await drivers[entry.provider].save(entry.grant, authorize, entry.accountId, entry.binding);
        entry.saved = { state: 'connected', accountId, username: username || null };
        clearTimeout(entry.timer);
        entry.timer = setTimeout(() => dispose(id), 60_000);
        entry.timer.unref?.();
        return entry.saved;
      } catch (error) {
        dispose(id);
        throw Error(knownErrors.has(error.message) ? error.message : 'MODEL_SERVICE_LOGIN_SAVE_FAILED');
      } finally {
        entry.grant = undefined;
        entry.controller.abort();
      }
    })();
    return entry.saving;
  }
  return { update, close };
}
