import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildReplacements,
  comparePalettes,
  readThemeTokens,
  renderPalette,
} from './generate-tray-palettes.mjs';

const BASE_TOKENS = {
  'page-canvas': '#eef6f8', canvas: '#f6f8fb', surface: '#ffffff', subtle: '#f5f8fa', input: '#fbfdff',
  border: '#dbe5ea', 'border-strong': '#cad8e0', text: '#112033', heading: '#0c2a4a', muted: '#52677a',
  'muted-soft': '#5a6d7e', 'muted-faint': '#607383', disabled: '#a4afb8', accent: '#19bfc1',
  'accent-strong': '#0b6f72', 'accent-text': '#0b6f72', 'accent-surface': '#eaf8f9', 'accent-border': '#bde4e6',
  'success-text': '#166534', 'success-surface': '#eaf8ef', 'success-border': '#b9e3c8',
  'warning-text': '#92400e', 'warning-surface': '#fff7e6', 'warning-border': '#f4d293',
  'error-text': '#b42318', 'error-surface': '#fff0f0', 'error-border': '#f0bcbc',
  'info-text': '#0e7490', 'info-surface': '#eef9ff', 'info-border': '#a9d5f7',
};

const tokens = overrides => {
  const values = { ...BASE_TOKENS, ...overrides };
  return readThemeTokens(Object.entries(values).map(([key, value]) => `--rr-${key}: ${value};`).join('\n'));
};

const DARK_OVERRIDES = {
  'page-canvas': '#10161d', canvas: '#121a22', surface: '#19242e', subtle: '#202c37', input: '#1d2934',
  border: '#31414f', 'border-strong': '#526779', text: '#e9f2f7', heading: '#f0f8fc', muted: '#c4d3dd',
  disabled: '#708392', accent: '#43d4d7', 'accent-strong': '#88edef', 'accent-surface': '#1b3a40',
};

test('the committed tray palettes match the WebGUI theme tokens', () => {
  const { drift } = comparePalettes();
  assert.deepEqual(drift, []);
});

test('a missing WebGUI token fails instead of shipping an incomplete tray palette', () => {
  assert.throws(() => readThemeTokens('--rr-text: #112033;'), /Missing WebGUI theme token/);
});

test('the brand accent drives both tray themes', () => {
  const light = tokens({});
  const dark = tokens(DARK_OVERRIDES);
  const replacements = buildReplacements(light, dark);
  assert.deepEqual(replacements.find(([from]) => from === '#19bfc1'), ['#19bfc1', '#43d4d7']);
  const palette = renderPalette('dark', dark, replacements);
  assert.match(palette, /QPalette\.ColorRole\.Highlight: "#43d4d7"/);
  assert.match(palette, /QMenu::item:selected \{\n    background: #1b3a40;/);
});

test('a replacement target that is also a light color is rejected', () => {
  const light = tokens({});
  const dark = tokens({ ...DARK_OVERRIDES, accent: '#112033' });
  assert.throws(() => buildReplacements(light, dark), /replacement would chain/);
});
