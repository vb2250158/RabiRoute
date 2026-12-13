import assert from 'node:assert/strict';
import { link, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { inspectCopilotMcp } from './copilotMcpInspection.js';

async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'copilot-mcp-check-'));
  t.after(async () => {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('copilot-mcp-check-'));
    await rm(root, { recursive: true, force: true });
  });
  const home = path.join(root, 'user');
  const file = path.join(home, 'mcp-config.json');
  const command = path.join(root, process.platform === 'win32' ? 'node.exe' : 'node');
  const script = path.join(root, 'apps', 'rabi-mcp', 'knowledge-mcp.mjs');
  const entry = { command, type: 'local', args: [script], tools: ['*'] };
  const check = (signal?: AbortSignal) => inspectCopilotMcp(root, signal, home);
  return { root, home, file, command, script, entry, check };
}

test('only explicit user-level absence is missing; checking creates nothing', async t => {
  const { home, file, root, check } = await fixture(t);
  assert.deepEqual(await check(), { mcp: { state: 'missing' } });
  assert.deepEqual(await readdir(root), []);
  await mkdir(home);
  assert.deepEqual(await check(), { mcp: { state: 'missing' } });
  assert.deepEqual(await readdir(home), []);
  for (const contents of ['{}', 'null', '{', '{"mcpServers":[]}', '{"mcpServers":{"rabi":null}}', 'x'.repeat(1024 * 1024 + 1)]) {
    await writeFile(file, contents);
    assert.deepEqual(await check(), { mcp: { state: 'failed' } });
  }
  await writeFile(file, JSON.stringify({ mcpServers: { other: { command: 'unrelated' } } }));
  assert.deepEqual(await check(), { mcp: { state: 'missing' } });
});

test('validates exact installed stdio pair, never relays secrets or follows arbitrary commands', async t => {
  const { home, file, check, command, script, entry } = await fixture(t);
  await mkdir(home);
  const put = async (rabi: unknown) => writeFile(file, JSON.stringify({ mcpServers: { rabi } }));
  await put(entry);
  assert.deepEqual(await check(), { mcp: { state: 'failed' } });
  await mkdir(path.dirname(script), { recursive: true });
  await writeFile(command, 'must not run', { mode: 0o755 });
  await writeFile(script, 'must not run');
  await put({ ...entry, env: { EXAMPLE: 'private-example' } });
  const original = await readFile(file);
  assert.deepEqual(await check(), { mcp: { state: 'ready' } });
  assert.deepEqual(await readFile(file), original);
  for (const change of [{ command: 'node' }, { command: 'other', _rabiManaged: true }, { args: [script, 'extra'] }, { args: ['unrelated'] }, { tools: {} }]) {
    await put({ ...entry, ...change });
    assert.deepEqual(await check(), { mcp: { state: 'failed' } });
  }
  await put({ type: 'http', url: 'https://example.invalid', headers: { Authorization: 'private-example' } });
  assert.deepEqual(await check(), { mcp: { state: 'unsupported' } });
});

test('refuses indirect files, relative profile homes, and cancellation', async t => {
  const { root, home, file, check } = await fixture(t);
  await mkdir(home);
  const original = path.join(root, 'unrelated.json');
  await writeFile(original, '{"mcpServers":{}}');
  await link(original, file);
  assert.deepEqual(await check(), { mcp: { state: 'failed' } });
  assert.deepEqual(await inspectCopilotMcp(root, undefined, 'relative'), { mcp: { state: 'failed' } });
  await assert.rejects(check(AbortSignal.abort()), { name: 'AbortError' });
});
