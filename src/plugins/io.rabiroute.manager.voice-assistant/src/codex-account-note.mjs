import { readFileSync, writeFileSync, renameSync, unlinkSync, statSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';

export function writePrivateRecord(file, content, updatedAt) {
  const temp = file + '.' + randomUUID();
  try {
    writeFileSync(temp, content, { flag: 'wx', mode: 0o600, flush: true });
    if (updatedAt !== undefined) utimesSync(temp, new Date(), new Date(updatedAt));
    renameSync(temp, file);
  } catch (err) {
    if (err.code !== 'EEXIST') {
      try { unlinkSync(temp); } catch { /* Preserve the original write failure. */ }
    }
    throw err;
  }
}

function noteFile(directory, id) {
  if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) throw Error('MODEL_SERVICE_SUBSCRIPTION_ACCOUNT_NOT_FOUND');
  return join(directory, 'codex-note-' + id + '.md');
}

const revision = value => createHash('sha256').update(value).digest('hex');

// One private file per account. Read/compare/rename in the owning Manager turn.
export function accountNote(directory, id, update) {
  const file = noteFile(directory, id);
  let current = { revision: '0', markdown: '' };
  let raw;
  try { raw = readFileSync(file, 'utf8'); }
  catch (err) { if (err.code !== 'ENOENT') throw err; }
  if (raw !== undefined) current = { revision:revision(raw), markdown:raw };
  if (!update) return current;
  if (current.revision !== update.revision) throw Error('MODEL_SERVICE_NOTE_CHANGED');
  const content = update.markdown;
  const next = { revision:revision(content), markdown:content };
  writePrivateRecord(file, content);
  return next;
}

// Keep the local editing API and revision checks independent of replication.
export function readSyncNote(directory, id) {
  const { markdown } = accountNote(directory, id);
  if (!markdown.trim()) return;
  return { markdown, updatedAt: Math.round(statSync(noteFile(directory, id)).mtimeMs) };
}

export function mergeSyncNote(directory, id, incoming, authorize) {
  const current = readSyncNote(directory, id);
  const conflict = !!current && current.markdown !== incoming.markdown;
  // Concurrent edits in the same millisecond converge in either direction.
  if (current && (current.updatedAt > incoming.updatedAt ||
      (current.updatedAt === incoming.updatedAt && current.markdown >= incoming.markdown))) return;
  authorize();
  const file = noteFile(directory, id);
  if (conflict) {
    // Stable name across retries. A failed backup must leave the editable note intact.
    const backup = file + '.' + current.updatedAt + '.' + revision(current.markdown) + '.bak';
    writePrivateRecord(backup, current.markdown, current.updatedAt);
  }
  writePrivateRecord(file, incoming.markdown, incoming.updatedAt);
  return { conflict };
}
