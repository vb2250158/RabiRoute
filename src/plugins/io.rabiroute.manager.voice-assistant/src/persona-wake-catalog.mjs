import { normalizeWakeAliases } from '../../../../packages/desktop-voice-service/src/resident-wake.mjs';

function key(alias) {
  return alias.normalize('NFKC').replace(/\s+/gu, '').toLowerCase();
}

/** Shared aliases have no owner. Preserve unique aliases for each local persona. */
export function personaWakeCatalog(rows) {
  const candidates = new Map();
  for (const {personaId, aliases} of rows) {
    for (const alias of normalizeWakeAliases(aliases)) {
      const normalized = key(alias);
      const candidate = candidates.get(normalized);
      if (!candidate) candidates.set(normalized, { alias, personaId });
      else if (candidate.personaId !== personaId) candidates.set(normalized, { alias, personaId: undefined });
    }
  }
  const available = [...candidates.values()].filter(item => item.personaId);
  return {
    aliases: available.map(item => item.alias),
    conflicts: candidates.size - available.length,
    owner: alias => candidates.get(key(alias))?.personaId
  };
}
