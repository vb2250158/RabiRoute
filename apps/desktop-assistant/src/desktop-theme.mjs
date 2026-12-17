import { watch } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';

// Same installation root as the Windows launcher. Standalone installs need no running Manager.
export function desktopThemeFile(env = process.env, platform = process.platform) {
  if (platform !== 'win32') return;
  const exe = (env.RABIROUTE_HOST_EXE || env.RABIROUTE_HOST_EXECUTABLE || '').trim();
  const root = exe ? dirname(exe) : env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs', 'RabiRoute');
  if (root && isAbsolute(root)) return join(root, 'data', 'desktop', 'settings.json');
}

const colors = ['pageCanvas', 'canvas', 'surface', 'subtle', 'input', 'border', 'borderStrong', 'text',
  'heading', 'muted', 'accent', 'accentStrong', 'success', 'warning', 'error', 'info', 'switchTrack', 'switchThumb'];

// Send only appearance primitives, never the raw settings, theme names, identifiers or assets.
export function desktopAppearance(settings) {
  const theme = settings?.theme;
  if (theme === 'light' || theme === 'dark') return { theme };
  if (typeof theme !== 'string' || !theme.startsWith('custom:') || !Array.isArray(settings.customThemes)) return { theme: 'system' };
  const entry = settings.customThemes.find(value => value?.id === theme);
  if (!entry?.colors || !['light', 'dark'].includes(entry.baseTheme)) return { theme: 'system' };
  const safe = Object.fromEntries(colors.filter(key => typeof entry.colors[key] === 'string' &&
    /^#[0-9a-f]{6}$/i.test(entry.colors[key])).map(key => [key, entry.colors[key]]));
  const { cornerRadius, shadow, glassOpacity } = entry.styles ?? {};
  return { theme: entry.baseTheme, colors: safe, styles: {
    cornerRadius: Number.isFinite(cornerRadius) ? cornerRadius : undefined,
    shadow: ['none', 'soft', 'strong'].includes(shadow) ? shadow : undefined,
    glassOpacity: Number.isFinite(glassOpacity) ? glassOpacity : undefined,
  } };
}

/** Subscribe to directory entries so atomic saves and re-creation work without polling. */
export function watchDesktopTheme(file, send) {
  let closed = false, revision = 0, previous, pending;
  const watches = new Map();
  function schedule() {
    clearTimeout(pending);
    pending = setTimeout(refresh, 60);
  }
  async function refresh() {
    const current = ++revision;
    let appearance = { theme: 'system' };
    if (file) {
      const desktop = dirname(file), data = dirname(desktop);
      for (const path of [data, desktop, file]) {
        const dir = dirname(path);
        if (closed || current !== revision) return;
        if (watches.has(dir)) continue;
        try {
          const watcher = watch(dir, { persistent: false }, (_, name) => {
            if (name && name.toLowerCase() !== basename(path).toLowerCase()) return;
            for (const [child, handle] of watches) {
              if (child === path || (path === data && child === desktop)) { handle.close(); watches.delete(child); }
            }
            schedule();
          });
          watcher.on('error', () => { watcher.close(); watches.delete(dir); });
          watches.set(dir, watcher);
        } catch { break; } // A parent will notify us if its missing child appears.
      }
      try {
        appearance = desktopAppearance(JSON.parse(await readFile(file, 'utf8')));
      } catch { /* An unavailable theme leaves the system appearance in effect. */ }
    }
    if (closed || current !== revision) return;
    const json = JSON.stringify(appearance);
    if (json !== previous) { previous = json; send(json); }
  }
  void refresh();
  return () => {
    closed = true;
    clearTimeout(pending);
    for (const watcher of watches.values()) watcher.close();
    watches.clear();
  };
}
