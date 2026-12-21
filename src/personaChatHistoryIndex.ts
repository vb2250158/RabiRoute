import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import type { PersonaChatReply } from './shared/personaChatHistory.js';
import { personaHistoryTaskReferences, type PersonaHistoryTaskPage } from './shared/personaChatHistory.js';
import { chatHistoryCategory, type ChatHistoryCategory } from './shared/personaHistoryChannels.js';

export type HistoryIndexRow = { id: string; start: number; end: number; valid: number; textHash: string };
type Checkpoint = { size: number; mtimeMs: number; ctimeMs: number; dev: number; ino: number; invalid: number; identityUnknown: number; projectionVersion?: number; completeEnd?: number; incompleteTail?: boolean; oversizedTail?: boolean; boundaryHash?: string };
const queues = new Map<string, Promise<unknown>>();
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

/** Disposable offset and task projections; the JSONL ledger remains authoritative. */
export async function withPersonaHistoryIndex<T>(file: string, parse: (line: string) => PersonaChatReply,
  action: (index: PersonaHistoryIndex) => Promise<T>): Promise<T> {
  const previous = queues.get(file) ?? Promise.resolve();
  const task = previous.catch(() => undefined).then(async () => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    let index: PersonaHistoryIndex;
    try { index = new PersonaHistoryIndex(file, parse); }
    catch (error) {
      // Only the disposable projection is rebuilt. Permission/I/O failures retain their cause.
      if (![11, 26].includes(Number((error as {errcode?: number}).errcode))) throw error;
      await fs.unlink(file + '.index.sqlite');
      index = new PersonaHistoryIndex(file, parse);
    }
    try { await index.prepare(); return await action(index); }
    finally { index.close(); }
  });
  queues.set(file, task);
  try { return await task; } finally { if (queues.get(file) === task) queues.delete(file); }
}

export class PersonaHistoryIndex {
  private readonly db: DatabaseSync;
  private readonly insertStatements = new Map<string, ReturnType<DatabaseSync["prepare"]>>();
  private checkpoint: Checkpoint = { size: 0, mtimeMs: 0, ctimeMs: 0, dev: 0, ino: 0, invalid: 0, identityUnknown: 0 };
  constructor(private readonly file: string, private readonly parse: (line: string) => PersonaChatReply) {
    this.db = new DatabaseSync(file + '.index.sqlite');
    try {
      // One schema transaction avoids flushing the journal once for every
      // table and index on a cold search. Closing on failure rolls it back.
      this.db.exec(`PRAGMA cache_size=-2048; BEGIN;
        CREATE TABLE IF NOT EXISTS history (id TEXT PRIMARY KEY, start INTEGER, end INTEGER, valid INTEGER, textHash TEXT);
        CREATE INDEX IF NOT EXISTS history_position ON history(start); CREATE TABLE IF NOT EXISTS checkpoint (value TEXT);`);
      if (!this.db.prepare('PRAGMA table_info(history)').all().some(row => row.name === 'category')) {
        this.db.exec('ALTER TABLE history ADD COLUMN category TEXT; DELETE FROM checkpoint;');
      }
      if (!this.db.prepare('PRAGMA table_info(history)').all().some(row => row.name === 'summary')) {
        this.db.exec('ALTER TABLE history ADD COLUMN summary TEXT; DELETE FROM checkpoint;');
      }
      this.db.exec(`CREATE TABLE IF NOT EXISTS task_refs (taskKey TEXT, recordId TEXT, start INTEGER, descriptor TEXT, PRIMARY KEY(taskKey,recordId));
        CREATE TABLE IF NOT EXISTS history_alias (identifier TEXT, recordId TEXT, start INTEGER, PRIMARY KEY(identifier,recordId));
        CREATE INDEX IF NOT EXISTS history_alias_position ON history_alias(identifier,start DESC);
        CREATE INDEX IF NOT EXISTS task_refs_record ON task_refs(recordId); CREATE INDEX IF NOT EXISTS task_refs_position ON task_refs(taskKey,start);
        CREATE TABLE IF NOT EXISTS task_summary (category TEXT, taskKey TEXT, latest INTEGER, descriptor TEXT, PRIMARY KEY(category,taskKey));
        CREATE INDEX IF NOT EXISTS task_summary_page ON task_summary(category,latest DESC,taskKey);
        CREATE TABLE IF NOT EXISTS task_peer_summary (category TEXT, peerKey TEXT, taskKey TEXT, latest INTEGER, descriptor TEXT, PRIMARY KEY(category,peerKey,taskKey));
        CREATE INDEX IF NOT EXISTS task_peer_summary_page ON task_peer_summary(category,peerKey,latest DESC,taskKey);
        COMMIT;`);
    } catch (error) { this.db.close(); throw error; }
  }
  close() { this.db.close(); }
  get invalidRecords() { return this.checkpoint.invalid; }
  get size() { return this.checkpoint.size; }
  get appendSeparator(): '' | '\n' { return this.checkpoint.incompleteTail || this.checkpoint.oversizedTail ? '\n' : ''; }
  categories(): ChatHistoryCategory[] {
    return this.db.prepare('SELECT DISTINCT category FROM history WHERE valid=1 AND category IS NOT NULL').all().map(row => row.category as ChatHistoryCategory);
  }
  find(id: string): HistoryIndexRow | undefined { return this.db.prepare('SELECT * FROM history WHERE id=?').get(id) as HistoryIndexRow | undefined; }
  findByIdentifier(identifier: string, limit: number, before = Number.MAX_SAFE_INTEGER): HistoryIndexRow[] {
    return this.db.prepare(`SELECT h.* FROM history_alias a JOIN history h ON h.id=a.recordId
      WHERE a.identifier=? AND a.start<? AND h.valid=1 ORDER BY a.start DESC LIMIT ?`).all(identifier.toLowerCase(), before, limit) as HistoryIndexRow[];
  }
  get unknownIdentityRecords() { return this.checkpoint.identityUnknown; }
  private insertStatement(sql: string) {
    let statement = this.insertStatements.get(sql);
    if (!statement) { statement = this.db.prepare(sql); this.insertStatements.set(sql, statement); }
    return statement;
  }
  private insert(record: PersonaChatReply, start: number, end: number) {
    const inserted = this.insertStatement('INSERT OR IGNORE INTO history(id,start,end,valid,textHash,category,summary) VALUES (?,?,?,?,?,?,?)').run(record.id, start, end, 1, hash(record.text), chatHistoryCategory(record), JSON.stringify({...record,text:record.text.slice(0,2000),textTruncated:record.text.length>2000,historyCursor:start,historyEndCursor:end}));
    if (inserted.changes) {
      const identifiers = new Set([record.id, record.deliveryId, record.turnId, record.feedbackId,
        record.sessionId, record.targetSessionId, ...(record.deliveryAliases ?? [])].filter((id): id is string => typeof id === "string" && id.length > 0).map(id => id.toLowerCase()));
      for (const identifier of identifiers) {
        this.insertStatement('INSERT INTO history_alias VALUES (?,?,?)').run(identifier, record.id, start);
      }
      const tasks = personaHistoryTaskReferences(record);
      for (const task of tasks) {
        const descriptor = JSON.stringify(task);
        this.insertStatement('INSERT INTO task_refs VALUES (?,?,?,?)').run(task.key, record.id, start, descriptor);
        for (const category of ['', chatHistoryCategory(record)]) {
          this.insertStatement('INSERT INTO task_summary VALUES (?,?,?,?) ON CONFLICT(category,taskKey) DO UPDATE SET latest=excluded.latest,descriptor=excluded.descriptor WHERE excluded.latest>task_summary.latest')
            .run(category, task.key, start, descriptor);
          for (const peer of tasks) if (peer.key !== task.key) {
            this.insertStatement('INSERT INTO task_peer_summary VALUES (?,?,?,?,?) ON CONFLICT(category,peerKey,taskKey) DO UPDATE SET latest=excluded.latest,descriptor=excluded.descriptor WHERE excluded.latest>task_peer_summary.latest')
              .run(category, peer.key, task.key, start, descriptor);
          }
        }
      }
    }
  }

  private repairTaskDescriptor(taskKey: string, latest: number) {
    const row = this.db.prepare('SELECT h.* FROM history h JOIN task_refs r ON r.recordId=h.id WHERE r.taskKey=? AND h.start=? AND h.valid=1').get(taskKey, latest) as HistoryIndexRow | undefined;
    if (!row || !Number.isSafeInteger(row.start) || !Number.isSafeInteger(row.end) || row.start < 0 || row.end <= row.start || row.end > this.checkpoint.size) throw new Error('The task projection has no readable source row.');
    const handle = fsSync.openSync(this.file, 'r');
    let record: PersonaChatReply;
    try {
      const before = fsSync.fstatSync(handle);
      if (before.size !== this.checkpoint.size || before.mtimeMs !== this.checkpoint.mtimeMs || before.ctimeMs !== this.checkpoint.ctimeMs || before.dev !== this.checkpoint.dev || before.ino !== this.checkpoint.ino) throw new Error('The chat ledger changed during projection repair.');
      const bytes = Buffer.alloc(row.end - row.start);
      if (fsSync.readSync(handle, bytes, 0, bytes.length, row.start) !== bytes.length) throw new Error('The task source row is incomplete.');
      record = this.parse(bytes.toString('utf8'));
      const after = fsSync.fstatSync(handle);
      if (record.id !== row.id || hash(record.text) !== row.textHash || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs || before.ino !== after.ino) throw new Error('The chat ledger changed during projection repair.');
    } finally { fsSync.closeSync(handle); }
    const task = personaHistoryTaskReferences(record).find(value => value.key === taskKey);
    if (!task) throw new Error('The task identity no longer matches its source row.');
    const descriptor = JSON.stringify(task);
    this.db.exec('SAVEPOINT task_descriptor_repair');
    try {
      this.db.prepare('UPDATE task_summary SET descriptor=? WHERE taskKey=? AND latest=?').run(descriptor, taskKey, latest);
      this.db.prepare('UPDATE task_peer_summary SET descriptor=? WHERE taskKey=? AND latest=?').run(descriptor, taskKey, latest);
      this.db.prepare('UPDATE task_refs SET descriptor=? WHERE taskKey=? AND recordId=?').run(descriptor, taskKey, row.id);
      this.db.exec('RELEASE task_descriptor_repair');
    } catch (error) { this.db.exec('ROLLBACK TO task_descriptor_repair; RELEASE task_descriptor_repair'); throw error; }
    return JSON.parse(descriptor);
  }

  tasks(options: { category?: ChatHistoryCategory; cursor?: string; query?: string; peerOf?: string; limit?: number }): PersonaHistoryTaskPage & { partial?: boolean; projectionIssues?: Array<{ taskKey: string; message: string }> } {
    type RepairCursor = { start: number; key: string; failedTaskKey?: string };
    let pageCursor: { start: number; key: string; scope: string; repair?: RepairCursor } | undefined;
    const args: (string|number)[] = [options.category ?? ''], conditions = ['category=?'];
    const table = options.peerOf ? 'task_peer_summary' : 'task_summary';
    if (options.peerOf) { conditions.push('peerKey=?'); args.push(options.peerOf); }
    if (options.cursor) {
      try { pageCursor=JSON.parse(Buffer.from(options.cursor,'base64url').toString()); } catch { throw new Error('Invalid task list cursor.'); }
      if (!pageCursor || !Number.isSafeInteger(pageCursor.start) || typeof pageCursor.key!=='string' || pageCursor.scope!==JSON.stringify([options.category,options.peerOf,options.query])) throw new Error('Invalid task list cursor.');
      if (pageCursor.repair && (!Number.isSafeInteger(pageCursor.repair.start) || pageCursor.repair.start < 0 || typeof pageCursor.repair.key !== 'string'
        || pageCursor.repair.failedTaskKey !== undefined && typeof pageCursor.repair.failedTaskKey !== 'string')) throw new Error('Invalid task repair cursor.');
      conditions.push('(latest<? OR (latest=? AND taskKey>?))'); args.push(pageCursor.start,pageCursor.start,pageCursor.key);
    }
    const limit=options.limit??50;
    const issues: Array<{ taskKey: string; message: string }> = [];
    let repairCursor = pageCursor?.repair;
    const encodeCursor = (start: number, key: string) => Buffer.from(JSON.stringify({
      start, key, scope: JSON.stringify([options.category, options.peerOf, options.query]),
      ...(repairCursor ? { repair: repairCursor } : {})
    })).toString('base64url');
    // A title search historically matches older recorded names as well as the
    // latest one. Keep that exact scope instead of searching only new summaries.
    let rows;
    if (options.query) {
      const searchArgs: (string | number)[] = [], searchConditions = ['h.valid=1'];
      if (options.category) { searchConditions.push('h.category=?'); searchArgs.push(options.category); }
      if (options.peerOf) { searchConditions.push('r.taskKey<>? AND EXISTS (SELECT 1 FROM task_refs peer WHERE peer.recordId=r.recordId AND peer.taskKey=?)'); searchArgs.push(options.peerOf, options.peerOf); }
      const scopeConditions = [...searchConditions];
      const scopeArgs = [...searchArgs];
      const titleCondition = "instr(lower(json_extract(r.descriptor,'$.title')),lower(?))>0";
      searchConditions.push(titleCondition);
      searchArgs.push(options.query);
      let having = '';
      if (pageCursor) {
        having = 'HAVING MAX(r.start)<? OR (MAX(r.start)=? AND r.taskKey>?)'; searchArgs.push(pageCursor.start, pageCursor.start, pageCursor.key);
      }
      const readMatches = (conditions: string[]) => this.db.prepare(
        'SELECT r.taskKey,r.descriptor,MAX(r.start) AS latest '
        + 'FROM task_refs r JOIN history h ON h.id=r.recordId WHERE '
        + conditions.join(' AND ') + ' GROUP BY r.taskKey ' + having
        + ' ORDER BY latest DESC,r.taskKey LIMIT ?'
      ).all(...searchArgs, limit + 1);
      try {
        rows = readMatches(searchConditions);
      } catch (error) {
        if ((error as { code?: string }).code !== 'ERR_SQLITE_ERROR'
          || !/malformed JSON/.test((error as Error).message)) throw error;
        // Repair only damaged descriptors in this query's existing scope. One
        // bounded page of point repairs keeps a damaged cache from causing an
        // unbounded rebuild during a read.
        const repairConditions = [...scopeConditions, 'NOT json_valid(r.descriptor)'];
        const repairArgs = [...scopeArgs];
        if (repairCursor) {
          repairConditions.push('(h.start<? OR (h.start=? AND r.taskKey>?))');
          repairArgs.push(repairCursor.start, repairCursor.start, repairCursor.key);
        }
        const damaged = this.db.prepare(
          'SELECT r.taskKey,h.start AS latest '
          + 'FROM task_refs r JOIN history h ON h.id=r.recordId WHERE '
          + repairConditions.join(' AND ')
          + ' ORDER BY h.start DESC,r.taskKey LIMIT ?'
        ).all(...repairArgs, limit + 1);
        const repairPage = damaged.slice(0, limit);
        let failedTaskKey = repairCursor?.failedTaskKey;
        for (const row of repairPage) {
          try {
            this.repairTaskDescriptor(String(row.taskKey), Number(row.latest));
          } catch (cause) {
            failedTaskKey ??= String(row.taskKey);
            issues.push({
              taskKey: String(row.taskKey),
              message: cause instanceof Error ? cause.message : String(cause)
            });
          }
        }
        const lastRepair = repairPage.at(-1);
        if (lastRepair) repairCursor = { start: Number(lastRepair.latest), key: String(lastRepair.taskKey), ...(failedTaskKey ? { failedTaskKey } : {}) };
        if (failedTaskKey && !issues.some(issue => issue.taskKey === failedTaskKey)) {
          issues.push({ taskKey: failedTaskKey, message: 'A task projection from an earlier repair page remains unreadable.' });
        }
        if (damaged.length > limit) {
          issues.push({
            taskKey: String(damaged[limit].taskKey),
            message: 'Additional task projections require a repair page. Continue the same search with nextCursor.'
          });
          // Keep the main result boundary unchanged until its title projection
          // has been inspected. Later repairs must not insert matches ahead of
          // a result page that was already returned.
          return {
            items: [], nextCursor: encodeCursor(pageCursor?.start ?? Number.MAX_SAFE_INTEGER, pageCursor?.key ?? ''),
            invalidRecords: this.invalidRecords, partial: true, projectionIssues: issues
          };
        }
        const safeTitle = "instr(lower(CASE WHEN json_valid(r.descriptor) THEN json_extract(r.descriptor,'$.title') END),lower(?))>0";
        rows = readMatches([...scopeConditions, safeTitle]);
      }
    } else rows=this.db.prepare('SELECT taskKey,descriptor,latest FROM '+table+' WHERE '+conditions.join(' AND ')+' ORDER BY latest DESC,taskKey LIMIT ?').all(...args,limit+1);
    const page=rows.slice(0,limit),last=page.at(-1);
    const items = page.flatMap(row => {
      try {
        const task = JSON.parse(String(row.descriptor));
        if (!task || typeof task !== 'object' || Array.isArray(task) || task.key !== String(row.taskKey)) throw new SyntaxError('The task projection identity is invalid.');
        return [task];
      }
      catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        try { return [this.repairTaskDescriptor(String(row.taskKey), Number(row.latest))]; }
        catch (cause) { issues.push({ taskKey: String(row.taskKey), message: cause instanceof Error ? cause.message : String(cause) }); return []; }
      }
    });
    return {items,nextCursor:rows.length>limit&&last?encodeCursor(Number(last.latest),String(last.taskKey)):null,invalidRecords:this.invalidRecords,...(issues.length?{partial:true,projectionIssues:issues}:{})};
  }
  taskHistory(taskKey:string, category:ChatHistoryCategory|undefined,cursor:number|undefined,limit:number,newer:boolean) {
    const args:(string|number)[]=[taskKey],conditions=['r.taskKey=?','h.valid=1'];
    if(category){conditions.push('h.category=?');args.push(category);}
    if(cursor!==undefined){conditions.push(newer?'h.start>=?':'h.start<?');args.push(cursor);}
    return this.db.prepare(`SELECT h.* FROM history h JOIN task_refs r ON r.recordId=h.id WHERE ${conditions.join(' AND ')} ORDER BY h.start ${newer?'ASC':'DESC'} LIMIT ?`).all(...args,limit+1) as (HistoryIndexRow&{summary:string})[];
  }

  private saveCheckpoint() {
    this.db.prepare('DELETE FROM checkpoint').run();
    this.db.prepare('INSERT INTO checkpoint VALUES (?)').run(JSON.stringify(this.checkpoint));
  }
  private async boundaryHash(size: number): Promise<string> {
    if (!size) return hash('');
    const input = await fs.open(this.file, 'r');
    try {
      const bytes = Buffer.alloc(Math.min(4096, size));
      const { bytesRead } = await input.read(bytes, 0, bytes.length, size - bytes.length);
      if (bytesRead !== bytes.length) throw new Error('Chat history changed while checking its append boundary.');
      return createHash('sha256').update(bytes).digest('hex');
    } finally { await input.close(); }
  }
  async prepare() {
    const info = await fs.stat(this.file).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    const saved = this.db.prepare('SELECT value FROM checkpoint').get();
    if (saved) this.checkpoint = JSON.parse(String(saved.value));
    const previous = this.checkpoint;
    const currentProjection = previous.projectionVersion === 3 && Number.isSafeInteger(previous.completeEnd)
      && Number.isFinite(previous.ctimeMs) && Number.isFinite(previous.dev);
    if (saved && currentProjection && (info ? previous.size === info.size && previous.mtimeMs === info.mtimeMs
      && previous.ctimeMs === info.ctimeMs && previous.dev === info.dev && previous.ino === info.ino
      : previous.size === 0)) return;
    // The source owner appends JSONL. An external append consumes only its new
    // suffix; replacement, truncation or a changed old tail rebuilds this cache.
    const incremental = Boolean(saved && currentProjection && info && info.size > previous.size
      && info.dev === previous.dev && info.ino === previous.ino && previous.boundaryHash
      && previous.boundaryHash === await this.boundaryHash(previous.size));
    this.db.exec('BEGIN');
    try {
      if (!incremental) this.db.exec('DELETE FROM history; DELETE FROM history_alias; DELETE FROM task_refs; DELETE FROM task_summary; DELETE FROM task_peer_summary;');
      this.checkpoint = {
        size: info?.size ?? 0, mtimeMs: info?.mtimeMs ?? 0, ctimeMs: info?.ctimeMs ?? 0, dev: info?.dev ?? 0, ino: info?.ino ?? 0,
        invalid: incremental ? previous.invalid - Number(Boolean(previous.incompleteTail)) : 0,
        identityUnknown: incremental ? previous.identityUnknown - Number(Boolean(previous.incompleteTail)) : 0, projectionVersion: 3, completeEnd: 0
      };
      if (info) {
        const input = await fs.open(this.file, 'r');
        try {
          const start = incremental ? previous.completeEnd! : 0;
          let pending = Buffer.alloc(0), offset = start, position = start, rows = 0, discardOversized = incremental && Boolean(previous.oversizedTail);
          while (position < info.size) {
            const chunk = Buffer.alloc(Math.min(65536, info.size - position));
            const { bytesRead } = await input.read(chunk, 0, chunk.length, position);
            if (!bytesRead) throw new Error('Chat history changed while rebuilding its index. Retry the read.');
            position += bytesRead;
            pending = Buffer.concat([pending, chunk.subarray(0, bytesRead)]);
            let newline: number;
            while ((newline = pending.indexOf(10)) >= 0) {
              const line = pending.subarray(0, newline).toString('utf8'), end = offset + newline + 1;
              if (line.trim() && !discardOversized) {
                let record: PersonaChatReply | undefined;
                try { record = this.parse(line); }
                catch {
                  this.checkpoint.invalid++;
                  let identity: string | undefined;
                  try {
                    const partial = JSON.parse(line);
                    if (typeof partial?.id === 'string' && partial.id) identity = partial.id;
                  } catch { /* Keep unreadable identities as a local index diagnostic. */ }
                  if (identity) this.db.prepare('INSERT OR IGNORE INTO history(id,start,end,valid,textHash) VALUES (?,?,?,?,?)').run(identity, offset, end, 0, '');
                  else this.checkpoint.identityUnknown++;
                }
                if (record) this.insert(record, offset, end);
              }
              pending = pending.subarray(newline + 1); offset = end; discardOversized = false;
              if (++rows % 256 === 0) await new Promise<void>(resolve => setImmediate(resolve));
            }
            if (pending.length > 1024 * 1024) {
              if (!discardOversized) { this.checkpoint.invalid++; this.checkpoint.identityUnknown++; }
              discardOversized = true; offset += pending.length; pending = Buffer.alloc(0);
            }
          }
          this.checkpoint.incompleteTail = Boolean(pending.length && !discardOversized);
          if (this.checkpoint.incompleteTail) { this.checkpoint.invalid++; this.checkpoint.identityUnknown++; }
          this.checkpoint.oversizedTail = discardOversized;
          this.checkpoint.completeEnd = discardOversized ? info.size : offset;
          this.checkpoint.boundaryHash = await this.boundaryHash(info.size);
          const after = await input.stat();
          if (after.size !== info.size || after.mtimeMs !== info.mtimeMs || after.ctimeMs !== info.ctimeMs || after.dev !== info.dev || after.ino !== info.ino) throw new Error('Chat history changed while rebuilding its index. Retry the read.');
        } finally { await input.close(); }
      } else { this.checkpoint.boundaryHash = hash(''); }
      this.saveCheckpoint(); this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  async read(row: HistoryIndexRow): Promise<PersonaChatReply> {
    const input = await fs.open(this.file, 'r');
    try {
      const buffer = Buffer.alloc(row.end - row.start);
      const { bytesRead } = await input.read(buffer, 0, buffer.length, row.start);
      if (bytesRead !== buffer.length) throw new Error('Chat history changed; refresh this reply.');
      const record = this.parse(buffer.toString('utf8'));
      if (record.id !== row.id || hash(record.text) !== row.textHash) throw new Error('Chat history changed; refresh this reply.');
      return record;
    } finally { await input.close(); }
  }
  async appended(records: readonly PersonaChatReply[], start: number) {
    const info = await fs.stat(this.file);
    this.db.exec('BEGIN');
    try {
      let offset = start;
      for (const record of records) {
        const end = offset + Buffer.byteLength(JSON.stringify(record) + '\n');
        this.insert(record, offset, end); offset = end;
      }
      if (offset !== info.size) throw new Error('Chat history changed while recording its index.');
      this.checkpoint = { ...this.checkpoint, size: info.size, mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs, dev: info.dev, ino: info.ino,
        projectionVersion: 3, completeEnd: info.size, incompleteTail: false, oversizedTail: false, boundaryHash: await this.boundaryHash(info.size) };
      this.saveCheckpoint(); this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
}
