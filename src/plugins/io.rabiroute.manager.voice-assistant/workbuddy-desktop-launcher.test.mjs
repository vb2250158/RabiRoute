import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { resolveWorkBuddyDesktopEntry } from '../../../packages/desktop-voice-service/src/workbuddy-desktop-launcher.mjs';

test('selects the installer-activated WorkBuddy CLI and preserves flat installs', async () => {
  const programFiles = await realpath(await mkdtemp(join(tmpdir(), 'rabi-workbuddy-launcher-')));
  const install = join(programFiles, 'WorkBuddy');
  const entry = root => join(root, 'resources', 'app.asar.unpacked', 'cli', 'bin', 'codebuddy');
  const legacy = entry(install);
  const versioned = entry(join(install, 'versions', '5.12.3'));
  try {
    for (const file of [legacy, versioned]) {
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, 'fixture');
    }
    assert.equal(await resolveWorkBuddyDesktopEntry(programFiles), legacy);
    const record = join(install, 'activation.record');
    await writeFile(record, 'WB-ACTIVATION-1\r\n1\r\nhealthy\r\n5.12.3\r\n-\r\n0\r\n');
    assert.equal(await resolveWorkBuddyDesktopEntry(programFiles), versioned);
    await writeFile(record, 'WB-ACTIVATION-1\r\n1\r\nhealthy\r\n5/../../escape\r\n-\r\n0\r\n');
    assert.equal(await resolveWorkBuddyDesktopEntry(programFiles), legacy);
  } finally {
    await rm(programFiles, { recursive: true, force: true });
  }
});
