import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parse } from '@vue/compiler-sfc';
import { h } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { agentHistoryEvents } from '../src/agentSessionHistory';
import { sessionProgressRows, webChatHistory, webChatTimeline } from '../../src/plugins/io.rabiroute.manager.persona/web/persona/agentWebChatHistory';

const envelope = (body: unknown) =>
  `<send_user_message_question_reply> ${JSON.stringify(body)} </send_user_message_question_reply>`;
const native = (sequence: number, message: string) =>
  ({ sequence, record: { type: 'event_msg', payload: { type: 'user_message', message } } });

test('Codex renders each native question next to its answer once, with or without progress', async () => {
  const replies = [
    { question: '使用哪个目录？', answer: '本机 <测试>\n保留 & 符号' },
    { question: '还要生成报告吗？', answer: '只生成摘要' }
  ];
  const raw = envelope(replies.map((item, index) => ({
    questionItemId: JSON.stringify(['request_user_input_async', 'call_example', index]), ...item
  })));
  const entries = [
    native(1, raw),
    { sequence: 2, record: { type: 'response_item', payload: { type: 'message', role: 'user',
      content: [{ type: 'input_text', text: raw }, { type: 'input_file', filename: 'notes.txt' }] } } },
    { sequence: 3, record: { type: 'response_item', payload: { type: 'message', role: 'assistant',
      phase: 'commentary', content: 'Preparing' } } }
  ];
  const events = agentHistoryEvents('codex', { includesProgress: true, entries });
  const source = new URL('../../src/plugins/io.rabiroute.manager.persona/web/components/SessionQuestionReply.vue', import.meta.url);
  const { descriptor } = parse(readFileSync(source, 'utf8'));
  for (const progress of [false, true]) {
    const timeline = webChatTimeline(webChatHistory('codex', events, [], progress), []);
    const rows = sessionProgressRows(timeline.messages, true);
    assert.equal(rows.length, progress ? 2 : 1);
    assert.equal(rows[0]?.id, 'codex:1');
    assert.equal(rows[0]?.text, raw);
    assert.deepEqual(rows[0]?.replies, replies);
    assert.equal(rows[0]?.attachments?.[0]?.name, 'notes.txt');
    const html = await renderToString(h({ props: ['replies'], template: descriptor.template!.content }, { replies: rows[0]?.replies }));
    assert.match(html, /使用哪个目录？.*本机 &lt;测试&gt;\n保留 &amp; 符号.*还要生成报告吗？.*只生成摘要/s);
    assert.doesNotMatch(html, /questionItemId|call_example|send_user_message_question_reply/);
  }
});

test('desktop prompts, malformed records and literal examples stay independent', () => {
  const raw = envelope([{ answer: '原样显示' }]);
  const examples = [
    'ordinary text', 'Here is an example:\n' + raw, raw + '\nAnother question',
    '\x60\x60\x60xml\n' + raw + '\n\x60\x60\x60', '    ' + raw,
    raw.replace('[', ''), raw.slice(0, -1), envelope([]), envelope({ answer: 'object' }),
    envelope([{ answer: 'partial' }, null]), envelope([{ answer: ' ' }]), envelope([{ question: [], answer: 1 }])
  ];
  const entries = [...examples, '## My request:\r\n' + raw + '\r\n'].map((text, index) => native(index, text));
  const events = agentHistoryEvents('codex', { entries });
  const rows = webChatHistory('codex', events, []).messages;
  assert.deepEqual(rows.slice(0, -1).map(row => row.text), examples);
  assert.ok(rows.slice(0, -1).every(row => !row.replies));
  assert.equal(rows.at(-1)?.replies?.[0]?.answer, '原样显示');
});

test('assistant examples, other providers and messages sent in WebChat stay literal', () => {
  const raw = envelope([{ question: 'Q', answer: 'A' }]);
  const deliveryId = 'webchat-' + 'a'.repeat(32);
  const web = `## 消息源\n- 消息端：WebChat\n- 会话类型：agent_session\n- 消息 ID：${deliveryId}\n\n## 消息内容\n${raw}`;
  const entries = [
    { sequence: 1, record: { type: 'event_msg', payload: { type: 'task_complete', last_agent_message: raw } } },
    native(2, web)
  ];
  const rows = webChatHistory('codex', agentHistoryEvents('codex', { entries }), []).messages;
  assert.deepEqual(rows.map(row => row.text), [raw, raw]);
  assert.ok(rows.every(row => !row.replies));
  assert.equal(rows[1]?.progress?.deliveryId, deliveryId);
  const other = agentHistoryEvents('example', { entries: [{ sequence: 1, record: { type: 'message', role: 'user', content: raw } }] });
  assert.equal(webChatHistory('example', other, []).messages[0]?.replies, undefined);
});
