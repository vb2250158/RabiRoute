import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import test from 'node:test';
import { TerminalService } from '../lib/terminal-service.mjs';

test('detached terminal admission publishes idle only after the last pending open ends', async t => {
  let failLaunch = false;
  const spawn = t.mock.method(childProcess, 'spawn', () => {
    const child = Object.assign(new EventEmitter(), { pid: 42, unref() {} });
    queueMicrotask(() => failLaunch ? child.emit('error', new Error('synthetic')) : child.emit('spawn'));
    return child;
  });
  syncBuiltinESMExports();
  try {
    const states = [];
    const service = new TerminalService({
      defaultCwd: process.cwd(), emit() {},
      onChange: () => states.push(Boolean(service.pendingOpens || service.activeCount))
    });
    const open = n => service.execute({
      action: 'open', terminalId: String(n).padStart(36, '0'), mode: 'detached',
      shell: process.platform === 'win32' ? 'cmd' : 'sh', command: 'synthetic-detached-fixture'
    });
    const saving = Promise.withResolvers(), release = Promise.withResolvers();
    service.history = { directory: 'memory', async read() {}, async save() {
      saving.resolve();
      await release.promise;
    } };
    const first = open(1);
    await saving.promise;
    assert.equal(service.pendingOpens, 1);
    assert.equal(service.activeCount, 0);
    assert.equal(states.includes(false), false);
    release.resolve();
    assert.equal((await first).state, 'exited');
    assert.equal(states.at(-1), false, 'the launcher must receive the final idle transition');

    states.length = 0;
    const rejected = await Promise.allSettled([
      open(2), service.execute({ action: 'open', terminalId: '3'.padStart(36, '0'), shell: 'unsupported' })
    ]);
    assert.equal(rejected[0].status, 'fulfilled');
    assert.equal(rejected[1].reason.code, 'TERMINAL_OPEN_NOT_STARTED');
    assert.equal(states.filter(busy => !busy).length, 1);
    assert.equal(states.at(-1), false);

    states.length = 0;
    failLaunch = true;
    await assert.rejects(open(4), /Detached command could not start/);
    assert.equal(states.at(-1), false);

    states.length = 0;
    failLaunch = false;
    service.sessions.set('active', { state: 'running' });
    await open(5);
    assert.equal(service.pendingOpens, 0);
    assert.equal(service.activeCount, 1);
    assert.equal(states.at(-1), true);
    assert.equal(spawn.mock.callCount(), 4);
  } finally {
    spawn.mock.restore();
    syncBuiltinESMExports();
  }
});
