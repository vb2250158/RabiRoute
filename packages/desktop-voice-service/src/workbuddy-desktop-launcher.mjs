import { lstat, readFile, realpath } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';

export async function resolveWorkBuddyDesktopEntry(programFiles) {
  if (typeof programFiles !== 'string' || !isAbsolute(programFiles)) return;
  const root = await realpath(programFiles).catch(() => undefined);
  if (!root) return;
  const install = join(root, 'WorkBuddy');
  const record = await readFile(join(install, 'activation.record'), 'utf8').catch(() => '');
  const lines = record.split(/\r?\n/u);
  const version = lines[3]?.trim();
  const roots = [install];
  if (lines[0] === 'WB-ACTIVATION-1' && /^\d[\w.+-]*$/u.test(version ?? '')) {
    roots.unshift(join(install, 'versions', version));
  }
  for (const root of roots) {
    const entry = join(root, 'resources', 'app.asar.unpacked', 'cli', 'bin', 'codebuddy');
    const info = await lstat(entry).catch(() => undefined);
    if (!info?.isFile()) continue;
    const target = await realpath(entry).catch(() => undefined);
    if (target && resolve(target).toLowerCase() === resolve(entry).toLowerCase()) return entry;
  }
}
