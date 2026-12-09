import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const metrics = ['inputTokens', 'outputTokens', 'cachedTokens', 'credits', 'audioSeconds'];
const sources = ['api', 'workbench', 'voice', 'model-library'];
const label = value => typeof value === 'string' ? value.replace(/[\r\n\t]/g, ' ').slice(0, 256) : '';

export function createModelCallHistory(stateRoot, onError = () => {}) {
  const file = path.join(stateRoot, 'data', 'model-services', 'call-history.sqlite');
  let db;
  function database(write) {
    if (db) return db;
    if (!write && !existsSync(file)) return;
    if (write) mkdirSync(path.dirname(file), { recursive: true });
    const candidate = new DatabaseSync(file, { timeout: 150 });
    try {
      candidate.exec(`CREATE TABLE IF NOT EXISTS model_calls (
        id TEXT PRIMARY KEY, source TEXT NOT NULL, startedAt TEXT NOT NULL,
        status TEXT NOT NULL, finishedAt TEXT, detail TEXT NOT NULL, usage TEXT, ownerPid INTEGER NOT NULL
      ); CREATE INDEX IF NOT EXISTS model_calls_time ON model_calls(startedAt DESC, id DESC);
      CREATE INDEX IF NOT EXISTS model_calls_source ON model_calls(source, startedAt DESC, id DESC);`);
      db = candidate;
      return db;
    } catch (error) {
      candidate.close();
      throw error;
    }
  }

  function start(fields, { id = randomUUID(), startedAt = new Date().toISOString() } = {}) {
    const detail = Object.fromEntries(['model', 'provider', 'connection', 'device', 'caller', 'kind', 'reference', 'channel'].map(key => [key, label(fields[key])]));
    if (fields.source === 'api' && fields.callerIp) detail.callerIp = fields.callerIp;
    try {
      if (!sources.includes(fields.source)) throw new Error('Invalid model call source');
      database(true).prepare('INSERT OR IGNORE INTO model_calls VALUES (?, ?, ?, ?, NULL, ?, NULL, ?)')
        .run(id, fields.source, startedAt, 'running', JSON.stringify(detail), process.pid);
    } catch (error) { onError(error); }
    return (status, sample = {}) => {
      const usage = Object.fromEntries(metrics.filter(key => Number.isFinite(sample[key]) && sample[key] >= 0).map(key => [key, sample[key]]));
      try {
        database(true).prepare('UPDATE model_calls SET status=?, finishedAt=?, usage=? WHERE id=? AND status=\'running\'')
          .run(status, new Date().toISOString(), JSON.stringify(usage), id);
      } catch (error) { onError(error); }
    };
  }

  return {
    start,
    async track(fields, operation, { id, signal, usage } = {}) {
      const finish = start(fields, { id });
      try {
        const result = await operation();
        finish('succeeded', usage?.(result));
        return result;
      } catch (error) {
        finish(signal?.aborted || error?.name === 'AbortError' ? 'cancelled' : 'failed', usage?.());
        throw error;
      }
    },
    list({ source, before, limit, id, kind, status, query }) {
      const connection = database(false);
      if (!connection) return [];
      const filter = [], args = [];
      if (source) { filter.push('source = ?'); args.push(source); }
      if (id) { filter.push('id = ?'); args.push(id); }
      if (kind) { filter.push("json_extract(detail, '$.kind') = ?"); args.push(kind); }
      if (status) {
        filter.push("CASE WHEN status = 'running' AND ownerPid != ? THEN 'uncertain' ELSE status END = ?");
        args.push(process.pid, status);
      }
      if (query) {
        filter.push(`instr(lower(concat_ws(' ', id, ${['model', 'provider', 'connection', 'device', 'caller', 'reference', 'channel']
          .map(field => `json_extract(detail, '$.${field}')`).join(', ')})), lower(?)) > 0`);
        args.push(query);
      }
      if (before) { filter.push('(startedAt, id) < (?, ?)'); args.push(...before); }
      const rows = connection.prepare(`SELECT * FROM model_calls ${filter.length ? 'WHERE ' + filter.join(' AND ') : ''}
        ORDER BY startedAt DESC, id DESC LIMIT ?`).all(...args, limit);
      return rows.map(({ detail, usage, ownerPid, ...row }) => {
        const { callerIp, ...summary } = JSON.parse(detail);
        return { ...row, ...summary, ...(id && callerIp ? { callerIp } : {}),
          status: row.status === 'running' && ownerPid !== process.pid ? 'uncertain' : row.status,
          usage: usage ? JSON.parse(usage) : {} };
      });
    },
    close() { db?.close(); db = undefined; }
  };
}
