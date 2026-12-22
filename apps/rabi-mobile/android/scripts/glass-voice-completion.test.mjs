import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const html = readFileSync(new URL('../app/src/main/assets/glass-widgets.html', import.meta.url), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

// Run the shipped WebView script with a controlled clock and no Android or browser installation.
function editor({ native = true, reduceMotion = false, policy = null, voiceTarget, agent = false } = {}) {
  let now = 100000;
  const elements = new Map();
  const timers = new Map();
  function element() {
    return {
      classList: { contains: () => false, toggle() {}, add() {}, remove() {} },
      style: { setProperty() {} }, dataset: {}, children: [], value: '', textContent: '',
      setAttribute() {}, getAttribute() {}, removeAttribute() {}, addEventListener() {},
      querySelector: selector => selector === '.voiceFace' && voiceTarget ? voiceTarget : element(),
      querySelectorAll: () => [], getBoundingClientRect: () => ({}),
      append() {}, insertBefore() {}, replaceWith() {}, remove() {}, blur() {},
      getContext: () => ({ measureText: s => ({ width: Array.from(s).length * 14 }) }),
      get firstElementChild() { return element(); },
      get lastElementChild() { return element(); }
    };
  }
  const env = {
    Date: class extends Date { static now() { return now; } },
    document: {
      body: element(), documentElement: element(), createElement: element, createElementNS: element,
      addEventListener() {}, querySelectorAll: () => [],
      getElementById(id) {
        if (!elements.has(id)) elements.set(id, element());
        return elements.get(id);
      }
    },
    GlassEditor: native ? {
      ready() {}, loadDisplay: () => JSON.stringify(policy),
      load: () => agent ? '[{"k":"agent","x":12,"y":96}]'
        : '[{"k":"voice","x":125,"y":320},{"k":"completed","x":164,"y":80},{"k":"question","x":12,"y":448}]'
    } : undefined,
    matchMedia: () => ({ matches: reduceMotion, addEventListener() {} }),
    localStorage: { getItem: () => null }, ResizeObserver: class { observe() {} },
    addEventListener() {}, requestAnimationFrame() {}, scrollTo() {},
    setTimeout(fn, delay) { timers.set(fn, now + delay); return fn; },
    clearTimeout(fn) { timers.delete(fn); }
  };
  env.window = env;
  const ui = runInNewContext(script + '\n;({make,widget,applyStatus,paintVoice,showSamples,initialRule,currentPolicy,holdOptions,baseWidth,baseHeight,draw,pick,pack,agentNode:()=>nodes.get("agent")?.node})', env);
  return {
    ...ui,
    advance(ms) {
      now += ms;
      for (const [fn, end] of [...timers]) if (end <= now) { timers.delete(fn); fn(); }
    },
    after: ms => now + ms,
    render: (k, options = {}, sample = false) => ui.widget({ ...ui.make(k), ...options }, false, sample),
    samples: () => elements.get('samples').innerHTML
  };
}

test('native Agent preview updates without a glass connection and distinguishes unknown from idle', () => {
  const ui = editor({ agent: true });
  const label = () => ui.render('agent');
  assert.match(label(), /读取中/);
  let node = ui.agentNode();
  assert.ok(node);
  for (const [agentSync, hint] of [['offline','电脑离线'],['unavailable','暂不可用'],['signedOut','请登录']]) {
    ui.applyStatus({ status:'unknown', count:0, agentSync });
    assert.ok(label().includes(hint));
    assert.doesNotMatch(label(), /空闲|等待同步/);
    assert.notEqual(ui.agentNode(), node);
    node = ui.agentNode();
  }
  const running = { status:'working', count:2, partial:true, index:1, titles:['One <2>', 'Task B'] };
  ui.applyStatus(running);
  assert.match(label(), />2\+</);
  assert.match(label(), /One &lt;2&gt;/);
  assert.match(ui.render('agent', { rows:2 }), /Task B/);
  node = ui.agentNode();
  ui.applyStatus({ ...running, glassLevel:88 });
  assert.equal(ui.agentNode(), node);
  ui.applyStatus({ status:'idle', count:0 });
  assert.match(label(), /空闲/);
  assert.doesNotMatch(label(), /Task B|读取中/);
});

test('glasses, preview, mobile assistant and desktop use the same paper and pen paths', () => {
  const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
  const java = read('../shared/src/main/java/com/rabi/link/protocol/GlassVoice.java');
  const phone = read('../app/src/main/assets/mobile-assistant/index.html');
  const desktop = read('../../../../src/plugins/io.rabiroute.manager.voice-assistant/web/BackgroundTranscript.jsx');
  const ui = editor();
  ui.applyStatus({ voiceStatus: 'transcribing', voiceSeq: 1, voiceExpiresAt: ui.after(15000) });
  const mark = ui.render('voice');
  for (const part of ['PAGE', 'PEN']) {
    const path = java.match(new RegExp(part + '\\s*=\\s*"([^"]+)"'))?.[1];
    assert.ok(path, 'GlassVoice.' + part);
    assert.ok(mark.includes('d="' + path + '"'), 'preview ' + part);
    assert.ok(phone.includes('d="' + path + '"'), 'mobile assistant ' + part);
    assert.ok(desktop.includes("d:'" + path + "'"), 'desktop ' + part);
  }
});

test('new transient widgets trigger for 5s; saved pins and custom durations take precedence', () => {
  const fresh = editor({ policy: { mode: 'event', rules: {} } });
  for (const key of ['voice', 'completed', 'question']) {
    const rule = fresh.currentPolicy().rules[key];
    assert.equal(rule.mode, 'event');
    assert.equal(rule.seconds, 5);
  }
  const rules = { voice: { mode: 'pin', seconds: 3 }, completed: { mode: 'event', seconds: 17 }, question: { mode: 'pin', seconds: 10 } };
  const existing = editor({ policy: { mode: 'event', rules } });
  assert.deepEqual(structuredClone(existing.currentPolicy().rules), rules);
  assert.match(existing.holdOptions(existing.make('completed')), /data-val="17" class="on"/);
});

test('voice replaces the pen with escaped graphemes and preserves timing on heartbeats and redraws', () => {
  const ui = editor(), voice = { ...ui.make('voice'), x: 125 };
  const target = {};
  const paint = () => { ui.paintVoice(voice, target); return target.innerHTML; };
  assert.equal(paint(), '');
  ui.applyStatus({ voiceStatus: 'transcribing', voiceSeq: 1, voiceExpiresAt: ui.after(15000) });
  const icon = paint();
  assert.match(icon, /va-writing-pen/);
  assert.doesNotMatch(icon, /<text|正在收音|聆听/);
  const final = { voiceStatus: 'final', voiceSeq: 2, voiceText: '👩‍💻é人<&>', voiceExpiresAt: ui.after(5000) };
  ui.applyStatus(final);
  const first = paint();
  assert.match(first, />👩‍💻</);
  assert.doesNotMatch(first, /va-writing-pen/);
  ui.advance(32);
  assert.match(target.innerHTML, />👩‍💻é</);
  ui.applyStatus(final);
  ui.draw();
  const second = paint();
  assert.match(second, />👩‍💻é</);
  assert.equal(first.match(/ x="([^"]+)"/)[1], second.match(/ x="([^"]+)"/)[1]);
  ui.advance(480);
  ui.applyStatus({ ...final, voiceSeq: 1, voiceText: 'old' });
  assert.match(paint(), /人&lt;&amp;&gt;/);
  assert.doesNotMatch(ui.render('voice', { scale: 75 }), /<text|va-writing-pen/);
  ui.advance(5000);
  assert.equal(paint(), '');
});

test('reduced motion shows each full page; removed fields and clear both hide stale text', () => {
  const ui = editor({ reduceMotion: true });
  ui.applyStatus({ voiceStatus: 'final', voiceText: '一'.repeat(30) + '二'.repeat(30), voiceSeq: 1, voiceExpiresAt: ui.after(4000) });
  assert.match(ui.render('voice'), /一{15}/);
  ui.advance(2000);
  assert.match(ui.render('voice'), /二{15}/);
  ui.applyStatus({});
  assert.doesNotMatch(ui.render('voice'), /<text|va-writing-pen/);
  ui.applyStatus({ voiceStatus: 'transcribing', voiceSeq: 2, voiceExpiresAt: ui.after(15000) });
  assert.match(ui.render('voice'), /va-writing-pen/);
  ui.applyStatus({ voiceStatus: 'clear', voiceSeq: 3, voiceExpiresAt: 0 });
  assert.doesNotMatch(ui.render('voice'), /<text|va-writing-pen/);
});

test('live capture follows measured levels from silence to loud without replacing the microphone', () => {
  const rects = Array.from({ length: 5 }, () => ({ setAttribute(key, value) { this[key] = value; } }));
  const node = { querySelectorAll: () => rects };
  const ui = editor({ voiceTarget: node });
  ui.applyStatus({ voiceLevel: 0 });
  const first = node.innerHTML;
  assert.match(first, /class="voiceCapture" transform="translate\(115 32\)"/);
  assert.match(first, /translate\(-23 -12\) scale\(1\)/);
  assert.equal((first.match(/class="voiceBar"/g) || []).length, 5);
  assert.equal((first.match(/width="2.2" height="3" rx="1.1"/g) || []).length, 5);
  assert.doesNotMatch(first, /<text|正在收音|聆听/);
  for (const level of [5, 10, 0]) {
    ui.applyStatus({ voiceLevel: level });
    assert.equal(node.innerHTML, first);
    const heights = [7, 15, 21, 13, 6].map(n => 3 + level * n / 10);
    assert.deepEqual(rects.map(r => r.height), heights);
    assert.deepEqual(rects.map(r => r.y), heights.map(h => -h / 2));
  }
  for (const voiceLevel of [-1, undefined, null, '0', 11]) {
    ui.applyStatus({ voiceLevel });
    assert.doesNotMatch(ui.render('voice'), /voiceCapture|<text/);
  }
});

test('pen and transcript take priority, then fall back to current volume or hide on stop', () => {
  const ui = editor({ reduceMotion: true });
  const writing = { voiceLevel: 5, voiceStatus: 'transcribing', voiceSeq: 1, voiceExpiresAt: ui.after(1000) };
  ui.applyStatus(writing);
  assert.match(ui.render('voice'), /va-writing-pen/);
  assert.doesNotMatch(ui.render('voice'), /voiceCapture/);
  ui.advance(1000);
  assert.match(ui.render('voice'), /height="13.5"/);
  const final = { voiceLevel: 0, voiceStatus: 'final', voiceText: '整理会议', voiceSeq: 2, voiceExpiresAt: ui.after(3000) };
  ui.applyStatus(final);
  ui.applyStatus({ ...final, voiceLevel: 10 });
  assert.match(ui.render('voice'), /整理会议/);
  assert.doesNotMatch(ui.render('voice'), /voiceCapture|va-writing-pen/);
  const target = {};
  ui.paintVoice(ui.make('voice'), target);
  ui.advance(3000);
  assert.match(target.innerHTML, /height="24"/);
  ui.applyStatus({ voiceLevel: 0, voiceSeq: 3, voiceStatus: 'clear' });
  assert.match(ui.render('voice', { scale: 75 }), /voiceCapture/);
  ui.applyStatus({ voiceLevel: -1 });
  assert.doesNotMatch(ui.render('voice'), /voiceCapture|va-writing-pen|<text/);
});

test('gallery and standalone examples transition from capture to pen to text independently of live content', () => {
  const ui = editor({ native: false });
  const start = ui.render('voice');
  assert.match(start, /voiceCapture/);
  ui.advance(500);
  assert.notEqual(ui.render('voice'), start);
  ui.advance(1000);
  assert.match(ui.render('voice'), /va-writing-pen/);
  ui.advance(1500);
  assert.match(ui.render('voice'), />帮</);
  ui.advance(480);
  assert.match(ui.render('voice'), /帮我整理刚才的会议/);
  ui.showSamples();
  assert.match(ui.samples(), /voiceCapture/);
  assert.match(ui.samples(), /data-kind="completed"/);
  ui.advance(1500);
  assert.match(ui.render('voice', {}, true), /va-writing-pen/);
  ui.advance(2000);
  assert.match(ui.render('voice', {}, true), /帮我整理刚才的会议/);
});

test('completion is a singleton with a standard capsule, source on large and two title rows on detailed', () => {
  const ui = editor(), rule = ui.initialRule(ui.make('completed'));
  assert.equal(rule.mode, 'event');
  assert.equal(rule.seconds, 5);
  ui.pick('completed');
  assert.equal(JSON.parse(ui.pack()).filter(i => i.k === 'completed').length, 1);
  assert.doesNotMatch(ui.render('completed'), /taskCheck/);
  const event = {
    completedSeq: 1, completedExpiresAt: ui.after(5000), completedTitle: '任务<&>和很长的标题'.repeat(4),
    completedSource: '开发机 · Codex', completedProvider: 'codex'
  };
  ui.applyStatus(event);
  for (const [scale, height] of [[75, 40], [90, 44], [100, 44], [115, 64], [130, 90]]) {
    const output = ui.render('completed', { scale });
    assert.equal(ui.baseHeight({ ...ui.make('completed'), scale }), height);
    assert.equal(ui.baseWidth({ ...ui.make('completed'), scale }), ui.baseWidth({ ...ui.make('question'), scale }));
    assert.match(output, /<circle cx="12" cy="12" r="12"/);
    assert.match(output, /M4 12l5 5L20 6/);
    assert.equal(output.includes('data-provider="codex"'), scale >= 115);
    assert.equal(output.includes('开发机 · Codex'), scale >= 115);
    assert.equal((output.match(/pcText title/g) || []).length, scale === 75 ? 0 : scale === 130 ? 2 : 1);
  }
  ui.advance(320);
  ui.applyStatus({ ...event, completedTitle: 'old' });
  const card = ui.render('completed');
  assert.match(card, /任务&lt;&amp;&gt;/);
  assert.match(card, /-320ms/);
  ui.advance(5000);
  assert.doesNotMatch(ui.render('completed'), /taskCheck/);
  ui.applyStatus({});
  ui.applyStatus({ completedSeq: 2, completedExpiresAt: ui.after(5000) });
  assert.match(ui.render('completed'), /taskCheck/);
  assert.doesNotMatch(ui.render('completed'), /<text/);
  ui.applyStatus({});
  assert.doesNotMatch(ui.render('completed'), /taskCheck/);
});

test('pending question keeps the former standard footprint and renders at most two non-interactive options', () => {
  const ui = editor();
  const question = JSON.parse(ui.pack()).find(i => i.k === 'question');
  assert.deepEqual([question.x, question.y, ui.baseWidth(question), ui.baseHeight(question)], [12, 448, 304, 64]);
  const event = {
    questionSeq: 1, questionExpiresAt: ui.after(5000), questionText: '接下来先处理哪一项？'.repeat(4),
    questionOptions: ['<界面>', '文档', '第三项']
  };
  assert.doesNotMatch(ui.render('question'), /<text|answerLabel/);
  ui.applyStatus(event);
  for (const [scale, height] of [[75, 40], [90, 44], [100, 64], [115, 98], [130, 120]]) {
    const card = ui.render('question', { scale });
    assert.equal(ui.baseHeight({ ...question, scale }), height);
    assert.equal((card.match(/answerLabel/g) || []).length, scale >= 100 ? 2 : 0);
    assert.equal(card.includes('Agent 待答'), scale >= 115);
    assert.equal((card.match(/pcText title/g) || []).length, scale === 75 ? 0 : scale === 130 ? 2 : 1);
    assert.doesNotMatch(card, /第三项|<button|onclick|<界面>/);
    if (scale >= 100) {
      assert.match(card, /&lt;界面&gt;/);
      assert.match(card, />\+1</);
    }
  }
  ui.applyStatus({ ...event, questionSeq: 2, questionOptions: [] });
  assert.match(ui.render('question'), /Agent 待答/);
  ui.applyStatus({});
  assert.doesNotMatch(ui.render('question'), /<text|answerLabel/);
  ui.applyStatus({ ...event, questionSeq: 3, questionText: '' });
  assert.match(ui.render('question'), /class="mark"/);
  assert.doesNotMatch(ui.render('question'), /<text|answerLabel/);
  ui.advance(5000);
  assert.doesNotMatch(ui.render('question'), /class="mark"/);
});
