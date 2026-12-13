import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import { transcriptTimeline } from '../../../../packages/assistant-runtime/src/chat-time.js';

const assets = new URL('../app/src/main/assets/mobile-assistant/', import.meta.url);
const entry = await readFile(new URL('entry.js', assets), 'utf8');
const markup = await readFile(new URL('index.html', assets), 'utf8');
const styles = await readFile(new URL('screen.css', assets), 'utf8');
const start = entry.indexOf('const backgroundSheet');
const end = entry.indexOf('function renderConversationControls', start);
assert.ok(start >= 0 && end > start);
const backgroundPanel = new vm.Script(entry.slice(start, end));

function open() {
  const now = new Date(2026, 11, 12, 12);
  class Clock extends Date { constructor() { super(now.getTime()); } }
  const sheet = { scrollTop: 0, clientHeight: 80, scrollHeight: 0 };
  const window = {};
  const handlers = new Map();
  let reads = 0, renders = 0, rows = [];
  const backgroundDock = { open: false, addEventListener: (kind, listener) => handlers.set(kind, listener) };
  const backgroundEmpty = { hidden: false };
  const context = {
    window, Date: Clock, visible: true, enabled: true, displayedBackground: '', transcriptTimeline,
    refreshBackground: () => { reads++; },
    document: { documentElement: { lang: 'zh-CN' }, createElement(tag) {
      const children = [];
      return { tag, children, append: node => children.push(node) };
    } },
    ui: { backgroundDock, backgroundEmpty, backgroundRows: {
      closest(selector) { assert.equal(selector, '.background-sheet'); return sheet; },
      replaceChildren(...children) { rows = children; renders++; sheet.scrollHeight = children.length * 60; },
    } },
  };
  backgroundPanel.runInNewContext(context);
  return { now, sheet, backgroundEmpty, context, publish: window.mobileBackgroundTranscripts,
    toggle(value) { backgroundDock.open = value; handlers.get('toggle')(); },
    get reads() { return reads; }, get renders() { return renders; }, get rows() { return rows; } };
}

test('background transcript layout groups the actual WebView rows and preserves the reading position', () => {
  assert.match(markup, /class="background-sheet"[\s\S]*?id="backgroundRows"/);
  assert.match(styles, /\.background-sheet time\s*\{[^}]*display:block;[^}]*text-align:center;/);
  const fixture = open();
  const time = fixture.now.getTime();
  const rows = [
    { text: 'fourth', time }, { text:'third', time:time-60_000 },
    { text:'second', time:time-120_000 }, { text:'first', time:time-900_000 },
  ];
  fixture.publish(rows);
  assert.equal(fixture.renders, 0);
  fixture.toggle(true);
  assert.equal(fixture.reads, 1);
  fixture.publish(rows);
  assert.deepEqual(Array.from(fixture.rows, row => row.children.at(-1).textContent), ['first','second','third','fourth']);
  assert.equal(fixture.rows.filter(row => row.children[0].tag === 'time').length, 2);
  assert.equal(fixture.rows[0].children[0].dateTime, new Date(rows[3].time).toISOString());
  assert.equal(fixture.sheet.scrollTop, fixture.sheet.scrollHeight);
  assert.equal(fixture.backgroundEmpty.hidden, true);
  fixture.publish(rows);
  assert.equal(fixture.renders, 1);
  fixture.sheet.scrollTop = 24;
  fixture.publish([{ text:'fifth',time:time+60_000 }, ...rows]);
  assert.equal(fixture.sheet.scrollTop, 24);
  fixture.toggle(false);
  fixture.toggle(true);
  assert.equal(fixture.sheet.scrollTop, fixture.sheet.scrollHeight);
  fixture.context.visible = false;
  fixture.publish([]);
  assert.equal(fixture.renders, 2);
});
