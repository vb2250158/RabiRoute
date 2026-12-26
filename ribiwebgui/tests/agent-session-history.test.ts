import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import fs from 'node:fs';
import ts from 'typescript';
import { parse } from '@vue/compiler-sfc';
import { renderToString } from 'vue/server-renderer';
import { agentSessionDraftKey, provideAgentSessionDrafts, useAgentSessionDrafts, useAgentSessionOutbox } from '../../src/plugins/io.rabiroute.manager.persona/web/persona/agentWebChatDrafts';
import { sessionProgressRows, webChatHistory } from '../../src/plugins/io.rabiroute.manager.persona/web/persona/agentWebChatHistory';
import { createSSRApp, h, computed, effectScope, nextTick, reactive, ref, watch } from 'vue';
import { agentHistoryEvents, agentHistoryMessages, agentHistoryNextCursor, latestAgentConversationPage } from '../src/agentSessionHistory';
import { createAgentSessionClient, personaSessionAgents, agentSessionProject, agentSessionMembersAvailable, agentNodeLabel, agentSessionRunning } from '../../src/plugins/io.rabiroute.manager.persona/web/persona/agentSessionClient';
import { deviceSystemIcon } from '../src/deviceSystem';
import type { GatewayDefinition } from '../../src/shared/gatewayConfigModel';
import { remoteAgentTargetKey } from '../../src/shared/routeAgentTargets';
import { readAgentSessionSelection, writeAgentSessionSelection, readSessionProgress, writeSessionProgress, sessionProgressKey } from '../../src/plugins/io.rabiroute.manager.persona/web/persona/agentSessionCache';
import { WEBGUI_TOKEN_SESSION_KEY } from '../src/webguiAccessToken';

const native = (sequence: number, type: string, payload: Record<string, unknown>) => ({ sequence, record: { type, payload } });
const dsh = (seq: number, type: string, data: Record<string, unknown>) => ({ type: 'event', event: { seq, type, data } });

test('Codex image-only messages survive history merging and viewed images follow progress visibility', () => {
  const images = [{ id: 'one', mimeType: 'image/png' }, { mimeType: 'image/unknown' }];
  const entries = [
    { ...native(1, 'response_item', { type: 'message', role: 'user', content: [] }), images },
    { ...native(2, 'response_item', { type: 'message', role: 'assistant', phase: 'commentary', content: [] }), images },
    native(3, 'event_msg', { type: 'task_complete', last_agent_message: 'Done' })
  ];
  const events = agentHistoryEvents('codex', { includesProgress: true, entries });
  const messages = webChatHistory('codex', events, [], true).messages;
  const rows = sessionProgressRows(messages, false);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0]?.images, images);
  assert.deepEqual(rows[1]?.updates?.[0]?.images, images);
  assert.deepEqual(webChatHistory('codex', events, [], false).messages.map(row => row.text), ['', 'Done']);
});

test('only complete Codex instruction envelopes are shown as injected prompts', () => {
  const heading = '# AGENTS.md instructions for C:\\Projects\\Example';
  const envelope = `${heading}\r\n\r\n<INSTRUCTIONS>\r\n# Project setup\r\n</INSTRUCTIONS>\r\n<environment_context>\r\n  <cwd>C:\\Projects\\Example</cwd>\r\n</environment_context>`;
  const entries = [envelope, `${envelope}\nCan you summarize this?`, `${heading}\nA pasted heading.`]
    .map((message, index) => native(index + 1, 'event_msg', { type: 'user_message', message }));
  const messages = agentHistoryMessages('codex', agentHistoryEvents('codex', { entries }));
  assert.equal(messages[0]?.instructionHeading, heading);
  assert.equal(messages[0]?.text, envelope);
  assert.equal(messages[1]?.instructionHeading, undefined);
  assert.equal(messages[2]?.instructionHeading, undefined);
});

test('an Agent with normalized native history shows text and reads the original older cursor', async () => {
  const message = (sequence: number, role: string, content: string) => ({ sequence, record: { type: 'message', role, content } });
  const positions: Array<string | undefined> = [];
  const signal = new AbortController().signal;
  const page = await latestAgentConversationPage('doubaoCli', async cursor => {
    positions.push(cursor);
    return cursor ? { entries: [message(1, 'user', 'first')] } : {
      entries: [message(3, 'assistant', 'reply'), message(2, 'user', 'question'), message(4, 'tool', 'tool payload')], nextCursor: 'before-2'
    };
  }, signal);
  assert.deepEqual(agentHistoryMessages('doubaoCli', page.events).map(({ role, text }) => [role, text]), [
    ['user', 'question'], ['assistant', 'reply']
  ]);
  assert.ok(page.older);
  assert.equal((await page.older(signal)).events[0]?.text, 'first');
  assert.deepEqual(positions, [undefined, 'before-2']);
});

test('Agent sessions share a flat list projected from one snapshot', () => {
  const source = fs.readFileSync(new URL('../../src/plugins/io.rabiroute.manager.persona/web/components/PersonaAgentSessions.vue', import.meta.url), 'utf8');
  assert.match(source, /:items="visibleItems" flat-sessions/);
  assert.doesNotMatch(source, /:devices=|@expand-device|:project-preview-limit/);
  assert.match(source, /for \(const id of snapshot.groups.keys\(\)\) projectDevice\(id\)/);
  assert.match(source, /agentAvatarPresentation/);
  assert.match(source, /:items="moreOptions"/);
  // Each node reads through its own client so a read cannot borrow another owner.
  assert.match(source, /function clientFor\(node: AgentNode\)/);
});

test('Codex history shows user input and final replies, filters tools/reasoning/commentary, deduplicates native streams across pages', () => {
  const first = agentHistoryEvents('codex', { entries: [
    native(1, 'event_msg', { type: 'user_message', message: 'Question' }),
    null,
    native(2, 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Question' }] }),
    native(3, 'response_item', { type: 'reasoning', summary: [{ text: 'private reasoning' }] }),
    native(4, 'response_item', { type: 'function_call', arguments: 'private tool input' }),
    native(5, 'response_item', { type: 'message', role: 'assistant', phase: 'commentary', content: [{ type: 'output_text', text: 'Working' }] }),
    native(6, 'response_item', { type: 'message', role: 'assistant', phase: 'final_answer', content: [{ type: 'output_text', text: 'Answer' }] })
  ] });
  const second = agentHistoryEvents('codex', { entries: [
    native(7, 'event_msg', { type: 'task_complete', last_agent_message: 'Answer' }),
    native(8, 'event_msg', { type: 'user_message', message: 'Question' }),
    native(9, 'event_msg', { type: 'user_message', message: 'Question' })
  ] });
  assert.deepEqual(agentHistoryMessages('codex', [...first, ...second]).map(item => [item.role, item.text]), [
    ['user', 'Question'], ['assistant', 'Answer'], ['user', 'Question'], ['user', 'Question']
  ]);
  assert.equal(agentHistoryNextCursor('codex', { nextCursor: 'native-cursor', entries: [] }), 'native-cursor');
});

test('progress requests stay on the selected Codex history and never request raw records on older peers', async () => {
  const queries: URLSearchParams[] = [];
  const client = createAgentSessionClient(async url => {
    const query = new URL(String(url), 'https://fixture.invalid').searchParams;
    queries.push(query);
    if (query.has('includeProgress') && query.has('cursor')) return new Response(null, { status: 400 });
    return Response.json({ code: 0, data: { direction: 'older', includesProgress: query.has('includeProgress'), entries: [
      native(1, 'response_item', { type: 'message', role: 'assistant', phase: 'commentary', content: 'Progress' }),
      native(2, 'response_item', { type: 'function_call', arguments: 'hidden' }),
      native(3, 'event_msg', { type: 'task_complete', last_agent_message: 'Done' })
    ] } });
  });
  const agent = { id: 'local:codex', provider: 'codex', key: 'codex', routes: [] };
  const read = (enabled: boolean, cursor?: string) => client.history(agent, 'original', cursor, undefined, true, false, enabled);
  const events = agentHistoryEvents('codex', await read(true));
  assert.deepEqual(agentHistoryMessages('codex', events, true).map(row => [row.text, !!row.commentary]), [['Progress', true], ['Done', false]]);
  assert.deepEqual(agentHistoryMessages('codex', events).map(row => row.text), ['Done']);
  assert.equal((await read(false)).includesProgress, false);
  assert.equal((await read(true, 'older-page')).includesProgress, false);
  assert.deepEqual(queries.map(q => q.get('includeProgress')), ['1', null, '1', null]);
  assert.ok(queries.every(q => q.get('view') === 'messages' && q.get('direction') === 'older'));
  assert.equal(queries.at(-1)?.get('cursor'), 'older-page');
});

test('one long Codex turn keeps its public updates with the final text, attachments and ID', () => {
  const update = (sequence: number, timestamp: string, content: string) => ({ sequence, record: {
    timestamp, type: 'response_item', payload: { type: 'message', role: 'assistant', phase: 'commentary', content }
  } });
  const events = agentHistoryEvents('codex', { includesProgress: true, entries: [
    native(1, 'event_msg', { type: 'user_message', message: 'Question' }),
    update(2, '2026-12-01T06:00:00Z', 'First'),
    native(3, 'response_item', { type: 'reasoning', summary: [{ text: 'hidden' }] }),
    update(4, '2026-12-01T06:20:00Z', 'Second'),
    native(5, 'response_item', { type: 'message', role: 'assistant', phase: 'final_answer', content: 'Answer',
      attachments: [{ kind: 'file', name: 'report.pdf' }] }),
    native(6, 'event_msg', { type: 'task_complete', last_agent_message: 'Answer' })
  ] });
  const messages = webChatHistory('codex', events, [], true).messages;
  const rows = sessionProgressRows(messages, false);
  assert.deepEqual(rows.map(row => row.id), ['codex:1', 'codex:5']);
  assert.deepEqual(rows[1]?.updates?.map(update => update.text), ['First', 'Second']);
  assert.equal(rows[1]?.text, 'Answer');
  assert.equal(rows[1]?.attachments?.[0]?.name, 'report.pdf');
  assert.ok(!rows[1]?.commentary && !rows[1]?.running);
  const hidden = webChatHistory('codex', events, []).messages;
  assert.deepEqual(sessionProgressRows(hidden, false), hidden);
});

test('user input separates unanswered progress from the active group and later replies', () => {
  const update = (id: string) => ({ id, role: 'assistant' as const, text: id, time: '', commentary: true });
  const messages = [update('previous'), { id: 'question', role: 'user' as const, text: 'Continue', time: '' },
    update('first'), update('latest')];
  const active = sessionProgressRows(messages, true);
  assert.equal(active.length, 3);
  assert.ok(active[0]?.commentary && !active[0].running);
  assert.deepEqual(active[0]?.updates?.map(item => item.id), ['previous']);
  assert.deepEqual(active[1], messages[1]);
  assert.ok(active[2]?.commentary && active[2].running);
  assert.deepEqual(active[2]?.updates?.map(item => item.id), ['first', 'latest']);
  const answer = { id: 'answer', role: 'assistant' as const, text: 'Done', time: '' };
  const finished = sessionProgressRows([...messages, answer, update('following')], true);
  assert.equal(finished[2]?.id, 'answer');
  assert.deepEqual(finished[2]?.updates, active[2]?.updates);
  assert.ok(!finished[2]?.running && finished[3]?.running);
  assert.deepEqual(finished[3]?.updates?.map(item => item.id), ['following']);
});

test('DSH turn IDs separate interrupted progress from the next reply even without user input', () => {
  const events = agentHistoryEvents('dsh', { records: [
    dsh(1, 'assistant/message', { turn: 1, message: { content: 'Interrupted' } }),
    dsh(2, 'turn/end', { turn: 1, reason: { kind: 'error' } }),
    dsh(3, 'assistant/message', { turn: 2, message: { content: 'Retry' } }),
    dsh(4, 'assistant/message', { turn: 2, message: { content: 'Done' } }),
    dsh(5, 'turn/end', { turn: 2, reason: { kind: 'completed' } })
  ] });
  const rows = sessionProgressRows(webChatHistory('dsh', events, [], true).messages, false);
  assert.equal(rows.length, 2);
  assert.ok(rows[0]?.commentary && !rows[0].running);
  assert.deepEqual(rows[0]?.updates?.map(item => item.text), ['Interrupted']);
  assert.deepEqual(rows[1]?.updates?.map(item => item.text), ['Retry']);
  assert.equal(rows[1]?.text, 'Done');
});

test('DSH history chooses the last assistant message of completed turns and keeps backwards page boundaries', () => {
  const newer = { hasMore: true, cursor: 99, records: [
    dsh(5, 'assistant/message', { turn: 1, message: { content: [{ type: 'text', text: 'Final reply' }, { type: 'reasoning', text: 'hidden' }] } }),
    dsh(6, 'turn/end', { turn: 1, reason: { kind: 'completed' } }),
    dsh(8, 'assistant/message', { turn: 2, message: { content: [{ type: 'text', text: 'In progress' }] } })
  ] };
  const older = { records: [
    dsh(1, 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: 'Question' }] }),
    dsh(2, 'user/message', { source: { kind: 'system-prompt' }, content: [{ type: 'text', text: 'Injected context' }] }),
    dsh(3, 'assistant/message', { turn: 1, message: { content: [{ type: 'text', text: 'Intermediate text' }] } }),
    dsh(4, 'tool/result', { text: 'hidden tool result' })
  ] };
  assert.equal(agentHistoryNextCursor('dsh', newer), '5', 'beforeSeq uses first returned event, not the throughSeq watermark');
  assert.deepEqual(agentHistoryMessages('dsh', [...agentHistoryEvents('dsh', newer), ...agentHistoryEvents('dsh', older)], true)
    .map(row => [row.text, !!row.commentary]), [['Question', false], ['Intermediate text', true], ['Final reply', false], ['In progress', true]]);
  assert.deepEqual(agentHistoryMessages('dsh', [...agentHistoryEvents('dsh', newer), ...agentHistoryEvents('dsh', older)])
    .map(item => [item.role, item.text]), [['user', 'Question'], ['assistant', 'Final reply']]);
  assert.throws(() => agentHistoryNextCursor('dsh', { hasMore: true, records: [] }), /下一页/);
});

test('configured role Agents retain separate remote identities, DSH origins and unavailable providers', () => {
  const binding = { instanceId: 'pc-two', agentId: 'codex', ownerDeviceId: 'owner-pc' };
  const routes = [
    { id: 'one', agentRoleId: 'Example', agentAdapters: ['codex', 'dsh', 'missing-plugin'], dshBaseUrl: 'http://localhost:3000',
      remoteAgentTargets: [{ ...binding, id: remoteAgentTargetKey(binding), provider: 'codex' }] },
    { id: 'two', agentRoleId: 'Example', agentAdapters: ['codex', 'dsh'], dshBaseUrl: 'http://localhost:3001' },
    { id: 'other', agentRoleId: 'Other', agentAdapters: ['other-provider'] },
    { id: 'foreign', agentRoleId: 'Example', agentRoleDeviceId: 'foreign-owner', agentAdapters: ['foreign-provider'] }
  ] as GatewayDefinition[];
  const agents = personaSessionAgents(routes, 'Example');
  assert.equal(agents.length, 5);
  assert.deepEqual(agents.find(agent => agent.id === 'local:codex')?.routes, ['one', 'two']);
  assert.deepEqual(agents.find(agent => agent.binding)?.binding, binding);
  assert.equal(agents.filter(agent => agent.provider === 'dsh').length, 2);
  assert(agents.some(agent => agent.provider === 'missing-plugin'));
});

test('a bound target reads its own instance operation and propagates cancellation', async () => {
  const calls: Array<{ url: string; body: any; signal?: AbortSignal | null }> = [];
  const binding = { instanceId: 'pc-two', agentId: 'codex', ownerDeviceId: 'owner-pc' };
  const agent = { key: 'target', id: remoteAgentTargetKey(binding), provider: 'codex', binding, routes: [] };
  const request = (async (url: string, init?: RequestInit) => {
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined, signal: init?.signal });
    return Response.json({ code: 0, threads: [{ id: 'opaque-task', title: 'Task' }], nextOffset: 50,
      history: { entries: [], nextCursor: 'following' } });
  }) as typeof fetch;
  const client = createAgentSessionClient(request), signal = new AbortController().signal;
  assert.equal((await client.tasks(agent, 'query', 0, signal)).nextOffset, 50);
  await client.history(agent, 'opaque-task', 'original-cursor', signal);
  // A bound endpoint keeps the exact instance identity instead of falling back to a provider read.
  assert.deepEqual(calls[0].body.instanceBinding, { instanceId: 'pc-two', agentId: 'codex', ownerDeviceId: 'owner-pc' });
  assert.equal(calls[0].url, '/api/agent/threads');
  assert.equal(calls[1].body.history.cursor, 'original-cursor');
  assert.equal(calls.every(call => call.signal === signal), true);
  assert.equal(calls[1].body.history.cursor, 'original-cursor');
  assert.equal(calls.every(call => call.signal === signal), true);
});


test('installed metadata-only thread reader does not prevent native Codex and DSH history reads', async () => {
  const urls: string[] = [];
  const client = createAgentSessionClient((async (url: string, init?: RequestInit) => {
    urls.push(url);
    assert.equal(init?.body, undefined, 'use the published native history API, not an optional flag ignored by older hosts');
    return Response.json({ code: 0, data: url.includes('/codex/')
      ? { entries: [native(1, 'event_msg', { type: 'user_message', message: 'Question' })], nextCursor: null }
      : { records: [dsh(1, 'user/message', { source: { kind: 'user' }, content: 'Question' })], hasMore: false } });
  }) as typeof fetch);
  for (const provider of ['codex', 'dsh']) {
    const page = await client.history({ id: `local:${provider}`, provider, key: provider, routes: [] }, 'task/one', provider === 'dsh' ? '20' : undefined);
    assert.equal(agentHistoryMessages(provider, agentHistoryEvents(provider, page))[0].text, 'Question');
  }
  assert(urls[0].includes('/sessions/task%2Fone/history?'));
  assert.equal(new URL(urls[1], 'http://localhost').searchParams.get('beforeSeq'), '20');
});

test('explicit DSH origin and enrolled LAN instance keep their original instance-scoped history operation', async () => {
  const calls: Array<{ url: string; body: any }> = [];
  const client = createAgentSessionClient((async (url: string, init?: RequestInit) => {
    if (url === '/api/webgui-access') return Response.json({ code: 0, data: { token: 'fixture-token' } });
    const body = JSON.parse(String(init?.body)); calls.push({ url, body });
    return Response.json(url.includes('/lan-agent/') ? { code: 0, result: { data: { history: { entries: [] } } } } : { code: 0, history: { records: [] } });
  }) as typeof fetch);
  await client.history({ id: 'local:dsh', provider: 'dsh', key: 'dsh', routes: [], dshBaseUrl: 'http://localhost:3001' }, 'dsh-task', '12');
  assert.equal(calls[0].body.dshBaseUrl, 'http://localhost:3001');
  assert.deepEqual(calls[0].body.history, { limit: 200, cursor: '12' });
  const binding = { instanceId: 'lan', agentId: 'codex' };
  await client.history({ id: remoteAgentTargetKey(binding), provider: 'codex', key: 'lan', routes: [], binding }, 'lan-task');
  assert(calls[1].url.includes('/instances/lan/agents/codex/threads'));
});


test('the Agent sessions grid stays within the viewport for long session titles and messages', () => {
  const source = fs.readFileSync(new URL('../../src/plugins/io.rabiroute.manager.persona/web/pages/RoleAgentSessionsPage.vue', import.meta.url), 'utf8');
  assert.match(source, /\.agent-services-page\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(source, /\.agent-services-page--sessions\s*\{[^}]*grid-template-rows:\s*auto minmax\(0,\s*1fr\)/);
});



test('the Agent capabilities dialog belongs to the shared toolbar, not any tab panel', () => {
  const source = fs.readFileSync(new URL('../../src/plugins/io.rabiroute.manager.persona/web/pages/RoleAgentSessionsPage.vue', import.meta.url), 'utf8');
  assert.match(source, /<div class="agent-services-toolbar">[\s\S]*?<\/v-tabs>\s*<AgentAdapterCapabilitiesDialog\b[^>]*\/\s*>\s*<\/div>/);
  assert.equal([...source.matchAll(/<AgentAdapterCapabilitiesDialog\b/g)].length, 1);
});

test('compact Agent navigation keeps four labeled tabs and an accessible capabilities button', () => {
  const web = new URL('../../src/plugins/io.rabiroute.manager.persona/web/', import.meta.url);
  const page = fs.readFileSync(new URL('pages/RoleAgentSessionsPage.vue', web), 'utf8');
  const dialog = fs.readFileSync(new URL('components/AgentAdapterCapabilitiesDialog.vue', web), 'utf8');
  assert.equal([...page.matchAll(/<v-tab\s[^>]*aria-controls="agent-services-panel-[^"]+"/g)].length, 4);
  assert.match(page, /id="agent-services-tab-shared" value="shared"/);
  assert.doesNotMatch(page, /<v-tabs\b[^>]*\bshow-arrows\b/);
  assert.match(page, /container:\s*agent-toolbar\s*\/\s*inline-size/);
  assert.match(page, /@container agent-toolbar[\s\S]*?\.v-tab\)[^}]*min-width:\s*0/);
  assert.match(dialog, /class="agent-capabilities-trigger"[^>]*:aria-label="t\('Agent 能力支持列表'\)"/);
  assert.match(dialog, /@container agent-toolbar[\s\S]*?\.agent-capabilities-trigger[^{}]*\.v-btn__content\)[^{]*\{[^}]*display:\s*none/);
});

test('detail dialogs return keyboard focus to the triggering chip, including the overflow button', () => {
  const web = new URL('../../src/plugins/io.rabiroute.manager.persona/web/', import.meta.url);
  const dialog = fs.readFileSync(new URL('components/AgentAdapterCapabilitiesDialog.vue', web), 'utf8');
  assert.equal([...dialog.matchAll(/@click="showDetail\(adapter, [^"]*\$event\)"/g)].length, 2);
  assert.match(dialog, /@after-leave="restoreDetailFocus"/);
  assert.match(dialog, /detailTrigger\?\.isConnected\) detailTrigger\.focus\(\{ preventScroll: true \}\)/);
});

test('drafts never follow a reused thread ID to another source, provider or computer', () => {
  const entry = { node: { id: 'local' }, sourceId: 'source-a', agent: { key: 'local:dsh', provider: 'dsh' } };
  const key = agentSessionDraftKey(entry, 'thread');
  assert.equal(key, agentSessionDraftKey({ ...entry }, 'thread'));
  assert.notEqual(key, agentSessionDraftKey({ ...entry, sourceId: 'source-b' }, 'thread'));
  assert.notEqual(key, agentSessionDraftKey({ ...entry, agent: { ...entry.agent, provider: 'codex' } }, 'thread'));
  assert.notEqual(key, agentSessionDraftKey({ ...entry, node: { id: 'peer' } }, 'thread'));
  assert.notEqual(key, agentSessionDraftKey(entry, 'child'));
});

test('composers share drafts and pending receipts only within the same Agent page', async () => {
  const stores: ReturnType<typeof useAgentSessionDrafts>[] = [];
  const outboxes: ReturnType<typeof useAgentSessionOutbox>[] = [];
  const composer = { setup() {
    stores.push(useAgentSessionDrafts());
    outboxes.push(useAgentSessionOutbox());
    return () => null;
  } };
  const page = { setup() { provideAgentSessionDrafts(); return () => [h(composer), h(composer)]; } };
  await renderToString(createSSRApp({ render: () => [h(page), h(page)] }));
  const [original, returning, another] = stores;
  assert.equal(outboxes[0], outboxes[1]);
  assert.notEqual(outboxes[0], outboxes[2]);
  original!.set('node-agent-session', {
    text: 'draft', files: [], message: ''
  });
  assert.equal(returning!.get('node-agent-session')?.text, 'draft');
  assert.equal(returning!.has('another-session'), false);
  assert.equal(another!.size, 0);
  returning!.delete('node-agent-session');
  assert.equal(original!.size, 0);
});

test('session projects normalize Windows prefixes and case while preserving distinct paths and POSIX case', () => {
  assert.equal(agentSessionProject('C:/Work/Project/').key, 'c:/work/project');
  assert.equal(agentSessionProject(String.raw`\\?\C:\Work\Project`).key, 'c:/work/project');
  assert.equal(agentSessionProject(String.raw`\\?\UNC\Server\Share\Project`).key, '//server/share/project');
  assert.equal(agentSessionProject('c:/work/project').title, 'project');
  assert.notEqual(agentSessionProject('/Work/Project').key, agentSessionProject('/work/Project').key);
  assert.notEqual(agentSessionProject('C:/One/Project').key, agentSessionProject('C:/Two/Project').key);
  assert.equal(agentSessionProject('C:/').path, 'C:/');
  assert.deepEqual(agentSessionProject(), {key:'',title:'',path:''});
});

test('Codex asks its owning Manager for row activity and keeps older Managers readable', async () => {
  const calls: string[] = [];
  const client = createAgentSessionClient((async (url: string) => {
    calls.push(url);
    return url.includes('activity=1')
      ? Response.json({}, { status: 400 })
      : Response.json({ code: 0, data: { items: [{ id: 'idle', title: 'Idle' }], nextOffset: null } });
  }) as typeof fetch, '', { node: () => ({ id: 'peer:pc', kind: 'peer', name: 'PC', online: true, deviceId: 'pc' }) });
  const agent = { id: 'remote', key: 'remote', provider: 'codex', routes: [], nodeKind: 'peer' as const };
  const page = await client.tasks(agent, '', 30);
  assert.ok(calls[0]?.includes('/peer/http/pc/manager/api/agent/providers/codex/sessions?'));
  assert.ok(calls[0]?.includes('activity=1'));
  assert.ok(calls[1]?.includes('offset=30'));
  assert.ok(!calls[1]?.includes('activity='));
  assert.equal(agentSessionRunning(page.items[0]!), false);
  assert.equal(agentSessionRunning({ id: 'live', title: 'Live', active: true }), true);
  assert.equal(agentSessionRunning({ id: 'finished', title: 'Finished', active: false, status: { type: 'active' } }), false);
});

test('flat Agent selection uses the source and task while grouped histories retain their own keys', () => {
  const source = fs.readFileSync(new URL('../../src/plugins/io.rabiroute.manager.persona/web/components/PersonaAgentSessions.vue', import.meta.url), 'utf8');
  assert.match(source, /statusFilter\.value/);
  assert.match(source, /\.session-instruction\{[^}]*grid-template-columns:minmax\(0,1fr\)/);
  assert.match(source, /\.session-instruction-toggle>span\{[^}]*text-overflow:ellipsis/);
  assert.match(source, /sourceFilter\.value/);
  assert.match(source, /@select="chooseRoot"/);
  assert.match(source, /:selected="selection \? selection\.entry/);
  const layout = fs.readFileSync(new URL('../../src/plugins/io.rabiroute.manager.persona/web/components/HistoryConversationLayout.vue', import.meta.url), 'utf8');
  assert.match(layout, /row\.kind==='device'/);
  // Collapse keys are owned by the shared presentation module, not by the view.
  const presentation = fs.readFileSync(new URL('../src/historyConversationPresentation.ts', import.meta.url), 'utf8');
  assert.match(presentation, /`device:\$\{device\.key\}`/);
  assert.match(presentation, /`project:\$\{device\.key\}/);
});

function sessionBrowser(t: TestContext) {
  const storage = () => {
    const entries = new Map<string, string>();
    return {
      get length() { return entries.size; },
      key: (index: number) => [...entries.keys()][index] ?? null,
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => { entries.set(key, value); },
      removeItem: (key: string) => { entries.delete(key); }
    };
  };
  const browser = { localStorage: storage(), sessionStorage: storage(), __RABI_MANAGER_API_BASE__: '/manager/one' };
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: browser });
  t.after(() => {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  return browser;
}

test('progress uses one browser preference across managers and token-scoped sessions', t => {
  const browser = sessionBrowser(t);
  assert.equal(readSessionProgress(), false);
  writeSessionProgress(true);
  assert.equal(browser.localStorage.length, 1);
  assert.equal(browser.localStorage.key(0), sessionProgressKey);
  browser.__RABI_MANAGER_API_BASE__ = '/manager/two';
  browser.sessionStorage.setItem(WEBGUI_TOKEN_SESSION_KEY, 'session token fixture');
  assert.equal(readSessionProgress(), true);
  writeSessionProgress(false);
  assert.equal(browser.sessionStorage.getItem(sessionProgressKey), null);
  browser.__RABI_MANAGER_API_BASE__ = '/manager/one';
  browser.sessionStorage.removeItem(WEBGUI_TOKEN_SESSION_KEY);
  assert.equal(readSessionProgress(), false);
});

for (const area of ['localStorage', 'sessionStorage'] as const) {
  test(`progress migrates an enabled conversation from ${area} and stops scanning after a global choice`, t => {
    const browser = sessionBrowser(t);
    const legacy = (id: string) => 'rabiroute:agent-session-progress:v1:' + JSON.stringify([browser.__RABI_MANAGER_API_BASE__, id]);
    browser[area].setItem(legacy('parent'), '0');
    browser[area].setItem(legacy('child'), '1');
    assert.equal(readSessionProgress(), true);
    assert.equal(browser.localStorage.getItem(sessionProgressKey), '1');
    writeSessionProgress(false);
    assert.equal(browser.localStorage.getItem(sessionProgressKey), '0');
    browser[area].setItem(legacy('other'), '1');
    const localKeys = t.mock.method(browser.localStorage, 'key');
    const tabKeys = t.mock.method(browser.sessionStorage, 'key');
    assert.equal(readSessionProgress(), false);
    assert.equal(localKeys.mock.callCount() + tabKeys.mock.callCount(), 0);
  });
}

test('progress ignores unrelated preferences and legacy choices for another manager', t => {
  const browser = sessionBrowser(t);
  browser.localStorage.setItem('unrelated', '1');
  browser.localStorage.setItem('rabiroute:agent-session-progress:v1:' + JSON.stringify(['/manager/two', 'parent']), '1');
  assert.equal(readSessionProgress(), false);
  assert.equal(browser.localStorage.getItem(sessionProgressKey), '0');
});

test('progress tolerates unavailable browser storage', t => {
  const browser = sessionBrowser(t);
  Object.defineProperty(browser, 'localStorage', { get() { throw new Error('Storage unavailable'); } });
  assert.doesNotThrow(() => writeSessionProgress(true));
  assert.equal(readSessionProgress(), false);
});

test('the last selection survives independently of session pages and stays scoped to the role and computer', t => {
  const browser = sessionBrowser(t);
  const selected = { entry: 'peer:one\u0000provider', taskId: 'opaque-older-session' };
  assert.deepEqual(readAgentSessionSelection('', 'Role', selected), selected);
  writeAgentSessionSelection('', 'Role', selected);
  assert.deepEqual(readAgentSessionSelection('', 'Role'), selected);
  assert.equal(readAgentSessionSelection('other', 'Role'), undefined);
  assert.equal(readAgentSessionSelection('', 'OtherRole'), undefined);
  browser.__RABI_MANAGER_API_BASE__ = '/manager/two';
  assert.equal(readAgentSessionSelection('', 'Role'), undefined);
  browser.__RABI_MANAGER_API_BASE__ = '/manager/one';
  browser.sessionStorage.setItem(WEBGUI_TOKEN_SESSION_KEY, 'session token fixture');
  assert.equal(readAgentSessionSelection('', 'Role'), undefined);
  writeAgentSessionSelection('', 'Role', null);
  assert.equal(readAgentSessionSelection('', 'Role', selected), undefined);
});

test('restoring an older session uses its exact peer and session ID', async () => {
  const paths: string[] = [];
  const remote = createAgentSessionClient((async (url: string) => {
    paths.push(url);
    return Response.json({ code: 0, data: { id: paths.length === 1 ? 'previous/session' : 'different-session', title: 'Older session' } });
  }) as typeof fetch, '', { node: () => ({ id: 'peer:one', deviceId: 'one', kind: 'peer', name: 'Peer', online: true }) });
  const agent = { id: 'remote', key: 'remote', provider: 'codex', routes: [], nodeKind: 'peer' as const };
  const signal = new AbortController().signal;
  assert.deepEqual(await remote.session(agent, 'previous/session', signal), {id: 'previous/session', title: 'Older session'});
  assert.equal(await remote.session(agent, 'previous/session', signal), undefined);
  assert.deepEqual(paths, Array(2).fill('/api/rabilink/peer/http/one/manager/api/agent/providers/codex/sessions/previous%2Fsession'));
});


test('a bound endpoint reports no member pages because members are a native-provider read',async()=>{
  const calls:{url:string;signal?:AbortSignal|null}[]=[];
  const client=createAgentSessionClient((async(url:string,init?:RequestInit)=>{
    calls.push({url,signal:init?.signal});return Response.json({code:0,data:{items:[{id:'child',parentThreadId:'root',agentNickname:'Worker'}],nextOffset:50}});
  }) as typeof fetch);
  const agent={id:'remote',key:'remote',provider:'codex',routes:[],binding:{instanceId:'pc',agentId:'codex',ownerDeviceId:'owner'}};
  // A bound endpoint keeps its instance operation; only an unbound provider page has subagents.
  assert.deepEqual(await client.members(agent,'root',50,new AbortController().signal),{items:[],nextOffset:null});
  assert.equal(calls.length,0);
});

test('an unbound owner reads Codex member pages with the exact owner and parent',async()=>{
  const calls:{url:string;signal?:AbortSignal|null}[]=[];
  const client=createAgentSessionClient((async(url:string,init?:RequestInit)=>{
    calls.push({url,signal:init?.signal});return Response.json({code:0,data:{items:[{id:'child',parentThreadId:'root',agentNickname:'Worker'}],nextOffset:50}});
  }) as typeof fetch);
  const agent={id:'remote',key:'remote',provider:'codex',routes:[],nodeKind:'peer'};
  const signal=new AbortController().signal;
  assert.equal((await client.members(agent,'root',50,signal)).items[0].agentNickname,'Worker');
  const url=new URL(calls[0].url,'http://local');
  assert.equal(url.pathname,'/api/agent/providers/codex/sessions');
  assert.equal(url.searchParams.get('parentSessionId'),'root');assert.equal(url.searchParams.get('offset'),'50');assert.equal(calls[0].signal,signal);
});

test('DSH list descriptions use its latest completed visible message and retain rows with unavailable history',async()=>{
  const client=createAgentSessionClient((async(url:string,init?:RequestInit)=>{
    if(init?.body)return Response.json({code:0,threads:[{id:'available',title:'Available',updatedAt:'now'},{id:'missing',title:'Missing'}],nextOffset:null});
    if(url.includes('missing'))return Response.json({code:-1,message:'unavailable'},{status:503});
    return Response.json({code:0,data:{records:[dsh(1,'user/message',{source:{kind:'user'},content:'Question'}),dsh(2,'assistant/message',{turn:1,message:{content:'Latest reply'}}),dsh(3,'turn/end',{turn:1,reason:{kind:'completed'}})],hasMore:false}});
  }) as typeof fetch);
  const agent={id:'local:dsh',key:'dsh',provider:'dsh',routes:[]};
  const tasks=await client.tasks(agent,'');
  assert.equal(tasks.items[0].preview,undefined);
  const summaries=new Map<string,any>();await client.previews(agent,tasks.items,task=>summaries.set(task.id,task));
  assert.equal(summaries.get('available').preview,'Latest reply');assert.equal(summaries.get('missing').previewUnavailable,true);
});


test('WorkBuddy native messages preserve page order and skip tools, reasoning, malformed rows and empty messages',()=>{
  const record=(sequence:number,role:string,text:string)=>({sequence,record:{type:'message',role,content:[{type:role==='user'?'input_text':'output_text',text}],timestamp:'2026-11-17T08:00:00Z'}});
  const first=agentHistoryEvents('workbuddy',{entries:[record(1,'user','Question'),null,{sequence:2,record:{type:'reasoning',text:'private'}},{sequence:3,record:{type:'function_call',arguments:'hidden'}},record(4,'assistant','First reply')]});
  const next=agentHistoryEvents('workbuddy',{entries:[record(4,'assistant','First reply'),{sequence:5,record:{type:'function_call_output',text:'hidden'}},record(6,'user','Next question'),record(7,'assistant','Final reply'),record(8,'assistant','')]});
  const merged=[...new Map([...first,...next].map(event=>[event.id,event])).values()];
  assert.deepEqual(agentHistoryMessages('workbuddy',merged).map(item=>[item.role,item.text]),[['user','Question'],['assistant','First reply'],['user','Next question'],['assistant','Final reply']]);
  assert.equal(agentHistoryNextCursor('workbuddy',{nextCursor:'native-workbuddy-cursor'}),'native-workbuddy-cursor');
});

for (const provider of ['workbuddy', 'codex']) {
  test(`${provider} opens the latest visible page and reads earlier pages in reverse page order`, async () => {
    const row = (sequence: number, text: string) => provider === 'codex'
      ? native(sequence, 'event_msg', { type: 'user_message', message: text })
      : { sequence, record: { type: 'message', role: 'user', content: text } };
    const pages = new Map([
      [undefined, { entries: [row(1, 'first')], nextCursor: 'middle' }],
      ['middle', { entries: [row(2, 'middle')], nextCursor: 'latest' }],
      ['latest', { entries: [row(3, 'newest')], nextCursor: 'tail' }],
      ['tail', { entries: [row(4, '')], nextCursor: 'tail', coverage: { pendingTail: true, partial: true } }]
    ]);
    const calls: (string | undefined)[] = [];
    const initialSignal = new AbortController().signal, olderSignal = new AbortController().signal;
    const latest = await latestAgentConversationPage(provider, async (cursor, signal) => {
      assert.equal(signal, calls.length < 4 ? initialSignal : olderSignal);
      calls.push(cursor);
      return pages.get(cursor)!;
    }, initialSignal);

    assert.deepEqual(latest.events.map(event => event.text), ['newest']);
    assert.equal(latest.partial, true);
    const middle = await latest.older!(olderSignal);
    const first = await middle.older!(olderSignal);
    assert.equal(first.older, null);
    assert.deepEqual(calls, [undefined, 'middle', 'latest', 'tail', 'middle', undefined]);
    assert.deepEqual(agentHistoryMessages(provider, [...latest.events, ...middle.events, ...first.events]).map(message => message.text),
      ['first', 'middle', 'newest']);
  });
}

test('Codex newest-first response paints in one request and fetches older pages on demand', async () => {
  const calls: (string | undefined)[] = [];
  const signal = new AbortController().signal;
  const first = await latestAgentConversationPage('codex', async cursor => {
    calls.push(cursor);
    return { direction: 'older', nextCursor: cursor ? null : 'older', entries: [
      native(cursor ? 1 : 9, 'event_msg', { type: 'user_message', message: cursor ? 'Older' : 'Newest' })
    ] };
  }, signal);
  assert.deepEqual(calls, [undefined]);
  assert.deepEqual(first.events.map(event => event.text), ['Newest']);
  assert.deepEqual((await first.older!(signal)).events.map(event => event.text), ['Older']);
  assert.deepEqual(calls, [undefined, 'older']);
});

test('DSH opens its newest page without reading older ones until requested', async () => {
  const calls: (string | undefined)[] = [];
  const signal = new AbortController().signal;
  const latest = await latestAgentConversationPage('dsh', async cursor => {
    calls.push(cursor);
    const event = dsh(cursor ? 1 : 5, 'user/message', { source: {kind:'user'}, content: cursor ? 'Older' : 'Newest' });
    return { records: [event], hasMore: !cursor };
  }, signal);
  assert.deepEqual(calls, [undefined]);
  const early = await latest.older!(signal);
  assert.deepEqual(calls, [undefined, '5']);
  assert.equal(early.older, null);
  assert.deepEqual(agentHistoryMessages('dsh', [...latest.events, ...early.events]).map(message => message.text), ['Older', 'Newest']);
});


test('WorkBuddy summaries advance its forward cursor to the latest reply and retain cancellation',async()=>{
  const calls:{body:any;signal?:AbortSignal|null}[]=[];
  const request=(async(_url:string,init?:RequestInit)=>{
    const body=JSON.parse(String(init?.body));calls.push({body,signal:init?.signal});
    if(body.action==='list')return Response.json({code:0,threads:[{id:'task',title:'WorkBuddy',updatedAt:'2026-11-17T08:00:00Z'}],nextOffset:null});
    return Response.json({code:0,history:{entries:[{sequence:body.history.cursor?2:1,record:{type:'message',role:'assistant',content:[{type:'output_text',text:body.history.cursor?'Latest reply':'Older reply'}]}}],nextCursor:body.history.cursor?null:'next'}});
  }) as typeof fetch;
  const signal=new AbortController().signal,client=createAgentSessionClient(request);
  const agent={id:'local:workbuddy',key:'workbuddy',provider:'workbuddy',routes:[]};
  const page=await client.tasks(agent,'',0,signal);
  assert.equal(page.items[0].preview,undefined);assert.equal(calls.length,1);
  let preview='';await client.previews(agent,page.items,task=>preview=task.preview||'',signal);
  assert.equal(preview,'Latest reply');assert.equal(calls[2].body.history.cursor,'next');assert(calls.every(call=>call.signal===signal));
});

test('task rows return before history, previews use four workers and a slow task does not block other rows',async()=>{
  const pending=new Map<string,(reply:string)=>void>(),started:string[]=[],updates:string[]=[];
  const request=(async(_url:string,init?:RequestInit)=>{
    const body=JSON.parse(String(init?.body));
    if(body.action==='list')return Response.json({code:0,threads:Array.from({length:6},(_,i)=>({id:String(i),title:'Task '+i})),nextOffset:null});
    started.push(body.threadId);
    return await new Promise<Response>((resolve,reject)=>{
      pending.set(body.threadId,text=>resolve(Response.json({code:0,history:{entries:[{sequence:1,record:{type:'message',role:'assistant',content:text}}],nextCursor:null}})));
      init?.signal?.addEventListener('abort',()=>reject(init.signal?.reason),{once:true});
    });
  }) as typeof fetch;
  const client=createAgentSessionClient(request),agent={id:'local:workbuddy',key:'workbuddy',provider:'workbuddy',routes:[]};
  const page=await client.tasks(agent,'');assert.equal(page.items.length,6);assert.equal(started.length,0);
  const controller=new AbortController(),running=client.previews(agent,page.items,task=>updates.push(task.id+':'+task.preview),controller.signal);
  const cancelled=assert.rejects(running);assert.deepEqual(started,['0','1','2','3']);
  pending.get('2')!('Fast reply');await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(updates,['2:Fast reply']);assert.deepEqual(started,['0','1','2','3','4']);
  controller.abort();await cancelled;pending.get('0')!('Late reply');await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(updates,['2:Fast reply']);assert(!started.includes('5'));
});
