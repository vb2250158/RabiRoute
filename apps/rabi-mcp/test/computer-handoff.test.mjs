import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { computerHandoffHtml, readComputerHandoff } from '../lib/computer-handoff.mjs';

const card = { kind: 'rabi.computer-handoff.v1', name: 'Local fixture', instanceId: 'local', status: 'online',
  url: 'http://127.0.0.1:12345/#/device-link?instanceId=local&view=remote' };

function widget(writeText) {
  const out = [], timers = new Map(), elements = {};
  const parent = { postMessage: msg => out.push(msg) };
  let receive, resize, height = 122.25;
  const window = {
    addEventListener(type, fn) { if (type === 'message') receive = fn; },
    removeEventListener() { receive = undefined; }
  };
  for (const [, id] of computerHandoffHtml.matchAll(/\bid="([^"]+)"/g)) {
    elements[id] = {
      setAttribute(key, value) { this[key] = value; },
      addEventListener(type, fn) { this[type] = fn; },
      select() { this.selected = true; }, focus() { this.focused = true; }
    };
  }
  const document = { documentElement: { style: {} }, getElementById: id => elements[id],
    body: { getBoundingClientRect: () => ({ height }) } };
  runInNewContext(computerHandoffHtml.match(/<script>([\s\S]+)<\/script>/)[1], {
    URL, window, document, parent, navigator: { language: 'zh-CN', clipboard: { writeText } },
    setTimeout(fn, delay) { timers.set(fn, delay); return fn; }, clearTimeout(fn) { timers.delete(fn); },
    ResizeObserver: class { constructor(fn) { resize = fn; } observe() {} disconnect() { resize = undefined; } }
  });
  const send = (data, source = parent) => receive?.({ source, data: { jsonrpc: '2.0', ...data } });
  send({ id: 1, result: { hostContext: { theme: 'dark' } } });
  const show = value => send({ method: 'ui/notifications/tool-result', params: { structuredContent: { ok: true, card: value } } });
  show(card);
  return { ...elements, out, send, show, timers, document, resize(value) { height = value; resize?.(); } };
}

test('only an explicit click asks the host to locate the computer; acknowledgement is not control', () => {
  const ui = widget();
  assert.equal(ui.url.value, card.url);
  assert.match(ui.step.textContent, /登录.*远程控制/);
  assert.equal(ui.out.some(m => m.method === 'ui/open-link'), false);
  ui.open.click();
  ui.open.click();
  assert.equal(ui.out.filter(m => m.method === 'ui/open-link').length, 1);
  const { id, params } = ui.out.at(-1);
  assert.equal(params.url, card.url);
  assert.equal(ui.open.disabled, true);
  assert.match(ui.notice.textContent, /正在/);
  ui.send({ id, result: {} }, {});
  assert.equal(ui.open.disabled, true);
  ui.send({ id, result: {} });
  assert.match(ui.notice.textContent, /若未看到网页/);
  assert.equal(ui.open.disabled, false);
  assert.equal(ui.timers.size, 0);
  assert.equal(ui.url.value, card.url);
  assert.ok(!ui.out.some(m => /control|execute|tools/.test(m.method)));
});

test('silence, late response and both refusal shapes leave a usable URL', () => {
  const ui = widget();
  ui.open.click();
  const first = ui.out.at(-1).id;
  const [[timeout, delay]] = ui.timers;
  assert.equal(delay, 4000);
  timeout();
  assert.match(ui.notice.textContent, /未收到/);
  assert.equal(ui.open.disabled, false);
  for (const reply of [{ error: { code: -1 } }, { result: { isError: true } }]) {
    ui.open.click();
    ui.send({ id: first, result: {} });
    assert.equal(ui.open.disabled, true);
    ui.send({ id: ui.out.at(-1).id, ...reply });
    assert.match(ui.notice.textContent, /未能打开/);
    assert.equal(ui.url.value, card.url);
    assert.equal(ui.fallback.hidden, false);
    assert.equal(ui.timers.size, 0);
  }
});

test('copy works without host support and clipboard denial selects the exact URL', async () => {
  let copied;
  const ui = widget(async value => { copied = value; });
  await ui.copy.click();
  assert.equal(copied, card.url);
  assert.match(ui.notice.textContent, /已复制/);
  const denied = widget(async () => { throw Error('denied'); });
  await denied.copy.click();
  assert.ok(denied.url.selected && denied.url.focused);
  assert.match(denied.notice.textContent, /手动复制/);
  assert.equal(denied.url.value, card.url);
});

test('invalid, cancelled and replaced cards discard stale responses and timers', async () => {
  let release;
  const ui = widget(() => new Promise(resolve => { release = resolve; }));
  ui.open.click();
  const id = ui.out.at(-1).id;
  const copying = ui.copy.click();
  ui.show({ ...card, url: 'javascript:void(0)' });
  ui.send({ id, result: {} });
  release();
  await copying;
  assert.equal(ui.url.value, '');
  assert.equal(ui.timers.size, 0);
  assert.match(ui.notice.textContent, /重新获取/);
  assert.equal(ui.open.hidden, true);
  ui.show(card);
  ui.send({ method: 'ui/notifications/tool-cancelled' });
  assert.equal(ui.fallback.hidden, true);
  ui.show(card);
  ui.open.click();
  ui.send({ id: 5, method: 'ui/resource-teardown' });
  assert.equal(ui.timers.size, 0);
  assert.equal(ui.url.value, '');
});

test('card reports rounded-up content height only on change and follows locale/theme', () => {
  const ui = widget();
  assert.equal(ui.out.at(-1).params.height, 123);
  const count = ui.out.length;
  ui.resize(122.75);
  assert.equal(ui.out.length, count);
  ui.resize(169.125);
  assert.equal(ui.out.at(-1).params.height, 170);
  ui.send({ method: 'ui/notifications/host-context-changed', params: { locale: 'en-US', theme: 'light' } });
  assert.equal(ui.document.documentElement.style.colorScheme, 'light');
  assert.equal(ui.open.textContent, 'Open device page');
  assert.match(ui.step.textContent, /Remote control/);
});

test('the fallback only uses the verified directory identity and a navigation-only path', async () => {
  const args = { instanceId: 'local', ownerDeviceId: 'fixture (1)' };
  const endpoint = { meta: { applicationGenerationId: 'g', managerInstanceId: 'm' }, managerUrl: 'http://127.0.0.1:12345' };
  const read = webPath => readComputerHandoff(args, undefined, {
    endpointSession: { ensure: async () => endpoint },
    client: { operations: { call: async () => ({ ok: true, data: { data: { ...card, ...args, webPath } } }) } }
  });
  const path = '/#/device-link?instanceId=local&view=remote&deviceId=fixture+(1)';
  const good = await read(path);
  assert.ok(good.markdown.includes(good.card.url));
  assert.match(good.card.url, /fixture\+%281%29/);
  for (const bad of [path.replace('local', 'wrong'), path.replace('fixture', 'other'), path + '&start=1', path + '&instanceId=local']) {
    assert.equal((await read(bad)).ok, false);
  }
});
