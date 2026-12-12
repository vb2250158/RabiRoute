// Generates the tray theme palettes from the RibiWebGUI theme tokens.
// Usage: node desktop/tray-task-window/scripts/generate-tray-palettes.mjs [--check]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const trayRoot = path.resolve(scriptDir, '..');
const repoRoot = path.resolve(trayRoot, '..', '..');

const TOKEN_FILES = {
  light: path.join(repoRoot, 'ribiwebgui', 'src', 'themes', 'light', 'tokens.css'),
  dark: path.join(repoRoot, 'ribiwebgui', 'src', 'themes', 'dark', 'tokens.css'),
};
const PALETTE_FILES = {
  light: path.join(trayRoot, 'rabiroute_tray', 'themes', 'light', 'palette.py'),
  dark: path.join(trayRoot, 'rabiroute_tray', 'themes', 'dark', 'palette.py'),
};

// Every tray color role points at one WebGUI token, so the tray follows the main interface.
const TOKEN_ROLES = {
  'page-canvas': 'page-canvas',
  canvas: 'canvas',
  surface: 'surface',
  subtle: 'subtle',
  input: 'input',
  border: 'border',
  'border-strong': 'border-strong',
  text: 'text',
  heading: 'heading',
  muted: 'muted',
  'muted-soft': 'muted-soft',
  'muted-faint': 'muted-faint',
  disabled: 'disabled',
  accent: 'accent',
  'accent-strong': 'accent-strong',
  'accent-text': 'accent-text',
  'accent-surface': 'accent-surface',
  'accent-border': 'accent-border',
  'success-text': 'success-text',
  'success-surface': 'success-surface',
  'success-border': 'success-border',
  'warning-text': 'warning-text',
  'warning-surface': 'warning-surface',
  'warning-border': 'warning-border',
  'error-text': 'error-text',
  'error-surface': 'error-surface',
  'error-border': 'error-border',
  'info-text': 'info-text',
  'info-surface': 'info-surface',
  'info-border': 'info-border',
};

// Tray stylesheets also use hand-mixed shades; each one follows its closest token.
const EXTRA_ALIASES = {
  '#f7fafc': 'subtle',
  '#f4f9fb': 'canvas',
  '#f2f8fa': 'canvas',
  '#eef4f7': 'subtle',
  '#f2fbfc': 'accent-surface',
  '#e9f8f9': 'accent-surface',
  '#e0f4f5': 'accent-surface',
  '#f0f8f9': 'accent-surface',
  '#f1fbfb': 'accent-surface',
  '#eef8f9': 'accent-surface',
  '#d6e2e8': 'border',
  '#e5ebef': 'border',
  '#e1e8ec': 'border',
  '#edf1f3': 'border',
  '#d3dfe5': 'border-strong',
  '#d3e2e6': 'border-strong',
  '#102a43': 'heading',
  '#334e62': 'muted',
  '#36566b': 'muted',
  '#667586': 'muted-soft',
  '#718291': 'muted-faint',
  '#7b8996': 'muted-faint',
  '#8491a0': 'muted-faint',
  '#94a3b8': 'muted-faint',
  '#a9b4be': 'disabled',
  '#0f8b8d': 'accent-strong',
  '#087f91': 'accent-strong',
  '#0b7476': 'accent-strong',
  '#7ccfd0': 'accent',
  '#bdeced': 'accent-border',
  '#c8e9ea': 'accent-border',
  '#d2e9ea': 'accent-border',
  '#d2eeee': 'accent-border',
  '#a9dddf': 'accent-border',
  '#9edbdd': 'accent-border',
  '#bfe6e7': 'accent-border',
  '#cfe5e6': 'accent-border',
  '#fff8f1': 'warning-surface',
  '#fff0d5': 'warning-surface',
  '#f2d399': 'warning-border',
  '#f1b87a': 'warning-border',
  '#fff1ed': 'error-surface',
};

// Tray-only shades that no WebGUI token covers yet.
const LEGACY_COLORS = {
  '#194466': '#2d5f74',
  '#f0f2f4': '#27323c',
  '#e3e8eb': '#405260',
};

// Qt roles that map onto a token, or onto a documented constant.
const APPLICATION_PALETTE = [
  { role: 'Window', token: 'canvas' },
  { role: 'WindowText', token: 'text' },
  { role: 'Base', token: 'input' },
  { role: 'AlternateBase', token: 'subtle' },
  { role: 'ToolTipBase', token: 'surface' },
  { role: 'ToolTipText', token: 'text' },
  { role: 'Text', token: 'text' },
  { role: 'Button', token: 'surface' },
  { role: 'ButtonText', token: 'text' },
  { role: 'BrightText', constant: '#ffffff' },
  { role: 'Highlight', token: 'accent' },
  { role: 'HighlightedText', light: 'heading', dark: '#102a43' },
  { role: 'Link', token: 'accent-strong' },
];

const REQUIRED_TOKENS = Object.keys(TOKEN_ROLES);

export function readThemeTokens(css) {
  const tokens = Object.fromEntries([...css.matchAll(/--rr-([a-z-]+):\s*(#[\da-f]{6});/gi)]
    .map(([, key, value]) => [key, value.toLowerCase()]));
  for (const key of REQUIRED_TOKENS) if (!tokens[key]) throw new Error(`Missing WebGUI theme token: ${key}`);
  return tokens;
}

export function buildReplacements(light, dark) {
  const entries = [];
  const seen = new Map();
  const add = (from, to) => {
    if (!from || !to || from === to || seen.has(from)) return;
    seen.set(from, to);
    entries.push([from, to]);
  };
  for (const role of Object.keys(TOKEN_ROLES)) add(light[role], dark[role]);
  for (const [alias, role] of Object.entries(EXTRA_ALIASES)) add(alias, dark[role]);
  for (const [alias, to] of Object.entries(LEGACY_COLORS)) add(alias, to);
  const from = new Set(entries.map(([key]) => key));
  for (const [, to] of entries) {
    if (from.has(to)) throw new Error(`Replacement ${to} is also a light color; the replacement would chain.`);
  }
  return entries;
}

function menuStylesheet(tokens) {
  return [
    'QMenu {',
    `    background: ${tokens.surface};`,
    `    border: 1px solid ${tokens.border};`,
    '    border-radius: 8px;',
    `    color: ${tokens.text};`,
    '    font-family: "Segoe UI", "Microsoft YaHei UI", sans-serif;',
    '    font-size: 13px;',
    '    padding: 6px;',
    '}',
    'QMenu::item {',
    '    border-radius: 6px;',
    '    padding: 8px 28px 8px 12px;',
    '}',
    'QMenu::item:selected {',
    `    background: ${tokens['accent-surface']};`,
    `    color: ${tokens.heading};`,
    '}',
    'QMenu::item:disabled {',
    `    color: ${tokens.disabled};`,
    '}',
    'QMenu::separator {',
    `    background: ${tokens.border};`,
    '    height: 1px;',
    '    margin: 5px 8px;',
    '}',
  ];
}

export function renderPalette(mode, tokens, replacements) {
  const lines = [
    `# Generated from ribiwebgui/src/themes/${mode}/tokens.css by scripts/generate-tray-palettes.mjs. Do not edit.`,
    'from __future__ import annotations',
    '',
    'from PySide6.QtGui import QPalette',
    '',
    'MENU_STYLESHEET = """',
    ...menuStylesheet(tokens),
    '"""',
    '',
    'THEME = {',
    '    "menu_stylesheet": MENU_STYLESHEET,',
    '    "color_replacements": {',
  ];
  const pairs = replacements.map(([from, to]) => `"${from}": "${to}"`);
  for (let index = 0; index < pairs.length; index += 4) {
    const chunk = pairs.slice(index, index + 4).join(', ');
    lines.push(`        ${chunk}${index + 4 < pairs.length ? ',' : ''}`);
  }
  lines.push('    },');
  lines.push('    "application_palette": {');
  for (const entry of APPLICATION_PALETTE) {
    const source = entry.constant ?? (entry.token ? entry.token : entry[mode]);
    const value = tokens[source] ?? source;
    if (!value) throw new Error(`Missing palette value for ${entry.role}`);
    lines.push(`        QPalette.ColorRole.${entry.role}: "${value}",`);
  }
  lines.push('    },');
  lines.push('}');
  return lines.join('\n') + '\n';
}

export function readTokens(mode) {
  const file = TOKEN_FILES[mode];
  if (!fs.existsSync(file)) throw new Error(`Missing WebGUI token file: ${file}`);
  return readThemeTokens(fs.readFileSync(file, 'utf8'));
}

export function generatePalettes() {
  const light = readTokens('light');
  const dark = readTokens('dark');
  return {
    light: renderPalette('light', light, []),
    dark: renderPalette('dark', dark, buildReplacements(light, dark)),
  };
}

function lineEnding(file) {
  if (!fs.existsSync(file)) return '\r\n';
  const text = fs.readFileSync(file, 'utf8');
  return text.includes('\r\n') ? '\r\n' : '\n';
}

export function comparePalettes() {
  const generated = generatePalettes();
  const drift = [];
  for (const mode of ['light', 'dark']) {
    const file = PALETTE_FILES[mode];
    const eol = lineEnding(file);
    const expected = generated[mode].replace(/\n/g, eol);
    const actual = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    if (actual !== expected) drift.push({ mode, file, eol });
  }
  return { drift, generated };
}

export function writePalettes() {
  const generated = generatePalettes();
  const written = [];
  for (const mode of ['light', 'dark']) {
    const file = PALETTE_FILES[mode];
    const eol = lineEnding(file);
    fs.writeFileSync(file, generated[mode].replace(/\n/g, eol), 'utf8');
    written.push(file);
  }
  return written;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.slice(2).includes('--check');
  if (check) {
    const { drift } = comparePalettes();
    if (drift.length) {
      for (const entry of drift) console.error(`Tray palette is out of date: ${entry.file} (expected ${entry.eol === '\r\n' ? 'CRLF' : 'LF'}). Run node desktop/tray-task-window/scripts/generate-tray-palettes.mjs`);
      process.exitCode = 1;
    } else {
      console.log('Tray palettes match the WebGUI theme tokens.');
    }
  } else {
    for (const file of writePalettes()) console.log(`Wrote ${file}`);
  }
}
