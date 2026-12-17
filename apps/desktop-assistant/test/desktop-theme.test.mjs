import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { desktopAppearance, desktopThemeFile } from '../src/desktop-theme.mjs';
import { openAssistantServer } from '../src/server.mjs';
import { applyDesktopTheme } from '../ui/desktop-theme.mjs';

const custom = { id: 'custom:sample', name: 'Not shared', baseTheme: 'dark',
  colors: { surface: '#132237', accent: '#dbaaff', text: '#f9ffff', unrelated: '#ffffff', error: 'url(unsafe)' },
  styles: { cornerRadius: 14, shadow: 'soft', other: true } };
const settings = { theme: custom.id, personal: 'Not shared', customThemes: [null, custom] };

test('standalone Windows follows the host installation and sends appearance fields only', () => {
  const exe = join(tmpdir(), 'RabiRouteHost.exe');
  assert.equal(desktopThemeFile({ RABIROUTE_HOST_EXE: exe }, 'win32'), join(tmpdir(), 'data', 'desktop', 'settings.json'));
  assert.equal(desktopThemeFile({ RABIROUTE_HOST_EXE: exe }, 'linux'), undefined);
  assert.equal(desktopThemeFile({}, 'win32'), undefined);
  assert.deepEqual(desktopAppearance({ theme: 'custom:missing' }), { theme: 'system' });
  const theme = JSON.parse(JSON.stringify(desktopAppearance(settings)));
  assert.deepEqual(theme, { theme: 'dark', colors: { surface: '#132237', accent: '#dbaaff', text: '#f9ffff' },
    styles: { cornerRadius: 14, shadow: 'soft' } });
  const values = new Map([['other', 'keep']]);
  const root = { dataset: {}, style: { setProperty: (k,v) => values.set(k,v), removeProperty: k => values.delete(k) } };
  const clear = applyDesktopTheme(root, theme, false);
  assert.equal(root.dataset.rabirouteTheme, 'dark');
  assert.equal(values.get('--rr-accent'), '#dbaaff');
  assert.equal(values.get('--rr-card-radius'), '14px');
  assert.equal(values.get('--rr-surface-glass'), 'color-mix(in srgb, var(--rr-surface) 100%, transparent)');
  assert.match(values.get('--rr-error-text'), /^#[\da-f]{6}$/i);
  clear();
  applyDesktopTheme(root, { theme: 'system' }, false);
  assert.equal(root.dataset.rabirouteTheme, 'light');
  assert.deepEqual([...values], [['other', 'keep']]);
});

test('authenticated windows receive atomic replacement, deletion, recreation and shutdown', async () => {
  const base = await mkdtemp(join(tmpdir(), 'assistant-theme-'));
  const desktop = join(base, 'data', 'desktop');
  const themeFile = join(desktop, 'settings.json');
  await mkdir(desktop, { recursive: true });
  await writeFile(themeFile, '{"theme":"light"}');
  const server = await openAssistantServer({ directory: '.', themeFile });
  let closed = false;
  try {
    const url = server.origin + '/api/theme';
    const headers = { Authorization: 'Bearer ' + new URL(server.url).hash.slice(1) };
    assert.equal((await fetch(url)).status, 401);
    assert.equal((await fetch(url, { headers: { ...headers, Origin: 'https://example.com' } })).status, 403);
    const response = await fetch(url, { headers, signal: AbortSignal.timeout(10000) });
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    const next = async () => JSON.parse((await reader.read()).value);
    assert.deepEqual(await next(), { theme: 'light' });
    const temp = join(desktop, 'next.json');
    await writeFile(temp, JSON.stringify(settings));
    await rename(temp, themeFile);
    assert.deepEqual(await next(), JSON.parse(JSON.stringify(desktopAppearance(settings))));
    await unlink(themeFile);
    assert.deepEqual(await next(), { theme: 'system' });
    await writeFile(themeFile, '{"theme":"dark"}');
    assert.deepEqual(await next(), { theme: 'dark' });
    await rm(desktop, { recursive: true });
    assert.deepEqual(await next(), { theme: 'system' });
    await mkdir(desktop);
    await writeFile(themeFile, '{"theme":"light"}');
    assert.deepEqual(await next(), { theme: 'light' });
    await server.close();
    closed = true;
    assert.equal((await reader.read()).done, true);
  } finally {
    if (!closed) await server.close();
    await rm(base, { recursive: true, force: true });
  }
});

test('standalone startup follows the configured Host root without opening audio', { skip: process.platform !== 'win32' }, async () => {
  const { startStandalone } = await import('../src/main.mjs');
  const directory = await mkdtemp(join(tmpdir(), 'assistant-theme-standalone-'));
  const old = process.env.RABIROUTE_HOST_EXE;
  let app, audio = false;
  try {
    process.env.RABIROUTE_HOST_EXE = join(directory, 'host', 'RabiRouteHost.exe');
    const desktop = join(directory, 'host', 'data', 'desktop');
    await mkdir(desktop, { recursive: true });
    await writeFile(join(desktop, 'settings.json'), '{"theme":"dark"}');
    app = await startStandalone({ directory, publicDirectory: '.', deviceFactory: async () => {
      audio = true;
      throw Error('UNEXPECTED_AUDIO');
    } });
    const headers = { Authorization: 'Bearer ' + new URL(app.url).hash.slice(1) };
    const response = await fetch(app.origin + '/api/theme', { headers, signal: AbortSignal.timeout(10000) });
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    assert.deepEqual(JSON.parse((await reader.read()).value), { theme: 'dark' });
    assert.equal(audio, false);
  } finally {
    if (old === undefined) delete process.env.RABIROUTE_HOST_EXE;
    else process.env.RABIROUTE_HOST_EXE = old;
    await app?.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});
