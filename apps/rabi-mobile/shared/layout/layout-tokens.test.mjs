import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { androidSource, cssVariables, iosSource, readLayoutTokens } from './generate-layout.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const mobile = path.resolve(here, '../..');
const read = relative => fs.readFileSync(path.join(mobile, relative), 'utf8');

const SURFACES = {
  'shared/resources/web/mobile-models.html': read('shared/resources/web/mobile-models.html'),
  'shared/resources/web/mobile-home.html': read('shared/resources/web/mobile-home.html'),
  'shared/resources/web/mobile-thread.html': read('shared/resources/web/mobile-thread.html'),
  'android/app/src/main/assets/mobile-assistant/screen.css': read('android/app/src/main/assets/mobile-assistant/screen.css'),
};
const tokens = readLayoutTokens();

function styleOf(source) {
  const open = source.indexOf('<style>');
  const close = source.indexOf('</style>');
  return open >= 0 && close > open ? source.slice(open, close) : source;
}

test('the layout contract is complete, ordered and within range', () => {
  const sizes = Object.values(tokens.text).sort((a, b) => a - b);
  assert.deepEqual(sizes, [...new Set(sizes)], 'text sizes must be distinct');
  assert.ok(tokens.rule.minTextSize >= 12, 'the readable minimum cannot drop below 12');
  assert.ok(tokens.target.min >= 44, 'the minimum touch target cannot drop below 44');
  assert.ok(tokens.target.comfortable >= tokens.target.min);
  assert.ok(tokens.row.height >= tokens.row.avatar + 16, 'a row must clear its avatar with padding');
  assert.ok(tokens.row.gap >= 8, 'neighbouring targets need at least 8 between them');
  assert.throws(() => readLayoutTokens('{"radius":{}}'), /Missing layout token/);
  assert.throws(() => readLayoutTokens(JSON.stringify({ ...tokens, text: { ...tokens.text, caption: 9 } })),
    /below the readable minimum/);
  assert.throws(() => readLayoutTokens(JSON.stringify({ ...tokens, target: { ...tokens.target, min: 30 } })),
    /smaller than 44/);
});

test('every bundled surface declares the shared layout variables verbatim', () => {
  for (const [name, source] of Object.entries(SURFACES)) {
    for (const declaration of cssVariables(tokens)) {
      assert.ok(source.includes(declaration), `${name} is missing ${declaration}`);
    }
  }
});

test('no surface renders text below the readable minimum', () => {
  for (const [name, source] of Object.entries(SURFACES)) {
    for (const match of styleOf(source).matchAll(/font-size:\s*([\d.]+)px/g)) {
      const size = Number(match[1]);
      assert.ok(size >= tokens.rule.minTextSize, `${name} renders ${size}px text, below the ${tokens.rule.minTextSize}px minimum`);
    }
    for (const match of styleOf(source).matchAll(/font-size:\s*([\d.]+)rem/g)) {
      const size = Math.round(Number(match[1]) * 16);
      assert.ok(size >= tokens.rule.minTextSize, `${name} renders ${size}px text, below the ${tokens.rule.minTextSize}px minimum`);
    }
  }
});

test('no surface keeps a literal radius or spacing outside the shared contract', () => {
  const radii = new Set(Object.values(tokens.radius));
  const spaces = new Set(Object.values(tokens.space));
  for (const [name, source] of Object.entries(SURFACES)) {
    const style = styleOf(source);
    // A radius or gap literal is only acceptable when it matches a contract value.
    for (const match of style.matchAll(/(?:border-radius|gap):\s*(\d+)px/g)) {
      const value = Number(match[1]);
      assert.ok(radii.has(value) || spaces.has(value), `${name} hardcodes ${match[0]}`);
    }
  }
});

test('generated platform sources carry the same values as the contract', () => {
  const kotlin = androidSource(tokens);
  const swift = iosSource(tokens);
  for (const [key, value] of Object.entries(tokens.text)) {
    assert.ok(kotlin.includes(`${key.toUpperCase()}_TEXT = ${value}f`), `Kotlin text ${key}`);
    assert.ok(swift.includes(`${key}Text: CGFloat = ${value}`), `Swift text ${key}`);
  }
  for (const [key, value] of Object.entries(tokens.radius)) {
    assert.ok(kotlin.includes(`${key.toUpperCase()}_RADIUS = ${value}f`), `Kotlin radius ${key}`);
    assert.ok(swift.includes(`${key}Radius: CGFloat = ${value}`), `Swift radius ${key}`);
  }
  assert.ok(kotlin.includes(`MIN_TEXT_SIZE = ${tokens.rule.minTextSize}f`));
  assert.ok(swift.includes(`minTextSize: CGFloat = ${tokens.rule.minTextSize}`));
});

test('the account block no longer inflates the title bar with stacked touch targets', () => {
  const home = SURFACES['shared/resources/web/mobile-home.html'];
  // The regression: two 44px buttons stacked inside the title bar pushed it to 88px.
  assert.ok(!/^\s*\.account-name \{[^}]*min-height:\s*44px/m.test(home), 'account-name must not carry a 44px minimum height');
  assert.ok(!/^\s*\.account-status \{[^}]*min-height:\s*44px/m.test(home), 'account-status must not carry a 44px minimum height');
  assert.ok(/\.account-copy \{[^}]*min-height:\s*var\(--layout-target-comfortable\)/.test(home),
    'the account block must be capped at one comfortable row');
});

test('the native shells read the contract instead of hardcoding layout values', () => {
  const kotlin = read('android/app/src/main/java/com/rabi/link/RabiMobileUi.kt');
  for (const match of kotlin.matchAll(/textSize = ([\d.]+)f/g)) {
    const value = Number(match[1]);
    assert.ok(value >= tokens.rule.minTextSize, `Android renders ${value}sp text, below the ${tokens.rule.minTextSize} minimum`);
  }
  assert.ok(!/cornerRadius = dp\(context, (?:6|8|10|12|14|16)\)/.test(kotlin),
    'Android panels must take their radius from RabiLayoutTokens');

  const swift = read('ios/RabiLinkPhone/PhoneScreens.swift');
  const declarations = swift.slice(swift.indexOf('enum PhoneLayout'), swift.indexOf('private enum PhoneAppearance'));
  assert.ok(declarations.length > 0, 'iOS must declare the shared layout contract');
  assert.ok(declarations.includes(`minTextSize: CGFloat = ${tokens.rule.minTextSize}`), 'iOS must declare the readable minimum');
  for (const [key, value] of Object.entries(tokens.radius)) {
    if (key === 'pill') continue;
    assert.ok(declarations.includes(`${key}Radius: CGFloat = ${value}`), `iOS radius ${key}`);
  }
  for (const [key, value] of Object.entries(tokens.space)) {
    assert.ok(declarations.includes(`${key}Space: CGFloat = ${value}`), `iOS space ${key}`);
  }
  for (const [key, value] of Object.entries(tokens.text)) {
    if (key === 'display') continue;
    assert.ok(declarations.includes(`${key}Text: CGFloat = ${value}`), `iOS text ${key}`);
  }
});
