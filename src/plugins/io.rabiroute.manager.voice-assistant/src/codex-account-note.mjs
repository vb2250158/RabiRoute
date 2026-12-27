import { readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';


// One private file per account. Read/compare/rename in the owning Manager turn.
export function accountNote(directory, id, update) {
  if (!/^[a-f0-9]{64}$/.test(id)) throw Error('MODEL_SERVICE_SUBSCRIPTION_ACCOUNT_NOT_FOUND');
  const file = join(directory, 'codex-note-' + id + '.md');
  let current = { revision: '0', markdown: '' };
  let raw;
  try { raw = readFileSync(file, 'utf8'); }
  catch (err) { if (err.code !== 'ENOENT') throw err; }
  const revision = value => createHash('sha256').update(value).digest('hex');
  if (raw !== undefined) current = { revision:revision(raw), markdown:raw };
  if (!update) return current;
  if (current.revision !== update.revision) throw Error('MODEL_SERVICE_NOTE_CHANGED');
  const content = update.markdown;
  const next = { revision:revision(content), markdown:content };
  const temp = file + '.' + randomUUID();
  writeFileSync(temp, content, {flag:'wx', mode:0o600});
  try { renameSync(temp, file); } catch (err) { unlinkSync(temp); throw err; }
  return next;
}
