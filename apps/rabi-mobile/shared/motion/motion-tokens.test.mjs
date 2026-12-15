import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { androidSource, cssVariables, iosSource, readMotionTokens } from './generate-motion.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const mobile = path.resolve(here, '../..');
const read = relative => fs.readFileSync(path.join(mobile, relative), 'utf8');

const SURFACES = {
  'shared/resources/web/mobile-models.html': read('shared/resources/web/mobile-models.html'),
  'shared/resources/web/mobile-home.html': read('shared/resources/web/mobile-home.html'),
  'shared/resources/web/mobile-thread.html': read('shared/resources/web/mobile-thread.html'),
  'android/app/src/main/assets/mobile-assistant/screen.css': read('android/app/src/main/assets/mobile-assistant/screen.css'),
};
const tokens = readMotionTokens();

test('the motion contract is complete, ordered and within range', () => {
  assert.ok(tokens.duration.exit < tokens.duration.enter, 'exit must be shorter than enter');
  assert.ok(tokens.duration.press < tokens.duration.exit);
  assert.ok(tokens.duration.enter < tokens.duration.page);
  assert.ok(tokens.scale.press < 1 && tokens.scale.press > 0.8, 'press scale must stay subtle');
  assert.throws(() => readMotionTokens('{"duration":{}}'), /Missing motion token/);
  assert.throws(() => readMotionTokens(JSON.stringify({ ...tokens, duration: { ...tokens.duration, exit: 400 } })),
    /Exit motion must be shorter/);
  assert.throws(() => readMotionTokens(JSON.stringify({ ...tokens, easing: { ...tokens.easing, enter: [2, 0, 0, 1] } })),
    /Invalid motion easing/);
});

test('every bundled surface declares the shared motion variables verbatim', () => {
  for (const [name, source] of Object.entries(SURFACES)) {
    for (const declaration of cssVariables(tokens)) {
      assert.ok(source.includes(declaration), `${name} is missing ${declaration}`);
    }
  }
});

test('no surface keeps a literal duration or easing outside the shared contract', () => {
  const allowed = new Set(Object.values(tokens.duration).map(value => `${value}ms`));
  for (const [name, source] of Object.entries(SURFACES)) {
    const style = source.slice(source.indexOf('<style>'), source.indexOf('</style>') + 8) || source;
    for (const match of style.matchAll(/(?:duration|animation|transition)[^;{}]*?\b(\d+)ms\b/g)) {
      assert.ok(allowed.has(`${match[1]}ms`), `${name} hardcodes ${match[1]}ms`);
    }
    for (const match of style.matchAll(/cubic-bezier\(([^)]+)\)/g)) {
      const numbers = match[1].split(',').map(value => Number(value.trim()));
      const known = Object.values(tokens.easing).some(easing => easing.every((value, index) => value === numbers[index]));
      assert.ok(known, `${name} hardcodes cubic-bezier(${match[1]})`);
    }
  }
});

test('generated platform sources carry the same values as the contract', () => {
  const kotlin = androidSource(tokens);
  const swift = iosSource(tokens);
  for (const [key, value] of Object.entries(tokens.duration)) {
    assert.ok(kotlin.includes(`DURATION_${key.toUpperCase()} = ${value}L`), `Kotlin duration ${key}`);
    assert.ok(swift.includes(`duration${key[0].toUpperCase()}${key.slice(1)}: Double = ${value} / 1000`), `Swift duration ${key}`);
  }
  for (const [key, value] of Object.entries(tokens.scale)) {
    assert.ok(kotlin.includes(`SCALE_${key.toUpperCase()} = ${value}f`), `Kotlin scale ${key}`);
    assert.ok(swift.includes(`scale${key[0].toUpperCase()}${key.slice(1)}: CGFloat = ${value}`), `Swift scale ${key}`);
  }
  assert.ok(kotlin.includes(`floatArrayOf(${tokens.easing.enter.join('f, ')}f)`));
  assert.ok(swift.includes(`(${tokens.easing.enter.join(', ')})`));
});

test('the checked-in platform sources carry the same values as the contract', () => {
  const kotlin = read('android/app/src/main/java/com/rabi/link/RabiMotion.kt');
  const swift = read('ios/RabiLinkPhone/PhoneScreens.swift');
  const seconds = value => (value / 1000).toFixed(3);
  for (const [key, value] of Object.entries(tokens.duration)) {
    assert.ok(swift.includes(`duration${key[0].toUpperCase()}${key.slice(1)}: Double = ${seconds(value)}`),
      `iOS shell duration ${key} is ${seconds(value)}`);
  }
  // The native shell enters screens and sections, and presses controls. Exit and ambient tiers
  // belong to the bundled web surfaces, which can animate a detached node safely.
  for (const key of ['press', 'exit', 'enter', 'page']) {
    assert.ok(kotlin.includes(`RabiMotionTokens.DURATION_${key.toUpperCase()}`), `Android shell reads duration ${key}`);
  }
  for (const key of ['enter', 'page']) {
    assert.ok(kotlin.includes(`RabiMotionTokens.DISTANCE_${key.toUpperCase()}`), `Android shell reads distance ${key}`);
  }
  assert.ok(kotlin.includes('RabiMotionTokens.SCALE_PRESS'), 'Android shell reads press scale');
  assert.ok(kotlin.includes('RabiMotionTokens.EASE_ENTER'), 'Android shell reads the enter easing');
  assert.ok(swift.includes(`distanceEnter: CGFloat = ${tokens.distance.enter}`));
  assert.ok(swift.includes(`distanceExit: CGFloat = ${tokens.distance.exit}`));
  assert.ok(swift.includes(`scalePress: CGFloat = ${tokens.scale.press}`));
  assert.ok(swift.includes(`scaleSheet: CGFloat = ${tokens.scale.sheet}`));
  assert.ok(swift.includes(`Animation.timingCurve(${tokens.easing.enter.join(', ')}, duration: durationEnter)`));
  assert.ok(swift.includes(`Animation.timingCurve(${tokens.easing.exit.join(', ')}, duration: durationExit)`));
});

test('the native shells read the contract instead of hardcoding motion values', () => {
  const kotlin = read('android/app/src/main/java/com/rabi/link/RabiMotion.kt');
  const swift = read('ios/RabiLinkPhone/PhoneScreens.swift');
  // Android: every duration, distance and scale must arrive through RabiMotionTokens.
  // Returning to 0 is an animation endpoint, not a distance token, so only non-zero literals count.
  for (const match of kotlin.matchAll(/setDuration\((\d+)L?\)/g)) {
    assert.fail(`Android shell hardcodes a ${match[1]}ms duration`);
  }
  for (const match of kotlin.matchAll(/translationY\s*=?\s*\(?\s*(-?[\d.]+)f/g)) {
    if (Number(match[1]) === 0) continue;
    assert.fail(`Android shell hardcodes a ${match[1]}px distance`);
  }
  for (const match of kotlin.matchAll(/scale\(view,\s*([\d.]+)f/g)) {
    // Releasing a press returns to 1, which is the animation endpoint rather than a scale token.
    if (Number(match[1]) === 1) continue;
    assert.fail(`Android shell hardcodes a ${match[1]} scale`);
  }
  // iOS: the only literals allowed are the generated token declarations themselves.
  // Scan the motion enum only; the layout contract declared beside it owns its own literals.
  const start = swift.indexOf('enum PhoneMotion');
  const declarations = swift.slice(start, swift.indexOf('enum PhoneLayout'));
  assert.ok(start >= 0 && declarations.length > 0, 'iOS must declare the shared motion contract');
  for (const match of declarations.matchAll(/(?:Double|CGFloat)\s*=\s*([\d.]+)/g)) {
    const value = Number(match[1]);
    const known = [...Object.values(tokens.duration).map(item => item / 1000), ...Object.values(tokens.distance), ...Object.values(tokens.scale)];
    assert.ok(known.some(item => Math.abs(item - value) < 1e-6), `iOS shell declares an unknown motion value ${value}`);
  }
});

test('reduced motion disables transforms on every surface that animates them', () => {
  for (const [name, source] of Object.entries(SURFACES)) {
    assert.ok(source.includes('prefers-reduced-motion'), `${name} does not honour reduced motion`);
  }
  assert.ok(read('android/app/src/main/java/com/rabi/link/RabiMotion.kt')
    .includes('ANIMATOR_DURATION_SCALE'), 'the native shell does not read the system animation scale');
});

test('both hosts drive the shared skeleton so a pending read never shows a blank list', () => {
  const home = SURFACES['shared/resources/web/mobile-home.html'];
  assert.ok(home.includes('status.loading === true'), 'the shared list does not render a skeleton');
  assert.ok(home.includes('home-shimmer'), 'the skeleton has no shimmer');
  assert.ok(read('android/app/src/main/java/com/rabi/link/MainActivity.kt').includes('.put("loading", true)'),
    'Android never marks a pending catalogue read as loading');
  assert.ok(read('ios/RabiLinkPhone/PhoneScreens.swift').includes('"loading": model.inboxError == nil'),
    'iOS never marks a pending read as loading');
});
