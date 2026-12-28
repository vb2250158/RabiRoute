import {createHash} from 'node:crypto';

// Older peers match on the saved name. Prefer a stable workspace member for
// acknowledgements between peers that both support credential-free profiles.
function matchKey(account) {
  const name = account.username?.trim().toLowerCase();
  if (name) return createHash('sha256').update(JSON.stringify([account.id,name])).digest('hex');
}

function memberKey(account) {
  if (!account.rosterMember) return matchKey(account);
  return createHash('sha256').update(JSON.stringify([account.id,account.accountId,account.rosterMember])).digest('hex');
}

// Extra fields on the wire cannot elevate an ordinary, access-only exchange.
function withoutDesktop(row) {
  if (!row || row.desktop === undefined) return row;
  const {desktop,...access} = row;
  return access;
}

export function createCodexSyncOwner(accounts, records, invalidate, writable, current) {
  async function roster(authorize) {
    const { accounts: rows } = await accounts.roster();
    authorize();
    current();
    return rows;
  }
  return {
    async codexPelicanHistory(input, authorize) {
      const ids = (await roster(authorize)).map(a => a.id);
      if (input) {
        writable();
        const allowed = input.ids ? ids.filter(id => input.ids.includes(id)) : ids;
        records.saveHistory(input.rows, allowed, authorize, input.mode);
      }
      return {rows:records.history(ids),clearedThrough:records.clearedThrough(ids)};
    },
    async codexSyncSnapshot(authorize, includeDesktop = false) {
      writable();
      const rows = await roster(authorize);
      const stats = {};
      const identities = [];
      const result = await accounts.syncAccounts(rows.map(a => a.id), authorize, stats, identities, includeDesktop);
      authorize();
      const verified = includeDesktop ? result : result.map(withoutDesktop);
      // Older peers ignore the separate recovery list and keep their existing
      // rule of importing only accounts with usable quota.
      const grants = verified.filter(row => !row.depleted);
      const depleted = verified.filter(row => row.depleted);
      const offered = new Set(verified.map(row => row.id));
      const profiles = identities.filter(row => !offered.has(row.id)).map(withoutDesktop);
      return {grants,depleted,profiles,keys:identities.map(matchKey).filter(Boolean),stats:{...stats,live:grants.length}};
    },
    async codexSyncAccept(packet, authorize, sending, includeDesktop = false) {
      if (!Array.isArray(packet?.keys) || packet.keys.length > 128 ||
          !packet.keys.every(key => typeof key === 'string' && /^[0-9a-f]{64}$/.test(key))) {
        throw Error('MODEL_SERVICE_SYNC_UNAVAILABLE');
      }
      const guard = () => { authorize(); writable(); };
      guard();
      const {grants,depleted = [],profiles = []} = packet;
      if (!Array.isArray(grants) || !Array.isArray(depleted) || !Array.isArray(profiles) ||
          grants.length + depleted.length + profiles.length > 128 ||
          depleted.some(row => row?.depleted !== true)) throw Error('MODEL_SERVICE_SYNC_UNAVAILABLE');
      const incoming = grants.concat(depleted);
      const {ids,added,updated,skipped,desktop = 0} = await accounts.mergeAccounts(
        includeDesktop ? incoming : incoming.map(withoutDesktop), guard, profiles.map(withoutDesktop), includeDesktop);
      if (added || updated || desktop) invalidate();
      const keys = new Set(packet.keys);
      const offered = new Set([...incoming,...profiles].map(row => row.id));
      // Both upgraded peers exchange complete rosters. Include the initiator's
      // unique records on apply, where the peer will check each imported ID.
      const key = packet.profiles ? memberKey : matchKey;
      const outgoing = new Set(sending && packet.profiles
        ? [...sending.grants,...sending.depleted,...sending.profiles].map(row => row.id) : []);
      const merged = await accounts.syncRoster(guard);
      guard();
      current();
      const accepted = merged.filter(row => offered.has(row.id)
        ? ids[row.id] === row.id : outgoing.has(row.id) || keys.has(key(row)));
      // Acknowledge newly accepted peer identities in this same exchange so
      // the peer can return their notes and test results in the finish step.
      return {allowed:accepted.map(row => row.id),keys:accepted.map(key).filter(Boolean),
        counts:{added,updated,skipped,...(includeDesktop && {desktop})}};
    },
    async codexSyncRecords(allowed, incoming, authorize) {
      const guard = () => { authorize(); writable(); };
      const ids = (await roster(guard)).map(row => row.id).filter(id => allowed.includes(id));
      if (incoming === undefined) return {rows:records.read(ids)};
      if (!Array.isArray(incoming) || incoming.length > 128) throw Error('MODEL_SERVICE_SYNC_UNAVAILABLE');
      const counts = records.merge(incoming.filter(row => ids.includes(row?.id)), ids, guard);
      if (counts.confirmed) invalidate();
      return {rows:records.read(ids),counts};
    },
  };
}
