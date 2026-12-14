import test from 'node:test';
import assert from 'node:assert/strict';
import { chatMarkdown } from '../src/chatMarkdown';
import { agentHistoryEvents, agentHistoryMessages } from '../src/agentSessionHistory';

test('chat Markdown renders formatting and GIFs without accepting active markup', () => {
  const html = chatMarkdown('**check**\n\n- one\n- two\n\n![demo](https://example.org/demo.gif)\n\n<script>x()</script>\n[x](javascript:alert(1))');
  assert.match(html, /<strong>check<\/strong>/);
  assert.match(html, /<ul>/);
  assert.match(html, /<img [^>]+demo\.gif/);
  assert.doesNotMatch(html, /<script|href="javascript:/);
  assert.doesNotMatch(chatMarkdown('![bad](file:///private.png)'), /<img/);
});

test('Codex keeps one visible message with attachments across the two streams', () => {
  const entries = [
    { sequence: 1, record: { type:'event_msg', payload: { type:'user_message', message:'look' } } },
    { sequence: 2, record: { type:'response_item', payload: { type:'message', role:'user', content:[
      {type:'input_text',text:'look'}, {type:'input_image', image_url:'https://example.org/demo.gif'},
      {type:'input_file',filename:'report.pdf',file_url:'file:///private.pdf'}
    ] } } },
    { sequence: 3, record: { type:'response_item', payload: { type:'message', role:'assistant', phase:'commentary', content:[
      {type:'image',url:'https://example.org/private.gif'}
    ] } } }
  ];
  const messages = agentHistoryMessages('codex', agentHistoryEvents('codex', { entries }));
  assert.equal(messages.length,1);
  assert.equal(messages[0]?.attachments?.[0]?.url, 'https://example.org/demo.gif');
  assert.equal(messages[0]?.attachments?.[1]?.name, 'report.pdf');
  assert.equal(messages[0]?.attachments?.[1]?.url, undefined);
});

test('file-only turns stay visible without a synthesized text body', () => {
  const entries = [{ sequence: 1, record: { type:'message', role:'user', content:[{type:'file',name:'notes.md'}] } }];
  const [message] = agentHistoryMessages('workbuddy', agentHistoryEvents('workbuddy',{ entries }));
  assert.equal(message?.attachments?.[0]?.name, 'notes.md');
  assert.equal(message?.text, '');
});
