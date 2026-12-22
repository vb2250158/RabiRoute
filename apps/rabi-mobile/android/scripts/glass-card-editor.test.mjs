import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { chromium } from 'playwright';

const html = readFileSync(new URL('../app/src/main/assets/glass-widgets.html', import.meta.url), 'utf8');
const executablePath = process.env.RABIROUTE_QA_CHROMIUM ||
  [chromium.executablePath(), 'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(existsSync);

// Keep package parsing and approval on the native side. Model a rejected preview by withholding reloadCards.
function mockEditor() {
  const sample = { id: 'card-1', name: '今日进度', version: 1, title: '08:00 · 周三', text: '今天已过 33%', progress: 33 };
  const other = { id: 'card-2', name: '电量 <b>状态</b>', version: 1, title: '电池', text: '<svg> & 98%', progress: -1 };
  window.bridge = {
    installed: [], layout: '[{"k":"clock","x":12,"y":50}]', policy: { always:true },
    ready() {}, load() { return this.layout; }, loadDisplay() { return JSON.stringify(this.policy); },
    saveWithDisplay(items, policy) { this.layout = items; this.policy = JSON.parse(policy); return true; },
    cards() { return JSON.stringify(this.installed); },
    copyCardPrompt() { this.copied = true; },
    installCard(raw) {
      this.raw = raw;
      if (raw.includes('"id":"day"')) this.installed.push(sample);
      else if (raw.includes('battery')) this.installed.push(other);
      else if (raw === 'update') Object.assign(sample, { version: 2, title: '新标题', progress: 75 });
      else return;
      window.reloadCards();
    },
    removeCard(id) {
      this.installed = this.installed.filter(c => c.id !== id);
      window.reloadCards();
    }
  };
  window.GlassEditor = window.bridge;
}

test('custom glass components install, edit, update in place, restore and uninstall independently', async t => {
  const browser = await chromium.launch({ executablePath });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width:390, height:844 }, locale:'zh-CN' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(3500);
  await page.evaluate(mockEditor);
  await page.setContent(html);
  const click = selector => page.locator(selector).click();
  const draft = () => page.evaluate(() => JSON.parse(pack()));
  const card = id => page.locator('#widgets [data-id="card-' + id + '"]');
  assert.equal(await page.locator('#library .tile').count(), 11);
  await click('#customCards');
  await click('#copyCardPrompt');
  assert.ok(await page.evaluate(() => bridge.copied));
  await page.fill('#cardSource', 'broken');
  await click('#previewCard');
  assert.equal(await page.inputValue('#cardSource'), 'broken');
  assert.equal(await page.locator('[data-add]').count(), 0);
  await page.fill('#cardSource', '');
  await click('#cardExample');
  await click('#previewCard');
  assert.equal(await page.inputValue('#cardSource'), '');
  assert.ok(await page.locator('#save').isDisabled());
  await click('[data-add="card-1"]');
  assert.match(await card(1).textContent(), /今天已过 33%/);
  await click('#detail [data-field=scale][data-val="75"]');
  assert.equal(await card(1).textContent(), '08:00 · 周三');
  await click('#detail [data-field=scale][data-val="115"]');
  await click('#detail [data-field=align][data-val="0"]');
  const before = await draft();
  await click('#customCards');
  assert.ok(await page.locator('[data-uninstall="card-1"]').isDisabled());
  await page.fill('#cardSource', 'update');
  await click('#previewCard');
  assert.deepEqual(await draft(), before);
  assert.match(await card(1).textContent(), /^新标题/);
  const reply = '组件已生成\n```rabi-glass\n{"id":"battery"}\n```';
  await page.fill('#cardSource', reply);
  await click('#previewCard');
  assert.equal(await page.evaluate(() => bridge.raw), reply);
  await click('#dismissCards');
  await click('#close');
  await click('#search');
  await page.fill('#filter', '电量 <b>');
  assert.equal(await page.locator('#library .tile').count(), 1);
  await click('#library [data-id="card-2"]');
  assert.equal(await card(2).textContent(), '电池<svg> & 98%');
  assert.equal(await card(2).locator('svg').count(), 0);
  await click('#conditions');
  assert.equal(await page.locator('#ruleArea [data-id="card-2"]').getAttribute('aria-expanded'), 'true');
  await click('#ruleArea [data-value="event"]');
  await click('#doneDisplay');
  await click('#save');
  const state = await page.evaluate(() => ({ layout:JSON.parse(bridge.layout), rules:bridge.policy.rules }));
  assert.deepEqual(state.layout.map(i => i.id || i.k), ['clock','card-1','card-2']);
  assert.equal(state.rules['card-1'].mode, 'pin');
  assert.equal(state.rules['card-2'].mode, 'event');
  assert.ok(state.layout.every(i => !('title' in i || 'name' in i || 'progress' in i)));

  // Recreate the entire WebView with only the serialized native state.
  const restored = await page.evaluate(() => ({ layout:bridge.layout, policy:bridge.policy, installed:bridge.installed }));
  await page.goto('about:blank');
  await page.evaluate(mockEditor);
  await page.evaluate(saved => Object.assign(bridge, saved), restored);
  await page.setContent(html);
  assert.deepEqual(await draft(), state.layout);
  await click('#library [data-id="card-1"]');
  assert.equal((await draft()).length, 3);
  await click('#remove');
  await click('#customCards');
  assert.ok(await page.locator('[data-uninstall="card-1"]').isDisabled());
  await click('#dismissCards');
  await click('#save');
  await click('#customCards');
  await click('[data-uninstall="card-1"]');
  await click('#dismissCards');
  assert.equal(await page.locator('#library [data-id="card-1"]').count(), 0);
  assert.ok(await page.locator('#undo').isDisabled());
  assert.deepEqual((await draft()).map(i => i.id || i.k), ['clock','card-2']);

  await page.setViewportSize({ width:320, height:640 });
  await page.emulateMedia({ colorScheme:'dark' });
  await click('#customCards');
  await click('#cardExample');
  await click('#previewCard');
  assert.ok(await page.locator('#cardManager').evaluate(el => el.scrollWidth === el.clientWidth));
  await click('#dismissCards');
  const tile = page.locator('#library [data-id="card-1"]');
  await tile.dragTo(page.locator('#canvas'), { targetPosition:{ x:146, y:98 } });
  const moved = await draft();
  assert.equal(moved.length, 3);
  assert.equal(moved[2].id, 'card-1');
  assert.notDeepEqual([moved[2].x,moved[2].y], [12,80]);
  await click('#undo');
  assert.deepEqual((await draft()).map(i => i.id || i.k), ['clock','card-2']);
  assert.deepEqual(errors, []);
});
