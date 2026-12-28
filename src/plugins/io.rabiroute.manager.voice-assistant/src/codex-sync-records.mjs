import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mergeSyncNote, readSyncNote, writePrivateRecord } from './codex-account-note.mjs';
import { confirmedModels } from './codex-confirmed.mjs';

const prompt = '创建一个HTML，内容是SVG绘制一个鹈鹕骑自行车的 2D 动画，不要看本地任何文件';
const invalid = () => Error('MODEL_SERVICE_LLM_INPUT_INVALID');
const timestamp = value => Number.isSafeInteger(value) && value >= 0 && value <= 8640000000000000;
// Match the note API's JSON Schema maxLength (Unicode code points).
const validNote = note => timestamp(note?.updatedAt) && typeof note.markdown === 'string' &&
  note.markdown.length <= 16384 && note.markdown.isWellFormed() &&
  [...note.markdown].length <= 8192 && note.markdown.trim().length > 0;

function accounts(ids) {
  if (!Array.isArray(ids) && !(ids instanceof Set)) throw invalid();
  return new Set([...ids].filter(id => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id)));
}

// Match pelicanHistory.ts. Only source text travels. The UI resolves display
// names from its own roster and rebuilds the sandbox document locally.
function snapshot(row, account) {
  if (!row || row.account !== account || row.prompt !== prompt) return;
  const { model, service, start, end, effort, phase, text, reason, tools } = row;
  if (typeof model !== 'string' || !/^[a-zA-Z0-9._:/-]{1,128}$/.test(model) ||
      service !== 'codex-sub-' + createHash('sha256').update(account + '\0' + model).digest('hex').slice(0, 40) ||
      !timestamp(start) || !timestamp(end) || end < start ||
      !['low', 'medium', 'high', 'xhigh'].includes(effort) ||
      !['ready', 'recovered', 'error', 'stopped'].includes(phase) ||
      typeof text !== 'string' || text.length > 1024 * 1024 ||
      ((phase === 'ready' || phase === 'recovered') && !/<svg\b/i.test(text)) ||
      (reason !== undefined && (typeof reason !== 'string' || reason.length > 1024)) ||
      !Array.isArray(tools) || tools.length > 64) return;
  const calls = [];
  for (const tool of tools) {
    if (!Number.isSafeInteger(tool?.index) || tool.index < 0 ||
        typeof tool.name !== 'string' || !/^[a-zA-Z0-9_.:-]{1,96}$/.test(tool.name) ||
        !['started', 'completed', 'failed', 'reported'].includes(tool.state)) return;
    calls.push({ index: tool.index, name: tool.name, state: tool.state });
  }
  return {
    account, service, start, end, phase, text, model, effort, prompt,
    ...(reason !== undefined && { reason }), tools: calls,
  };
}

// Synchronous compare and atomic replace in the owning Manager turn. One
// bounded file per account keeps unrelated test output out of every merge.
export function createCodexSyncRecords(directory) {
  const models = confirmedModels(directory);
  const file = id => join(directory, 'codex-pelican-v1-' + id + '.json');

  function load(id) {
    let data;
    try { data = JSON.parse(readFileSync(file(id), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
    const clearedAt = timestamp(data.clearedAt) ? data.clearedAt : undefined;
    const latest = snapshot(data.latest, id);
    return { clearedAt, latest: latest && latest.end > (clearedAt ?? -1) ? latest : undefined };
  }

  function history(ids) {
    return [...accounts(ids)].map(id => load(id).latest).filter(Boolean);
  }

  // This local watermark is deliberately excluded from the peer payload.
  function clearedThrough(ids) {
    const result = {};
    for (const id of accounts(ids)) {
      const { clearedAt } = load(id);
      if (clearedAt !== undefined) result[id] = clearedAt;
    }
    return result;
  }

  function saveHistory(rows, allowedIds, authorize, mode = 'merge') {
    authorize();
    const allowed = accounts(allowedIds);
    if (!Array.isArray(rows) || !['merge', 'clear'].includes(mode) || (mode === 'clear' && rows.length)) throw invalid();
    const candidates = new Map();
    for (const row of rows) {
      if (!allowed.has(row?.account)) throw invalid();
      const item = snapshot(row, row.account);
      if (!item) throw invalid();
      if (item.end > (candidates.get(item.account)?.end ?? -1)) candidates.set(item.account, item);
    }
    let count = 0;
    for (const id of mode === 'clear' ? allowed : candidates.keys()) {
      const { clearedAt, latest } = load(id);
      const next = candidates.get(id);
      if (mode === 'clear') {
        // Mark even a missing server copy so a stale browser cannot restore it.
        authorize();
        writePrivateRecord(file(id), JSON.stringify({ clearedAt: Math.max(Date.now(), clearedAt ?? 0, latest?.end ?? 0) }));
        if (latest) count++;
      } else if (next.end > (latest?.end ?? clearedAt ?? -1)) {
        authorize();
        writePrivateRecord(file(id), JSON.stringify({ clearedAt, latest: next }));
        count++;
      }
    }
    return count;
  }

  function read(ids) {
    const allowed = accounts(ids);
    const evidence = models.snapshot(allowed);
    return [...allowed].map(id => {
      const note = readSyncNote(directory, id);
      const confirmed = evidence.get(id);
      const pelican = load(id).latest;
      return {
        id, ...(validNote(note) && { note }),
        ...(Object.keys(confirmed).length && { confirmed }), ...(pelican && { pelican }),
      };
    });
  }

  function merge(rows, allowedIds, authorize) {
    authorize();
    if (!Array.isArray(rows)) throw invalid();
    const allowed = accounts(allowedIds);
    const accepted = rows.filter(row => allowed.has(row?.id));
    const stats = { notes: 0, confirmed: 0, results: 0, conflicts: 0 };
    const results = [];
    for (const { id, note, pelican } of accepted) {
      if (validNote(note)) {
        const saved = mergeSyncNote(directory, id, note, authorize);
        if (saved) stats.notes++;
        if (saved?.conflict) stats.conflicts++;
      }
      const item = snapshot(pelican, id);
      if (item) results.push(item);
    }
    if (accepted.some(row => row.confirmed)) stats.confirmed = models.merge(accepted, authorize);
    if (results.length) stats.results = saveHistory(results, allowed, authorize);
    return stats;
  }

  return { read, merge, history, saveHistory, clearedThrough };
}
