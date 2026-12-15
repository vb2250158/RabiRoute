const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');

// Exercise the same standalone script used by the Android WebView and the demo.
const source = readFileSync(join(__dirname, '../app/src/main/assets/glass-alignment.js'), 'utf8');
const { alignWidget } = runInNewContext(source + '\n;({alignWidget})');
const rect = (x, y, w = 80, h = 40) => Object.freeze({ x, y, w, h });
const peer = rect(100, 160, 120, 80);
const peers = Object.freeze([peer]);

function check(input, others, x, y, xLine, yLine, tolerance = 5) {
  const guides = [];
  if (xLine != null) guides.push({ axis: 'x', value: xLine });
  if (yLine != null) guides.push({ axis: 'y', value: yLine });
  assert.deepEqual(structuredClone(alignWidget(input, others, tolerance)), { x, y, guides });
}

test('canvas edge, safe inset and midpoint, including odd dimensions', () => {
  check(rect(-3, -1), [], 0, 0, 0, 0);
  check(rect(403, 597), [], 400, 600, 480, 640);
  check(rect(9, 16), [], 12, 12, 12, 12);
  check(rect(390, 589), [], 388, 588, 468, 628);
  check(rect(198, 302, 81, 41), [], 200, 300, 240, 320);
});

test('align matching edges and centres regardless of peer size', () => {
  check(rect(103, 156), peers, 100, 160, 100, 160);
  check(rect(137, 205), peers, 140, 200, 220, 240);
  check(rect(121, 183), peers, 120, 180, 160, 200);
});

test('touching edges or nearby standard spacing, in both directions', () => {
  check(rect(221, 241), peers, 220, 240, 220, 240);
  check(rect(19, 119), peers, 20, 120, 100, 160);
  check(rect(225, 243), peers, 226, 244, 226, 244);
  check(rect(15, 115), peers, 14, 116, 94, 156);
  check(rect(225, 477), peers, 225, 477);
});

test('free overscan, optional tolerance and one-axis alignment', () => {
  check(rect(-111, 700), peers, -111, 700);
  check(rect(-7, 102), [], -7, 102);
  check(rect(-7, 102), [], 0, 102, 0, null, 7);
  check(rect(11, 11), [], 11, 11, null, null, 0);
  check(rect(12.4, 79.8), [], 12, 80, 12);
});

test('ties give one stable guide per axis, independent of array order', () => {
  const other = rect(106, 166, 120, 80);
  for (const list of [[peer, other], [other, peer]]) {
    check(rect(103, 163), list, 100, 160, 100, 160);
    check(rect(104, 164), list, 106, 166, 106, 166);
  }
});
