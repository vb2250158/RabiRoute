import { createHash } from 'node:crypto';
import { validateApiRequest } from '../packages/rabi-api-contract/request.mjs';

const fail = code => { throw Object.assign(new Error(code), { code }); };
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const legacyLedgerLimit = 2048;
/** One connection credential grants public API transport. Persona is context, never a permission filter.
 * Ledger adapter must synchronously commit before dispatch; uncertain writes are never replayed.
 */
export function createDeviceApiService({ load, save, loadOverflow, saveOverflow, dispatch }) {
  const active = new Map();
  const scopeKey = identity => digest([identity.appId, identity.bindingId]);
  function identityCheck(identity) {
    if (!identity || !identity.appId || !identity.bindingId || !identity.targetDeviceId) fail('API_CONNECTION_REQUIRED');
  }
  function ledger(scope) {
    const rows = load(scope) || [];
    if (!Array.isArray(rows) || rows.length > legacyLedgerLimit) fail('API_LEDGER_INVALID');
    return rows;
  }
  function findReceipt(scope, rows, id) {
    const existing = rows.find(row => row.id === id);
    if (existing || rows.length < legacyLedgerLimit) return existing;
    const overflow = loadOverflow(scope, id);
    if (overflow != null && overflow.id !== id) fail('API_LEDGER_INVALID');
    return overflow;
  }
  async function request(identity, input, validationOptions) {
    identityCheck(identity);
    const validated = validateApiRequest(input, validationOptions);
    const { mutation, ...packet } = validated;
    if (!mutation) return dispatch(identity, packet, false);
    const fingerprint = digest([identity.targetDeviceId, packet]);
    const scope = scopeKey(identity), key = scope + ':' + packet.operationId;
    const rows = ledger(scope);
    const old = findReceipt(scope, rows, packet.operationId);
    if (old) {
      if (old.fingerprint !== fingerprint) fail('API_OPERATION_CONFLICT');
      if (active.has(key)) return active.get(key);
      // Persistence stores status only; read the original resource/receipt for the actual result.
      return { structuredContent: { ok: false, uncertain: true, code: 'API_READBACK_REQUIRED', operationId: old.id, state: old.state } };
    }
    const pending = { id: packet.operationId, fingerprint, state: 'pending' };
    // Keeping the legacy file full also fences new writes if the Relay binary is rolled back.
    const overflow = rows.length === legacyLedgerLimit;
    if (overflow) saveOverflow(scope, pending.id, pending);
    else save(scope, [...rows, pending]);
    const running = Promise.resolve().then(() => dispatch(identity, packet, true)).then(result => {
      const state = result?.structuredContent?.ok === true && !result.structuredContent.uncertain ? 'completed' : 'uncertain';
      if (overflow) saveOverflow(scope, pending.id, { ...pending, state });
      else save(scope, ledger(scope).map(row => row.id === pending.id ? { ...row, state } : row));
      return result;
    }).catch(() => ({ structuredContent: { ok: false, uncertain: true, code: 'API_OUTCOME_UNCERTAIN', operationId: packet.operationId } })).finally(() => active.delete(key));
    active.set(key, running);
    return running;
  }
  return {
    request,
    receipt(identity, operationId) {
      identityCheck(identity);
      const scope = scopeKey(identity);
      const row = findReceipt(scope, ledger(scope), operationId);
      return row ? { operationId: row.id, state: row.state } : null;
    }
  };
}
