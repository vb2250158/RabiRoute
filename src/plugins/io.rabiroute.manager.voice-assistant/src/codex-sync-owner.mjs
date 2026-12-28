import {createHash} from 'node:crypto';

// The same saved account may have a spent grant on both PCs. Keep its existing
// notes and evidence in sync, but never create a login from those records.
function matchKey(account) {
  const name = account.username?.trim().toLowerCase();
  if (name) return createHash('sha256').update(JSON.stringify([account.id,name])).digest('hex');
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
    async codexSyncSnapshot(authorize) {
      writable();
      const rows = await roster(authorize);
      const stats = {};
      const verified = await accounts.syncAccounts(rows.map(a => a.id), authorize, stats);
      authorize();
      // Older peers ignore the separate recovery list and keep their existing
      // rule of importing only accounts with usable quota.
      const grants = verified.filter(row => !row.depleted);
      const depleted = verified.filter(row => row.depleted);
      return {grants,depleted,keys:rows.map(matchKey).filter(Boolean),stats:{...stats,live:grants.length}};
    },
    async codexSyncAccept(packet, authorize) {
      if (!Array.isArray(packet?.keys) || packet.keys.length > 128 ||
          !packet.keys.every(key => typeof key === 'string' && /^[0-9a-f]{64}$/.test(key))) {
        throw Error('MODEL_SERVICE_SYNC_UNAVAILABLE');
      }
      const guard = () => { authorize(); writable(); };
      guard();
      const {grants,depleted = []} = packet;
      if (!Array.isArray(grants) || !Array.isArray(depleted) || grants.length + depleted.length > 128 ||
          depleted.some(row => row?.depleted !== true)) throw Error('MODEL_SERVICE_SYNC_UNAVAILABLE');
      const incoming = grants.concat(depleted);
      const {ids,added,updated,skipped} = await accounts.mergeAccounts(incoming, guard);
      if (added || updated) invalidate();
      const keys = new Set(packet.keys);
      const offered = new Set(incoming.map(grant => grant.id));
      const allowed = (await roster(guard)).filter(row => offered.has(row.id)
        ? ids[row.id] === row.id : keys.has(matchKey(row))).map(row => row.id);
      return {allowed,counts:{added,updated,skipped}};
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
