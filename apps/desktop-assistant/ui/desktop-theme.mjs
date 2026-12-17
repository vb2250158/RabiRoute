import { BUILTIN_INTERFACE_THEME_TEMPLATES, interfaceThemeSemanticTextColors } from '../../../src/shared/interfaceThemeContract.ts';

export function applyDesktopTheme(root, appearance, systemDark) {
  const { theme, colors, styles } = appearance;
  const baseTheme = theme === 'dark' || theme === 'light' ? theme : systemDark ? 'dark' : 'light';
  root.dataset.rabirouteTheme = baseTheme;
  root.style.colorScheme = baseTheme;
  // Keep unrelated application styles intact when switching away from a custom palette.
  const applied = [];
  if (colors) {
    const palette = { ...BUILTIN_INTERFACE_THEME_TEMPLATES[baseTheme].colors, ...colors };
    function set(name, value) {
      const token = '--rr-' + name.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase());
      root.style.setProperty(token, value);
      applied.push(token);
    }
    for (const [key, value] of Object.entries(palette)) set(key, value);
    const semantic = interfaceThemeSemanticTextColors({ baseTheme, colors: palette });
    for (const [key, value] of Object.entries(semantic)) set(key, value);
    for (const tone of ['accent', 'success', 'warning', 'error', 'info']) {
      const accent = tone === 'accent';
      set(tone + '-surface', `color-mix(in srgb, ${palette[tone]} ${accent ? 12 : 14}%, ${palette.surface})`);
      set(tone + '-border', `color-mix(in srgb, ${palette[tone]} ${accent ? 38 : 42}%, ${palette.border})`);
    }
    set('muted-soft', palette.muted);
    set('border-soft', 'color-mix(in srgb, var(--rr-text) 10%, transparent)');
    if (styles?.cornerRadius != null) set('card-radius', Math.max(0, Math.min(24, styles.cornerRadius)) + 'px');
    const opacity = Math.max(70, Math.min(100, styles?.glassOpacity ?? 100));
    set('surface-glass', `color-mix(in srgb, var(--rr-surface) ${opacity}%, transparent)`);
    if (styles?.shadow) set('shadow-card', styles.shadow === 'none' ? 'none' :
      `0 10px 24px color-mix(in srgb, var(--rr-heading) ${styles.shadow === 'strong' ? 18 : 8}%, transparent)`);
  }
  return () => { for (const token of applied) root.style.removeProperty(token); };
}

export function followDesktopTheme(access) {
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  const controller = new AbortController();
  let appearance = { theme: 'system' }, clear;
  const render = () => {
    clear?.();
    clear = applyDesktopTheme(document.documentElement, appearance, media.matches);
  };
  render();
  media.addEventListener('change', render);
  async function listen() {
    const stream = await access.openTheme(controller.signal);
    if (!stream) return;
    const reader = stream.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    while (!controller.signal.aborted) {
      const { done, value } = await reader.read();
      if (done || controller.signal.aborted) break;
      const lines = (buffer + value).split('\n');
      buffer = lines.pop();
      for (const line of lines) { appearance = JSON.parse(line); render(); }
    }
  }
  if (access) void listen().catch(() => { controller.abort(); });
  return () => { controller.abort(); media.removeEventListener('change', render); clear?.(); };
}
