import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { ManagerPluginRouteRegistry } from './managerPluginRouteRegistry.js';
import { nativeHttpTestFetch } from './nativeHttpTestClient.js';
import { createApiDiscoveryOperations } from '../plugins/io.rabiroute.manager.agent-communication/src/manager/apiDiscoveryRoutes.js';
import { createUnifiedSearchOperation } from './unifiedSearchOperations.js';
import { KnowledgeSearchService } from './knowledgeSearchService.js';
import { readKnowledgeStorageDelta } from './knowledgeSearchStorage.js';
import { refreshMessageHistoryIndex, searchMessageHistoryIndexResult } from '../messageHistorySearchIndex.js';
import { createPersonaKnowledgeOperations } from '../plugins/io.rabiroute.manager.persona/src/manager/personaKnowledgeOperations.js';
import { fixtureApiContract } from './apiOperationContractFixtures.js';
import { normalizeHomeAssistantState } from '../plugins/io.rabiroute.manager.xiaomi-home/src/integrations/xiaomiHome/managerApi.js';
import { markAuthenticatedConnectionRequest } from './connectionRequestAccess.js';
import { runUnifiedSearch, parseSearchQuery, type SearchLane } from './unifiedSearch.js';
import { unifiedSearchDefaults, unifiedSearchLimits } from '../shared/unifiedSearchContract.js';
import { createSearchLanes } from './unifiedSearchSources.js';
import { createPersonaSkillOperations } from '../plugins/io.rabiroute.manager.persona/src/manager/personaSkillOperations.js';
import { createPersonaShortcutOperations } from '../plugins/io.rabiroute.manager.persona/src/manager/personaShortcutOperations.js';
import { installDataMutationAuditSink, type RecordedDataMutationAudit } from '../observability/dataMutationAudit.js';
import { createPersonaHistoryOperations } from '../plugins/io.rabiroute.manager.persona/src/manager/personaHistoryOperations.js';
import { createPersonaIdentityOperations } from '../plugins/io.rabiroute.manager.persona/src/manager/personaIdentityOperations.js';
import { appendPersonaChatReply } from '../personaChatHistory.js';
import { updateIdentityRelation } from '../identityRelations.js';
import { updatePersonaVoiceIdentity } from '../personaVoiceIdentities.js';
import { recordConversationSituation } from '../conversationSituationStore.js';
import { conversationSituationForIdentity } from '../routing/conversationSituation.js';
import type { UnifiedSearchSourceContext } from './unifiedSearchSources.js';
import { listRoleSkills, getRoleSkill } from '../roleKnowledge.js';
const observed = '2026-11-12T10:00:00.000Z', updated = '2026-11-13T10:00:00.000Z';
test('role shortcut writes, search tags and UI count share the original role files', async t => {
    const f = await fixture(t, 0);
    const readDiscovery = async (url: string) => {
        const response = await nativeHttpTestFetch(f.base + url);
        assert.equal(response.status, 200, await response.clone().text());
        return (await response.json()).data;
    };
    const categories = '/api/agent/categories';
    assert.doesNotMatch((await readDiscovery(categories)).usageHint, /scope=shortcuts/);
    const registration = f.registry.registerOperations('shortcut-owner', createPersonaShortcutOperations({
        rolesRoot: () => path.dirname(f.roleDirectory('first')),
        identity: () => ({ applicationGenerationId: 'fixture', managerInstanceId: 'fixture' }),
        isReadOnly: () => false,
        changed: () => {},
        invokeDevice: async () => { throw Error('This discovery and storage test must not dispatch device input.'); }
    }));
    t.after(() => registration.dispose());
    assert.match((await readDiscovery(categories)).usageHint, /scope=shortcuts/);
    assert.match((await readDiscovery('/api/agent/operations?query=macro')).usageHint, /manager\.personas\.shortcuts\.save/);
    const run = await readDiscovery('/api/agent/operations/manager.personas.shortcuts.run?view=input');
    assert.match(run.usageHint, /scope=shortcuts/);
    assert.ok(run.operation.discovery.inputSources.some((source: { field: string; operationId: string }) =>
        source.field === 'path.shortcutId' && source.operationId === 'manager.personas.shortcuts.list'));
    const catalog = '/api/roles/first/shortcuts';
    const url = f.base + catalog + '/next-round';
    const definition = { title: '开始下一轮', game: '桌面拼图', devices: ['客厅安卓'], tags: ['轮流玩'],
        steps: ['在当前画面定位下一局按钮，再点击一次。'], successCondition: '出现第一回合。' };
    const put = (expectedRevision: string, data = definition) => nativeHttpTestFetch(url, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedRevision, definition: data })
    });
    const created = await put('new');
    assert.equal(created.status, 200, await created.clone().text());
    const item = (await created.json()).data;
    assert.equal(item.id, 'next-round');
    assert.deepEqual((await (await put('new')).json()).data, item);
    assert.equal((await put('new', { ...definition, tags: ['并排玩'] })).status, 412);
    const file = path.join(f.roleDirectory('first'), 'shortcuts', 'next-round', 'definition.json');
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).definition, definition);
    fs.writeFileSync(path.join(path.dirname(path.dirname(file)), 'corrupt.json'), '{');
    const list = (await (await nativeHttpTestFetch(f.base + catalog)).json()).data;
    assert.equal(list.total, 1);
    assert.equal(list.warnings[0].id, 'corrupt');
    const result = await f.read('scope=shortcuts&agent=first&q=' + encodeURIComponent('桌面拼图 客厅安卓 轮流玩') + '&match=all');
    assert.equal(result.status, 200, JSON.stringify(result));
    assert.equal(result.data.items[0].handle.detailUrl, catalog + '/next-round');
    assert.equal((await (await nativeHttpTestFetch(f.base + result.data.items[0].handle.detailUrl)).json()).data.successCondition, definition.successCondition);
    assert.equal((await f.read('scope=shortcuts&agent=second&q=' + encodeURIComponent('轮流玩'))).data.items.length, 0);
    assert.equal((await put(item.revision, { ...definition, tags: ['并排玩'] })).status, 200);
    assert.equal((await f.read('scope=shortcuts&agent=first&q=' + encodeURIComponent('并排玩'))).data.items.length, 1);
});

test('executable shortcuts persist step results, skip unmet conditions and reuse the original execution', async t => {
    const f = await fixture(t, 0);
    let inputs = 0;
    const registration = f.registry.registerOperations('shortcut-engine', createPersonaShortcutOperations({
        rolesRoot: () => path.dirname(f.roleDirectory('first')),
        identity: () => ({ applicationGenerationId: 'fixture', managerInstanceId: 'fixture' }),
        isReadOnly: () => false, changed: () => {},
        async invokeDevice(_input, body) {
            if (body.action === 'recording.start') return { status: 200, body: { code: 0, data: { state: 'recording', groupReplay: true } } };
            if (body.action === 'recording.stop') return { status: 200, body: { code: 0, data: { state: 'completed' } } };
            if (body.action === 'screen.capture') return { status: 200, body: { code: 0, data: { mimeType: 'image/png', source: { frameId: 'one' } } } };
            inputs++;
            assert.deepEqual(body.source, { frameId: 'one' });
            assert.match(String(body.requestId), /^[a-f0-9-]{36}$/);
            return { status: 200, body: { code: 0, data: { state: 'injected' } } };
        }
    }));
    t.after(() => registration.dispose());
    const base = f.base + '/api/roles/first/shortcuts/example';
    const send = (url: string, method: string, body: unknown) => nativeHttpTestFetch(url, { method,
        headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const saved = await send(base, 'PUT', { expectedRevision: 'new', definition: { title: 'Fixture', successCondition: 'Device confirms input', executable: {
        completeWhen: { step: 'input', path: '/state', equals: 'injected' }, steps: [
            { id: 'frame', kind: 'device', action: 'screen.capture' },
            { id: 'delay', kind: 'wait', milliseconds: 10, when: { step: 'frame', path: '/mimeType', equals: 'wrong' } },
            { id: 'input', kind: 'device', action: 'input.perform', parameters: { source: { $step: 'frame', path: '/source' } } }
        ] } } });
    assert.equal(saved.status, 200, await saved.clone().text());
    const { revision } = (await saved.json()).data;
    const executionId = randomUUID();
    const command = { executionId, revision, target: { kind: 'computer', instanceId: 'test' } };
    const started = await send(base + '/runs', 'POST', command);
    assert.equal(started.status, 200, await started.clone().text());
    const { data } = await started.json();
    assert.equal(data.state, 'succeeded');
    assert.equal(data.completionConfirmed, true);
    assert.deepEqual(data.steps.map((step: { state: string }) => step.state), ['succeeded', 'skipped', 'succeeded']);
    assert.deepEqual((await (await nativeHttpTestFetch(`${base}/runs/${executionId}`)).json()).data, data);
    assert.deepEqual((await (await send(base + '/runs', 'POST', command)).json()).data, data);
    assert.deepEqual((await (await send(base + '/runs', 'POST', { ...command, parameters: {} })).json()).data, data);
    assert.equal(inputs, 1);
});
test('shortcut run parameters are validated before dispatch and keep their JSON values in device and script steps', async t => {
    const f = await fixture(t, 0);
    const calls: Record<string, unknown>[] = [];
    const mutations: RecordedDataMutationAudit[] = [];
    t.after(installDataMutationAuditSink(record => {
        if (record.event === 'role_shortcut_attachment_write' ||
            (record.event === 'role_file_committed' && record.dataSource.id === 'definition.json')) mutations.push(record);
    }));
    const registration = f.registry.registerOperations('shortcut-parameters', createPersonaShortcutOperations({
        rolesRoot: () => path.dirname(f.roleDirectory('first')),
        identity: () => ({ applicationGenerationId: 'fixture', managerInstanceId: 'fixture' }),
        isReadOnly: () => false, changed: () => {},
        async invokeDevice(_input, body) {
            calls.push(body);
            return { status: 200, body: { code: 0, data: { state: 'done' } } };
        }
    }));
    t.after(() => registration.dispose());
    const url = f.base + '/api/roles/first/shortcuts/parameterized';
    const send = (path: string, method: string, body: unknown) => nativeHttpTestFetch(url + path, {
        method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
    });
    const parameters = [{ name: 'text', type: 'string' }, { name: 'number', type: 'number', default: 0 },
        { name: 'enabled', type: 'boolean', default: true }, { name: 'extra', type: 'json', default: null }];
    const definition = { title: 'Parameters fixture', successCondition: 'Script completes', executable: { parameters,
        completeWhen: { step: 'verify', path: '/state', equals: 'completed' }, steps: [
            { id: 'apply', kind: 'device', action: 'screen.capture', parameters: { text: { $param: 'text' },
                nested: [{ $param: 'number' }, { $param: 'enabled' }, { $param: 'extra' }] } },
            { id: 'verify', kind: 'script', resource: 'verify.js', parameters: { text: { $param: 'text' }, outcome: { $step: 'apply', path: '/state' } } }
        ] } };
    const content = '({ args }) => { if (args.text !== "" || args.outcome !== "done") throw Error("Unexpected arguments"); return { done: true }; }';
    const save = (program = definition.executable, expectedRevision = 'new', title = definition.title) => send('', 'PUT', {
        expectedRevision, definition: { ...definition, executable: program, title }, attachments: [{ name: 'verify.js', content }]
    });
    assert.equal((await save({ ...definition.executable, parameters: parameters.slice(1) })).status, 400);
    assert.equal((await save({ ...definition.executable, parameters: [...parameters, parameters[0]] })).status, 400);
    assert.deepEqual(mutations, []);
    const saved = await save();
    assert.equal(saved.status, 200, await saved.clone().text());
    const first = (await saved.json()).data;
    assert.deepEqual((await (await save()).json()).data, first);
    const amended = await save(definition.executable, first.revision, 'Amended parameters fixture');
    assert.equal(amended.status, 200, await amended.clone().text());
    const { revision } = (await amended.json()).data;
    assert.deepEqual(mutations.map(({ event, outcome }) => [event, outcome]), [
        ['role_shortcut_attachment_write', 'committed'], ['role_file_committed', 'committed'], ['role_file_committed', 'committed']
    ]);
    assert.doesNotMatch(JSON.stringify(mutations), /Unexpected arguments|verify\.js|Amended parameters fixture/);
    const detail = await nativeHttpTestFetch(url);
    assert.deepEqual((await detail.json()).data.executable.parameters, parameters);
    const command = { executionId: randomUUID(), revision, target: { kind: 'phone', deviceId: 'fixture' } };
    for (const values of [{}, { text: 0 }, { text: '', unexpected: true }]) {
        const rejected = await send('/runs', 'POST', { ...command, parameters: values });
        assert.equal(rejected.status, 400, await rejected.clone().text());
        assert.equal((await rejected.json()).errorCode, 'SHORTCUT_PARAMETER_INVALID');
    }
    assert.equal(calls.length, 0);
    assert.equal((await nativeHttpTestFetch(`${url}/runs/${command.executionId}`)).status, 404);
    const values = { text: '', enabled: false, extra: { $param: 'literal data' } };
    const started = await send('/runs', 'POST', { ...command, parameters: values });
    assert.equal(started.status, 200, await started.clone().text());
    const { data } = await started.json();
    assert.equal(data.state, 'succeeded', JSON.stringify(data));
    assert.equal(calls[0].text, '');
    assert.deepEqual(calls[0].nested, [0, false, { $param: 'literal data' }]);
    const replay = await send('/runs', 'POST', { ...command, parameters: { extra: values.extra, text: '', enabled: false } });
    assert.deepEqual((await replay.json()).data, data);
    assert.equal((await send('/runs', 'POST', { ...command, parameters: { ...values, enabled: true } })).status, 409);
    assert.equal(calls.length, 1);
});
test('role Skills share one native searchable source on every host and retain real detail handles', async t => {
    const f = await fixture(t, 1000);
    const skillRoot = path.join(f.roleDirectory('first'), 'skills', 'packaging-guide');
    fs.mkdirSync(skillRoot, { recursive: true });
    fs.writeFileSync(path.join(skillRoot, 'SKILL.md'), '---\nname: packaging-guide\ndescription: 打包发布、核验交付与群聊回执\n---\n\n# 打包工作流\n\nOriginal full body stays in its owner.\n');
    const registration = f.registry.registerOperations('skill-owner', createPersonaSkillOperations({
        roleDirectory: f.roleDirectory,
        querySkills: async (directory, id) => id ? getRoleSkill(directory, id) : listRoleSkills(directory),
        archive: async () => { throw new Error('Archive is outside this search fixture.'); }, reportCleanupError: () => {}
    }));
    t.after(() => registration.dispose());
    const result = await f.read('scope=skills&q=' + encodeURIComponent('打包') + '&agent=first');
    assert.equal(result.status, 200);
    assert.equal(result.data.items.length, 1);
    const item = result.data.items[0];
    assert.equal(item.source, 'skills');
    assert.equal(item.origin.skillId, 'packaging-guide');
    assert.equal(item.agent, 'first');
    assert.equal(item.handle.operationId, 'manager.personas.skills.detail');
    const detail = await (await nativeHttpTestFetch(f.base + item.handle.detailUrl)).json();
    assert.match(detail.data.content, /Original full body/);
    assert.doesNotMatch(item.excerpt, /Original full body/);
    const mixed = await f.read('agent=first&limit=20');
    assert.ok(mixed.data.items.some((entry: any) => entry.source === 'skills'), 'Skills remain visible alongside a large message corpus.');
    assert.equal((await f.read('scope=skills&q=' + encodeURIComponent('打包') + '&agent=second')).data.items.length, 0);
    await registration.dispose();
    assert.equal((await f.read('scope=skills&q=' + encodeURIComponent('打包'))).status, 400);
});

test('an appended and backdated message does not invalidate or shift the original search continuation', async t => {
    const f = await fixture(t, 7);
    const query = 'scope=messages&agent=first&limit=2&q=' + encodeURIComponent('空调');
    const first = await f.read(query);
    assert.equal(first.status, 200);
    assert.ok(first.data.nextCursor);
    const file = path.join(f.roleDirectory('first'), 'conversation', 'current.jsonl');
    fs.appendFileSync(file, JSON.stringify({ schemaVersion: 1, id: 'backdated-new', sequence: 8, time: 1794477601, direction: 'inbound', adapter: 'voice', conversationKey: 'group:test', kind: 'group', text: '卧室 空调 新追加' }) + '\n');
    refreshMessageHistoryIndex(f.roleDirectory('first'), path.join(f.roleDirectory('first'), 'fixture.sqlite'));
    const items = [...first.data.items];
    let cursor = first.data.nextCursor;
    while (cursor) {
        const page = await f.read(query + '&cursor=' + encodeURIComponent(cursor));
        assert.equal(page.status, 200, JSON.stringify(page));
        items.push(...page.data.items); cursor = page.data.nextCursor;
    }
    assert.equal(items.length, 6);
    assert.equal(new Set(items.map(item => item.origin.recordId)).size, 6);
    assert.ok(!items.some(item => item.origin.recordId === 'backdated-new'));
    const refreshed = await f.read('scope=messages&agent=first&limit=20&q=' + encodeURIComponent('空调'));
    assert.ok(refreshed.data.items.some((item: any) => item.origin.recordId === 'backdated-new'));
});

test('unknown plugin data sources register without host edits and retire with their real operation', async t => {
    const f = await fixture(t);
    const source = f.registry.registerOperations('new-atlas-data-owner', [{
        contract: fixtureApiContract({ operationId: 'new.atlas.catalog', method: 'GET', pathTemplate: '/api/new-atlas/catalog',
            searchable: { scope: 'new-atlas', legend: '插件地图', kinds: ['map'] } }),
        searchLanes: () => [{ key: 'catalog', source: 'new-atlas', agent: null, read: async () => ({ version: 'one', complete: true,
            items: [{ source: 'new-atlas', kind: 'map', agent: null, label: '星图地图', excerpt: '真实插件数据', searchText: '星图地图',
                origin: { mapId: 'first' }, detailUrl: '/api/new-atlas/catalog', handle: { detailUrl: '/api/new-atlas/catalog' } }] }) }],
        handler: () => ({ status: 200, body: {} })
    }]);
    t.after(() => source.dispose());
    const result = await f.read('scope=new-atlas&q=' + encodeURIComponent('星图'));
    assert.equal(result.data.items[0].source, 'new-atlas');
    assert.ok(result.data.capabilities.scopes.includes('new-atlas'));
    const broken = f.registry.registerOperations('independent-broken-search-owner', [{
        contract: fixtureApiContract({ operationId: 'new.broken.catalog', method: 'GET', pathTemplate: '/api/new-broken',
            searchable: { scope: 'new-broken', legend: '坏来源', kinds: ['map'] } }),
        searchLanes: () => { throw new Error('OWNER_SEARCH_UNAVAILABLE'); }, handler: () => ({ status: 200, body: {} })
    }]);
    t.after(() => broken.dispose());
    const partial = await f.read('scope=new-atlas,new-broken&q=' + encodeURIComponent('星图'));
    assert.equal(partial.status, 200);
    assert.equal(partial.data.items[0].source, 'new-atlas');
    assert.ok(partial.data.degraded.some((entry: any) => entry.source === 'new-broken'));
    await source.dispose();
    assert.equal((await f.read('scope=new-atlas')).status, 400);
});
test('message and identity search use original role records, types and exact detail handles', async t => {
    const f = await fixture(t, 0, true);
    const role = f.roleDirectory('first');
    const delivery = await appendPersonaChatReply(role, {
        sessionId: 'sender-task', sessionTitle: '控制面协调', text: '最近投递正文标识',
        kind: 'agent_delivery', deliveryId: 'original-delivery', targetSessionId: 'target-task', targetSessionTitle: '目标任务标题'
    });
    assert.ok(delivery);
    const file = path.join(role, 'conversation', 'current.jsonl');
    fs.appendFileSync(file, JSON.stringify({ schemaVersion: 1, id: 'endpoint-reply', sequence: 1, time: 1794477600,
        direction: 'outbound', adapter: 'napcat', conversationKey: 'group:test', kind: 'reply_sent',
        sender: '测试回复者', target: '测试目标群', text: '无关的正文' }) + '\n');
    refreshMessageHistoryIndex(role, path.join(role, 'fixture.sqlite'));
    updateIdentityRelation(role, { kind: 'participant', participantId: 'person', participantKind: 'person',
        displayName: '测试人物', aliases: ['唯一人物别名'], status: 'candidate' });
    updatePersonaVoiceIdentity(role, { sourceHostId: 'voice-host', voiceprintId: 'test-voice', displayName: '测试声纹' });
    const situation = recordConversationSituation(role, '特定路由标识', 'group_message',
        conversationSituationForIdentity(undefined, { conversationId: 'original-conversation', messageIds: ['situation-message'] }))!;

    const search = (scope: string, q: string, filters = {}) => f.read(new URLSearchParams({ scope, q, agent: 'first', ...filters }).toString());
    const chat = await search('messages', '目标任务标题', { kind: 'agent_delivery' });
    assert.equal(chat.status, 200, JSON.stringify(chat));
    assert.equal(chat.data.items.length, 1);
    assert.equal(chat.data.items[0].origin.recordId, delivery.id);
    await appendPersonaChatReply(role, { sessionId: 'later', turnId: 'later-turn', text: 'Later append does not shift the original detail offset' });
    const detail = await (await nativeHttpTestFetch(f.base + chat.data.items[0].handle.detailUrl)).json();
    assert.deepEqual(detail.data.entries.map((entry: any) => entry.id), [delivery.id]);
    assert.equal((await search('messages', '测试回复者', { kind: 'reply_sent' })).data.items[0].origin.recordId, 'endpoint-reply');
    const narrowed = await search('all', '最近投递正文标识', { adapter: 'napcat' });
    assert.ok(narrowed.data.items.every((item: any) => item.origin.ledger !== 'persona-chat-history'));
    assert.ok(narrowed.data.coverage.excluded.some((entry: any) => entry.source === 'identities'));

    const identity = await search('identities', '唯一人物别名');
    assert.equal(identity.data.items[0].kind, 'participant');
    assert.equal(identity.data.items[0].state, 'candidate');
    assert.equal((await f.read('scope=identities&agent=second')).data.items.length, 0);
    const voice = await search('identities', '测试声纹', { kind: 'voice_identity' });
    assert.equal(voice.data.items[0].handle.operationId, 'manager.personas.identities.voice.read');
    const voiceDetail = await (await nativeHttpTestFetch(f.base + voice.data.items[0].handle.detailUrl)).json();
    assert.equal(voiceDetail.data.identity.voiceprintId, 'test-voice');
    const scenarios = await search('scenarios', '特定路由标识');
    assert.equal(scenarios.data.items[0].origin.recordId, situation.id);
    const scenarioDetail = await (await nativeHttpTestFetch(f.base + scenarios.data.items[0].handle.detailUrl)).json();
    assert.equal(scenarioDetail.data.id, situation.id);
});

test('message search reads old connection IDs and old role delivery rows through the HTTP entry', async t => {
    const f = await fixture(t, 0, true, {
        deliveryRole: id => id === 'target-session' ? 'first' : undefined,
        deliveryRecords: () => [{
            id: 'original-receipt', deliveryId: 'original-receipt', intentId: 'caller-receipt',
            state: 'awaiting_confirmation', ownerScope: 'manager',
            source: { kind: 'connection', connection: { managerInstanceId: 'fixture', transport: 'local', id: 'connection-receipt' } },
            target: { kind: 'local', provider: 'codex', sessionId: 'target-session' },
        }],
    });
    const root = f.roleDirectory('first');
    const delivery = await appendPersonaChatReply(root, {
        sessionId: 'source-session', targetSessionId: 'target-session', kind: 'agent_delivery',
        deliveryId: 'older-delivery', text: 'Older message body',
    });
    assert.ok(delivery);
    fs.appendFileSync(path.join(root, 'chat-history', 'final-replies.jsonl'), Array.from({ length: 101 }, (_, i) =>
        JSON.stringify({ id: `later-${i}`, turnId: `turn-${i}`, sessionId: 'other-session', receivedAt: observed, text: 'Newer message body' }),
    ).join('\n') + '\n');
    const receipt = await f.read('scope=messages&q=connection-receipt&agent=first');
    assert.equal(receipt.data.items[0]?.status, 'awaiting_confirmation');
    assert.deepEqual((await f.read('scope=messages&q=connection-receipt&agent=second')).data.items, []);
    const older = await f.read('scope=messages&q=older-delivery&agent=first');
    assert.equal(older.data.items[0]?.origin.recordId, delivery.id);
    const detail = await (await nativeHttpTestFetch(f.base + older.data.items[0].handle.detailUrl)).json();
    assert.equal(detail.data.entries[0]?.text, 'Older message body');
});

async function fixture(t: test.TestContext, messageCount = 3, nativeRoleHistory = false,
    delivery: Pick<UnifiedSearchSourceContext, 'deliveryRecords' | 'deliveryRole'> = {}) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'rabi-unified-search-'));
    const roles = [{ roleId: 'first' }, { roleId: 'second' }];
    const roleDirectory = (roleId: string) => path.join(directory, roleId);
    for (const { roleId } of roles) {
        const root = roleDirectory(roleId);
        fs.mkdirSync(path.join(root, 'memory', 'recent'), { recursive: true });
        fs.mkdirSync(path.join(root, 'conversation', 'archive'), { recursive: true });
        fs.writeFileSync(path.join(root, 'memory', 'recent', 'location.json'), JSON.stringify({ id: 'location', title: '卧室 空调', focus: '位置', content: '昨日记录的位置', keywords: ['卧室', '空调'], createdAt: observed, updatedAt: updated,
            searchEvidence: { state: 'candidate', observedAt: observed, expiresAt: '2026-11-14T10:00:00.000Z', evidenceRefs: ['/fixture/original-observation'] } }));
        fs.writeFileSync(path.join(root, 'conversation', 'current.jsonl'), Array.from({ length: roleId === 'first' ? messageCount : 0 }, (_, i) => JSON.stringify({ schemaVersion: 1, id: 'message-' + i, sequence: i + 1, time: 1794477600 + i, direction: 'inbound', adapter: i % 2 ? 'napcat' : 'voice', conversationKey: 'group:test', kind: 'group', text: i === 0 ? '我可能在卧室' : '卧室 空调 ' + i })).join('\n') + '\n');
        fs.writeFileSync(path.join(root, 'conversation', 'archive', 'index.json'), JSON.stringify({ schemaVersion: 1, nextSequence: messageCount + 1, archives: [] }));
        refreshMessageHistoryIndex(root, path.join(root, 'fixture.sqlite'));
    }
    const service = new KnowledgeSearchService({ watch: false, readDelta: async (dir, previous) => readKnowledgeStorageDelta(dir, previous) });
    for (const { roleId } of roles)
        await service.reload(roleId, roleDirectory(roleId));
    const resources = ['bedroom', 'living'].map((name, i) => normalizeHomeAssistantState({ entity_id: 'climate.' + name, state: 'off', attributes: { friendly_name: i ? '客厅空调' : '卧室空调' }, last_updated: observed }));
    const devices = resources.map((resource, i) => ({ deviceId: 'device-' + i, displayName: resource.displayName, areaName: i ? '客厅' : '卧室', model: 'fixture', manufacturer: 'fixture', resources: [resource] }));
    let entityError: Error | undefined, entityDelay = 0;
    const context = { roles: () => roles, roleDirectory, knowledge: service, ...delivery,
        queryHistory: async (dir: string, query: any) => searchMessageHistoryIndexResult(dir, query, path.join(dir, 'fixture.sqlite')),
        entities: async (_request: http.IncomingMessage, signal: AbortSignal) => {
            if (entityError)
                throw entityError;
            if (entityDelay)
                await new Promise<void>((resolve, reject) => { const timer = setTimeout(resolve, entityDelay); signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true }); });
            return { schemaVersion: 1 as const, observedAt: new Date().toISOString(), devices, unassignedResources: [] };
        } };
    const registry = new ManagerPluginRouteRegistry();
    const registrations = [registry.registerOperations('discovery', createApiDiscoveryOperations(registry)), registry.registerOperations('knowledge', createPersonaKnowledgeOperations({ service, roleDirectory, roleExists: id => roles.some(role => role.roleId === id), requestCatalogRefresh: () => { } }))];
    const define = (id: string, url: string, searchable?: any) => ({ contract: fixtureApiContract({ operationId: id, method: 'GET', pathTemplate: url, description: '卧室 空调 原始合同', ...(searchable ? { searchable } : {}),
            request: { path: { type: 'object' }, query: { type: 'object' }, headers: { type: 'object' }, body: { kind: 'none' } }, effects: { mode: 'read', description: 'Fixture source read' }, responses: { '200': { mediaType: 'application/json', schema: { type: 'object' } } } }), handler: () => ({ status: 200, body: { code: 0, data: { resources } } }) });
    registrations.push(registry.registerOperations('message-owner', nativeRoleHistory
        ? createPersonaHistoryOperations({ roleDir: roleDirectory, readTasks: () => [], query: async () => { throw new Error('Voice transcripts are outside this fixture.'); }, queryHistory: context.queryHistory })
        : [define('fixture.messages', '/fixture/messages', { scope: 'messages', legend: '原始聊天记录', kinds: ['group'] })]));
    if (nativeRoleHistory) registrations.push(registry.registerOperations('identity-owner', createPersonaIdentityOperations({ roleDirectory })));
    registrations.push(registry.registerOperations('entity-owner', [define('fixture.entities', '/api/agent/xiaomi-home/resources', { scope: 'entities', legend: '设备实体', kinds: ['*'] }), define('fixture.entity.read', '/api/agent/xiaomi-home/resources/:resourceId'), define('fixture.entity.actions', '/api/agent/xiaomi-home/entity-actions')]));
    registrations.push(registry.registerOperations('unified', [createUnifiedSearchOperation(registry, context)]));
    const server = http.createServer((request, response) => {
        if (request.url === '/meta') {
            response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ applicationGenerationId: 'unmanaged', managerInstanceId: 'unmanaged', managerBaseUrl: base, health: { live: true, state: 'healthy' } }));
            return;
        }
        markAuthenticatedConnectionRequest(request);
        if (!registry.handle(request, new URL(request.url!, 'http://fixture'), response))
            response.writeHead(404).end('{}');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = 'http://127.0.0.1:' + (server.address() as {
        port: number;
    }).port;
    t.after(async () => {
        server.closeAllConnections();
        await new Promise<void>(resolve => server.close(() => resolve()));
        for (const registration of registrations)
            await registration.dispose();
        await service.close();
        assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()));
        assert.ok(path.basename(directory).startsWith('rabi-unified-search-'));
        fs.rmSync(directory, { recursive: true, force: true });
    });
    const read = async (query: string, headers?: Record<string, string>) => { const response = await nativeHttpTestFetch(base + '/api/search?' + query, { headers }); return { status: response.status, ...await response.json() }; };
    return { context, registry, base, read, service, roleDirectory, resources, setEntityError: (error: Error) => entityError = error, setEntityDelay: (delay: number) => entityDelay = delay };
}
function assertCounts(data: any) {
    for (const source of data.coverage.sources)
        assert.equal(source.returned, data.items.filter((item: any) => item.source === source.source).length);
    assert.equal(data.facets.countScope, 'page');
    assert.equal(Object.values(data.facets.bySource).reduce((a: number, b: any) => a + b, 0), data.items.length);
}
test('scenario 1 — 1000 messages retain all four matching sources on the default first page', async (t) => {
    const f = await fixture(t, 1000), response = await f.read('q=' + encodeURIComponent('卧室 空调') + '&limit=20');
    assert.equal(response.status, 200);
    assert.equal(response.data.items.length, 20);
    assert.deepEqual(new Set(response.data.items.map((item: any) => item.source)), new Set(['knowledge', 'messages', 'operations', 'entities']));
    assertCounts(response.data);
});
test('scenario 2 — limit=1 starts with the strongest candidate and traverses stable sources without repeats', { timeout: 180000 }, async (t) => {
    const f = await fixture(t, 1000), query = 'q=' + encodeURIComponent('卧室 空调') + '&limit=1&budgetMs=10000';
    let cursor: string | null = null;
    const seen = new Set<string>(), sources: string[] = [];
    do {
        const response = await f.read(query + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
        assert.equal(response.status, 200, JSON.stringify({ seen: seen.size, errorCode: response.errorCode, source: response.source, message: response.message }));
        assertCounts(response.data);
        for (const item of response.data.items) {
            const key = JSON.stringify([item.source, item.origin]);
            assert.ok(!seen.has(key), key);
            seen.add(key);
            sources.push(item.source);
        }
        cursor = response.data.nextCursor;
    } while (cursor);
    const all = await f.read(query.replace('limit=1', 'limit=200'));
    assert.equal(sources[0], all.data.items[0].source);
    assert.deepEqual(new Set(sources), new Set(['knowledge', 'messages', 'operations', 'entities']));
    let count = all.data.items.length, c = all.data.nextCursor;
    while (c) {
        const page = await f.read(query.replace('limit=1', 'limit=200') + '&cursor=' + encodeURIComponent(c));
        count += page.data.items.length;
        c = page.data.nextCursor;
    }
    assert.equal(seen.size, count);
    assert.ok(count >= 1005);
});
test('intent and field evidence determine the first HTTP result across sources and page sizes', async t => {
    const f = await fixture(t, 0);
    const packageRecords = [
        { source: 'skills', kind: 'skill', id: 'build-guide', label: 'PangHu 客户端打包', excerpt: '构建与交付步骤', searchKeywords: ['打包'], originKey: 'skillId' },
        { source: 'knowledge', kind: 'plan', id: 'wait-for-package', label: 'PangHu 等待打包', excerpt: '已提交，等待打包规范同步', originKey: 'recordId' },
        { source: 'knowledge', kind: 'recent', id: 'build-report', label: '打包备忘', excerpt: '曾讨论发包并查阅打包规范', originKey: 'recordId', time: '2020-01-02T10:00:00.000Z' },
        { source: 'messages', kind: 'reply_sent', id: 'group-receipt', label: '打包交付回执', excerpt: '本次已发包并核对文件回执', originKey: 'recordId', time: '2020-01-01T10:00:00.000Z' },
        { source: 'devices', kind: 'computer', id: 'desktop-id', label: 'Build PC', excerpt: '在线', searchNames: ['打包机'], originKey: 'deviceId' },
        { source: 'sessions', kind: 'session', id: 'native-session-42', label: '回归验收跟进', excerpt: '工作区记录', originKey: 'sessionId' },
        { source: 'skills', kind: 'skill', id: 'japanese-guide', label: 'バックアップ運用', excerpt: '運用の手順', originKey: 'skillId' },
        { source: 'knowledge', kind: 'recent', id: 'japanese-note', label: '作業記録', excerpt: 'バックアップ運用手順の問い合わせ', originKey: 'recordId' },
    ];
    const registrations = new Map<string, typeof packageRecords>();
    for (const row of packageRecords) {
        const items = registrations.get(row.source) ?? [];
        items.push(row);
        registrations.set(row.source, items);
    }
    const registration = f.registry.registerOperations('ranking-fixtures', [...registrations].map(([source, rows]) => ({
        contract: fixtureApiContract({ operationId: 'rank.fixture.' + source, method: 'GET', pathTemplate: '/fixture/rank/' + source,
            searchable: { scope: source, legend: source, kinds: [...new Set(rows.map(row => row.kind))] } }),
        searchLanes: () => [{ key: source, source, agent: null, async read() {
            return { complete: true, version: 'one', items: rows.map(row => {
                const detailUrl = '/fixture/rank/' + source + '/' + row.id;
                return { source, kind: row.kind, label: row.label, excerpt: row.excerpt, agent: null, detailUrl,
                    origin: { [row.originKey]: row.id }, handle: { detailUrl }, searchNames: row.searchNames, searchKeywords: row.searchKeywords,
                    searchText: [row.id, row.label, row.excerpt, ...(row.searchNames ?? []), ...(row.searchKeywords ?? [])].join(' '),
                    ...(row.time ? { evidence: { observedAt: row.time } } : {}) };
            }) };
        } }],
        handler: () => ({ status: 200, body: {} })
    })));
    t.after(() => registration.dispose());
    for (const [q, expected, options] of [
        ['打包规范', 'build-guide'],
        ['PangHu 打包规范', 'build-guide'],
        ['上次发的包', 'group-receipt'],
        ['打包机', 'desktop-id'],
        ['native-session-42', 'native-session-42'],
        ['バックアップ運用手順', 'japanese-guide'],
        ['fixture.entity.read', 'fixture.entity.read'],
        ['卧室空调当前状态', f.resources[0]!.resourceId],
        ['打包', 'build-report', { sort: 'recent', scope: 'knowledge,messages' }],
        ['PangHu 打包规范', 'wait-for-package', { scope: 'knowledge', match: 'all', limit: '10' }],
    ] as const) {
        const result = await f.read(new URLSearchParams({ q, limit: '1', ...options }).toString());
        assert.equal(result.status, 200, q);
        const first = result.data.items[0];
        assert.ok(first && Object.values(first.origin).includes(expected), q + ' → ' + first?.label);
        assert.equal(first.searchNames, undefined);
        assert.equal(first.searchKeywords, undefined);
    }
    const first = await f.read('q=' + encodeURIComponent('打包') + '&limit=1');
    const oldCursor = JSON.parse(Buffer.from(first.data.nextCursor, 'base64url').toString('utf8'));
    oldCursor.version = 1;
    const expired = await f.read('q=' + encodeURIComponent('打包') + '&limit=1&cursor=' + Buffer.from(JSON.stringify(oldCursor)).toString('base64url'));
    assert.equal(expired.status, 409);
    assert.equal(expired.errorCode, 'SEARCH_CURSOR_EXPIRED');
});

test('scenario 3 — tentative original speech stays unknown and retains its source quote', async (t) => {
    const f = await fixture(t), response = await f.read('q=' + encodeURIComponent('可能') + '&scope=messages');
    const item = response.data.items[0];
    assert.equal(item.excerpt, '我可能在卧室');
    assert.equal(item.state, 'unknown');
    assert.equal(item.confidence, null);
    assert.equal(item.userConfirmed, false);
    assert.equal(item.origin.recordId, 'message-0');
    assert.ok(item.evidenceRefs.includes(item.detailUrl));
});
test("search offers exact cross-role backlinks without confusing same-ID records", async t => {
    const f = await fixture(t, 1);
    const hit = (await f.read("agent=first&scope=knowledge&q=location")).data.items[0];
    const other = (await f.read("agent=second&scope=knowledge&q=location")).data.items[0];
    const relatedItems = [{ source: hit.source, origin: hit.origin, detailUrl: hit.detailUrl, reason: "Current scope" }];
    const item = { id: "scope-change", title: "Scope change", focus: "Schedule", content: "Next release",
        keywords: ["release"], createdAt: updated, updatedAt: updated, relatedItems };
    const index = f.service.ensure("second", f.roleDirectory("second"));
    index.upsert({ kind: "recent", item });
    const readIncoming = async (url: string) => (await (await nativeHttpTestFetch(f.base + url)).json()).data;
    const result = await readIncoming(hit.referencedByUrl);
    assert.match(result.relationGuide, /relatedItems/);
    assert.deepEqual(result.items.map((row: any) => row.origin.recordId), ["scope-change"]);
    assert.deepEqual(result.items[0].relatedItems, relatedItems);
    assert.equal((await readIncoming(other.referencedByUrl)).items.length, 0);
    index.upsert({ kind: "recent", item: { ...item, relatedItems: [] } });
    assert.equal((await readIncoming(hit.referencedByUrl)).items.length, 0);
});

test('scenario 4 — knowledge modification preserves the original observation and unknown observations remain null', async (t) => {
    const f = await fixture(t), response = await f.read('scope=knowledge');
    const item = response.data.items[0];
    assert.equal(item.updatedAt, updated);
    assert.equal(item.observedAt, observed);
    assert.equal(item.state, 'candidate');
    assert.equal(item.expiresAt, '2026-11-14T10:00:00.000Z');
    const index = f.service.ensure('first', f.roleDirectory('first'));
    index.upsert({ kind: 'recent', item: { id: 'unknown', title: '无观测', focus: '位置', content: '位置', keywords: ['位置'], createdAt: updated, updatedAt: updated } });
    const unknown = await f.read('scope=knowledge&q=' + encodeURIComponent('无观测'));
    assert.equal(unknown.data.items[0].observedAt, null);
});
test('scenario 5 — entity observations and current retrieval times remain distinct', async (t) => {
    const f = await fixture(t), response = await f.read('scope=entities');
    const item = response.data.items[0];
    assert.equal(item.observedAt, observed);
    assert.ok(Date.parse(item.retrievedAt) > Date.parse(observed));
    assert.equal(item.expiresAt, null);
    assert.equal(item.state, 'unknown');
    f.resources[0]!.searchEvidence={state:'candidate',expiresAt:'2026-11-14T10:00:00.000Z',confidence:0.4,evidenceRefs:['/fixture/cache'],conflicts:[]};
    const cached=await f.read('scope=entities&q='+encodeURIComponent('卧室'));
    assert.equal(cached.data.items[0].expiresAt,'2026-11-14T10:00:00.000Z');assert.equal(cached.data.items[0].confidence,0.4);assert.equal(cached.data.items[0].state,'candidate');
    assert.equal(cached.data.coverage.sources[0].conflictCheck,'source_reported');
});
test('scenario 6 — two air conditioners retain separate real resources and readable state/action handles', async (t) => {
    const f = await fixture(t), response = await f.read('q=' + encodeURIComponent('空调') + '&scope=entities');
    assert.equal(response.data.items.length, 2);
    assert.equal(new Set(response.data.items.map((item: any) => item.origin.resourceId)).size, 2);
    for (const item of response.data.items) {
        assert.equal(item.origin.resourceId, item.handle.resourceId);
        assert.ok(item.handle.stateVersion);
        assert.equal((await nativeHttpTestFetch(f.base + item.handle.stateUrl)).status, 200);
        assert.equal((await nativeHttpTestFetch(f.base + item.handle.actionsUrl)).status, 200);
    }
    assert.deepEqual(response.data.conflicts, []);
});
test('scenario 7 — explicit owner conflict reports retain comparable candidates and evidence', async (t) => {
    const f = await fixture(t), snapshot = f.registry.catalogSnapshot(), request = new http.IncomingMessage({} as any), lanes = createSearchLanes(f.context, snapshot, request);
    const lane = lanes.find(item => item.source === 'knowledge')!;
    const original = lane.read;
    lane.read = async (options) => { const batch = await original(options); return { ...batch, conflicts: [{ subjectRef: 'home:bedroom', field: 'power', timeRange: { from: observed, to: updated }, reportedBy: 'knowledge', candidates: [{ itemRef: { source: 'knowledge', origin: batch.items[0]!.origin }, value: 'on', evidenceRefs: ['/fixture/on'] }, { itemRef: { source: 'entities', origin: { resourceId: 'home:ha:climate.bedroom' } }, value: 'off', evidenceRefs: ['/fixture/off'] }] }] }; };
    const response = await runUnifiedSearch({ snapshot, query: parseSearchQuery(new URLSearchParams('q=' + encodeURIComponent('空调')), snapshot), lanes });
    assert.equal(response.body.data.conflicts.length, 1);
    assert.equal(response.body.data.conflicts[0]!.candidates.length, 2);
    assert.equal(response.body.data.coverage.sources.find(item => item.source === 'knowledge')!.conflictCheck, 'source_reported');
});
test('scenario 8 — zero keyword hits still disclose the complete catalog and real contract entry', async (t) => {
    const f = await fixture(t), response = await f.read('q=deliberately-no-match');
    assert.deepEqual(response.data.items, []);
    const catalog = await (await nativeHttpTestFetch(f.base + response.data.capabilities.operationsUrl + '?query=manager.search')).json();
    assert.ok(catalog.data.items.some((item: any) => item.operationId === 'manager.search'));
    assert.equal((await nativeHttpTestFetch(f.base + response.data.capabilities.contractUrl)).status, 200);
});
test('scenario 9 — strict scope, kinds and all-keyword filters constrain every returned candidate', async (t) => {
    const f = await fixture(t), strict = await f.read('scope=operations&strict=1&q=' + encodeURIComponent('卧室 空调') + '&match=all');
    assert.ok(strict.data.items.length);
    assert.ok(strict.data.items.every((item: any) => item.source === 'operations'));
    const both = await f.read('q=' + encodeURIComponent('卧室 空调') + '&match=all');
    assert.ok(both.data.items.every((item: any) => !item.excerpt.includes('我可能')));
    const climate = await f.read('kind=climate&strict=1&q=' + encodeURIComponent('卧室 空调'));
    assert.ok(climate.data.items.length);
    assert.ok(climate.data.items.every((item: any) => item.kind === 'climate'));
    const sentence = await f.read('q=' + encodeURIComponent('帮我开一下卧室的空调'));
    assert.ok(sentence.data.items.some((item: any) => item.source === 'entities'));
    assert.ok(sentence.data.items.some((item: any) => item.source === 'operations'));
});
test('scenario 10 — a malformed owner item preserves healthy neighbors and accurate coverage', async (t) => {
    const f = await fixture(t), snapshot = f.registry.catalogSnapshot();
    const lanes = createSearchLanes(f.context, snapshot, new http.IncomingMessage({} as any));
    const lane = lanes.find(item => item.source === 'knowledge')!, read = lane.read;
    lane.read = async (options) => { const result = await read(options); result.items.splice(0, 0, { source: 'knowledge', kind: 'recent', agent: 'first', label: '', origin: {}, detailUrl: '', handle: { detailUrl: '' }, excerpt: '', searchText: '空调' }); return result; };
    const response = await runUnifiedSearch({ snapshot, query: parseSearchQuery(new URLSearchParams('q=' + encodeURIComponent('空调')), snapshot), lanes });
    assert.equal(response.status, 200);
    assert.ok(response.body.data.items.length);
    assert.equal(response.body.data.coverage.state, 'partial');
    assertCounts(response.body.data);
});
test('scenario 11 — failed or over-budget sources preserve successful results and report their gaps', async (t) => {
    const f = await fixture(t);
    f.setEntityError(Object.assign(new Error('HA not authorized'), { code: 'xiaomi_home_authorization_required' }));
    const failed = await f.read('q=' + encodeURIComponent('空调'));
    assert.equal(failed.status, 200);
    assert.equal(failed.data.degraded[0].errorCode, 'xiaomi_home_authorization_required');
    assert.equal(failed.data.coverage.sources.find((item: any) => item.source === 'entities').hasMore, null);
    const only = await f.read('scope=entities');
    assert.equal(only.status, 503);
    const g = await fixture(t);
    g.setEntityDelay(100);
    const deadline = await g.read('budgetMs=30&q=' + encodeURIComponent('空调'));
    assert.equal(deadline.status, 200);
    assert.ok(deadline.data.items.length);
    assert.ok(deadline.data.degraded.some((item: any) => item.errorCode === 'DEADLINE_EXCEEDED'));
});
test('scenario 12 — changed source versions invalidate cursors, and page facets match actual items', async (t) => {
    const f = await fixture(t), first = await f.read('scope=knowledge&limit=1');
    assertCounts(first.data);
    assert.ok(first.data.nextCursor);
    f.service.ensure('first', f.roleDirectory('first')).upsert({ kind: 'recent', item: { id: 'new', title: 'new', focus: 'new', content: 'new', keywords: ['new'], createdAt: updated, updatedAt: updated } });
    const expired = await f.read('scope=knowledge&limit=1&cursor=' + encodeURIComponent(first.data.nextCursor));
    assert.equal(expired.status, 409);
    assert.equal(expired.errorCode, 'KNOWLEDGE_CURSOR_EXPIRED');
});
test('scenario 12b — a knowledge write outside this page keeps the cursor runnable', async (t) => {
    const f = await fixture(t), query = 'scope=knowledge&q=' + encodeURIComponent('卧室');
    const first = await f.read(query + '&limit=1');
    assert.equal(first.status, 200);
    assert.ok(first.data.nextCursor);
    const index = f.service.ensure('first', f.roleDirectory('first')), version = index.status().version;
    index.upsert({ kind: 'recent', item: { id: 'unrelated', title: 'unrelated', focus: 'unrelated', content: 'nothing matching this query', keywords: ['unrelated'], createdAt: updated, updatedAt: updated } });
    assert.notEqual(index.status().version, version);
    const next = await f.read(query + '&limit=1&cursor=' + encodeURIComponent(first.data.nextCursor));
    assert.equal(next.status, 200, JSON.stringify({ errorCode: next.errorCode, source: next.source, message: next.message }));
    assert.ok(next.data.items.length);
    const keys = [...first.data.items, ...next.data.items].map((item: any) => JSON.stringify([item.source, item.origin]));
    assert.equal(new Set(keys).size, keys.length);
});
test('optional caller metadata, all-role defaults, unknown roles, reserved scopes and time filtering use one contract', async (t) => {
    const f = await fixture(t);
    for (const headers of [{}, { 'x-rabiroute-agent-type': 'new-type' }, { 'x-rabiroute-agent-type': 'new-type', 'x-rabiroute-session-id': 'new-id' }] as Record<string, string>[]) {
        const response = await f.read('scope=knowledge', headers);
        assert.equal(response.status, 200);
        assert.deepEqual(new Set(response.data.items.map((item: any) => item.agent)), new Set(['first', 'second']));
        assert.equal(response.data.warnings.length, headers['x-rabiroute-session-id'] ? 0 : 1);
    }
    assert.ok((await f.read('scope=knowledge&agent=first')).data.items.every((item: any) => item.agent === 'first'));
    assert.equal((await f.read('agent=absent')).status, 404);
    assert.equal((await f.read('scope=invalid')).errorCode, 'UNKNOWN_SCOPE');
    const reserved = await f.read('scope=events,tasks');
    assert.equal(reserved.status, 200);
    assert.equal(reserved.data.coverage.state, 'partial');
    assert.equal(reserved.data.coverage.notQueried.length, 2);
    const future = await f.read('scope=knowledge&from=1999999999');
    assert.deepEqual(future.data.items, []);
    const recent = await f.read('scope=knowledge,entities&sort=recent');
    assert.ok(recent.data.items.every((item: any) => item.observedAt === observed));
    const browse = await f.read('scope=messages&limit=2');
    assert.equal(browse.status, 200);
    assert.equal(browse.data.items.length, 2);
    assert.ok(browse.data.nextCursor);
    const tail = await f.read('scope=messages&limit=2&cursor=' + encodeURIComponent(browse.data.nextCursor));
    assert.equal(tail.status, 200);
    assert.equal(tail.data.items.length, 1);
});
test('declared defaults and page bounds are the shared contract the parser enforces', async (t) => {
    const f = await fixture(t);
    const declared = await f.read('scope=knowledge');
    assert.equal(declared.status, 200);
    assert.deepEqual(declared.data.capabilities.defaults, unifiedSearchDefaults);
    assert.ok(declared.data.items.length <= unifiedSearchDefaults.limit);
    const bounded = await f.read(`scope=knowledge&limit=${unifiedSearchLimits.limit}`);
    assert.equal(bounded.status, 200);
    for (const limit of [0, unifiedSearchLimits.limit + 1]) {
        const rejected = await f.read(`scope=knowledge&limit=${limit}`);
        assert.equal(rejected.status, 400, `limit=${limit}`);
        assert.equal(rejected.errorCode, 'SEARCH_PARAMETER_INVALID');
    }
});
test('one registered search operation is visible and callable through HTTP, OpenAPI, MCP, CLI and the WebGUI catalog client', async (t) => {
    const f = await fixture(t);
    const { createManagerClient } = await import(new URL('../../apps/rabi-agent/lib/manager-client.mjs', import.meta.url).href);
    const { createApiTools } = await import(new URL('../../apps/rabi-mcp/lib/api-tools.mjs', import.meta.url).href);
    const { runManagerCommand } = await import(new URL('../../apps/rabi-agent/lib/manager-cli.mjs', import.meta.url).href);
    const client = createManagerClient({ managerUrl: f.base, credential: 'fixture-only' }), mcp = createApiTools({ client });
    t.after(() => mcp.close());
    const listed = await mcp.call('rabi_api_list', { query: '/api/search' });
    assert.ok(listed.data.operations.some((item: any) => item.id === 'manager.search'));
    const called = await mcp.call('rabi_api_call', { operationId: 'manager.search', options: { query: { q: '空调', scope: 'operations' } } });
    assert.equal(called.ok, true);
    const config = path.join(f.roleDirectory('first'), 'cli.json');
    fs.writeFileSync(config, JSON.stringify({ managerUrl: f.base, nodeCredential: 'fixture-only' }));
    const cli = await runManagerCommand(['--operation', 'manager.search', '--query', JSON.stringify({ q: '空调', scope: 'operations' })], config);
    assert.equal(cli.ok, true);
    const { readApiReference } = await import(new URL('../../ribiwebgui/src/docs/apiReferenceClient.ts', import.meta.url).href);
    const catalog = await readApiReference(new AbortController().signal, (url: string, options: any) => nativeHttpTestFetch(f.base + url, options));
    assert.ok(catalog.operations.some((item: any) => item.contract.operationId === 'manager.search'));
    const openapi = await (await nativeHttpTestFetch(f.base + '/api/agent/openapi')).json();
    assert.equal(openapi.paths['/api/search'].get.operationId, 'manager.search');
    const scopes = [...new Set(f.registry.catalogSnapshot().searchSources.map(source => source.scope))];
    assert.deepEqual(new Set(scopes), new Set(['knowledge', 'messages', 'entities', 'operations']));
});

test('role-directory changes fence the original asynchronous result and historical knowledge remains discoverable',async t=>{
  const f=await fixture(t);
  f.service.ensure('first',f.roleDirectory('first')).upsert({kind:'recent',item:{id:'historical',title:'historical',focus:'history',content:'historical evidence',keywords:['historical'],createdAt:observed,updatedAt:observed,consolidatedAt:updated}});
  const historical=await f.read('scope=knowledge&q=historical');assert.equal(historical.status,200);assert.equal(historical.data.items[0].archived,true);
  assert.throws(()=>f.service.ensure('first',f.roleDirectory('first')).candidates({deadlineAt:performance.now()-1}),/DEADLINE_EXCEEDED/);
  let entered!:()=>void,release!:()=>void;
  const arrived=new Promise<void>(resolve=>entered=resolve),held=new Promise<void>(resolve=>release=resolve),readEntities=f.context.entities;
  f.context.entities=async(request,signal)=>{entered();await held;return readEntities(request,signal);};
  const pending=f.read('q='+encodeURIComponent('空调'));
  await arrived;f.context.roleDirectory=id=>path.join(f.roleDirectory(id),'changed-owner');release();
  const changed=await pending;assert.equal(changed.status,409);assert.equal(changed.errorCode,'SEARCH_SCOPE_CHANGED');
});


test('a newly registered plugin owns searchable task semantics and executable parameter sources across entry points', async t => {
  const f = await fixture(t, 0);
  const empty = { type: 'object', additionalProperties: false };
  const resultSchema = { mediaType: 'application/json', schema: { type: 'object', additionalProperties: true } };
  const resourceId = '星图-map-1';
  const definitions = [
    { contract: fixtureApiContract({ operationId: 'new.StarAtlas.maps', method: 'GET', pathTemplate: '/api/new-star-atlas/maps', description: 'Read star atlas maps.',
        request: { path: empty, query: empty, headers: { type: 'object' }, body: { kind: 'none' } }, responses: { '200': resultSchema },
        effects: { mode: 'read', description: 'Read this plugin map inventory.' } }),
      discovery: { title: '星图地图列表', summary: '列出该插件可预览的地图及真实 ID。', category: { id: 'new.star-atlas', title: '星图' }, keywords: ['星图 地图', 'star atlas maps'] },
      handler: () => ({ status: 200, body: { code: 0, data: { maps: [{ id: resourceId }] } } }) },
    { contract: fixtureApiContract({ operationId: 'new.StarAtlas.preview', method: 'GET', pathTemplate: '/api/new-star-atlas/maps/:mapId', description: 'Read a map preview.',
        request: { path: { type: 'object', required: ['mapId'], properties: { mapId: { type: 'string', minLength: 1 } }, additionalProperties: false }, query: empty, headers: { type: 'object' }, body: { kind: 'none' } },
        responses: { '200': resultSchema }, effects: { mode: 'read', description: 'Read the chosen map preview.' } }),
      discovery: { title: '预览星图地图', summary: '从地图目录取得 ID，读取对应星图预览。', category: { id: 'new.star-atlas', title: '星图' },
        keywords: ['星图 预览', 'star atlas preview'], inputSources: [{ field: 'path.mapId', operationId: 'new.StarAtlas.maps', resultPath: '/data/maps', valuePath: '/id' }], relatedOperations: ['new.StarAtlas.maps'],
        examples: [{ title: '按目录 ID 读取', input: { path: { mapId: resourceId } } }] },
      handler: (input: { path: Readonly<Record<string, string>> }) => ({ status: 200, body: { code: 0, data: { id: input.path.mapId, preview: 'actual-plugin-preview' } } }) },
  ];
  const registration = f.registry.registerOperations('new-plugin-with-no-host-keyword-entry', definitions);
  t.after(() => registration.dispose());
  const query = '星图 预览';
  const unified = await f.read(new URLSearchParams({ q: query, scope: 'operations', match: 'all' }).toString());
  const directory = await (await nativeHttpTestFetch(f.base + '/api/agent/operations?' + new URLSearchParams({ query, match: 'all' }))).json();
  assert.deepEqual(unified.data.items.map((item: any) => item.handle.operationId), directory.data.items.map((item: any) => item.operationId));
  assert.equal(unified.data.items[0].label, '预览星图地图');
  assert.equal(unified.data.items[0].handle.discoveryQuality.state, 'complete');
  const { createManagerClient } = await import(new URL('../../apps/rabi-agent/lib/manager-client.mjs', import.meta.url).href);
  const client = createManagerClient({ managerUrl: f.base, credential: 'fixture-only' });
  const described = await client.operations.describe(unified.data.items[0].handle.operationId);
  const source = described.operation.discovery.inputSources[0];
  const inventory = await client.operations.call(source.operationId);
  const actualId = inventory.data.data.maps[0].id;
  assert.equal(actualId, resourceId);
  const called = await client.operations.call(described.operation.id, { path: { mapId: actualId } });
  assert.equal(called.data.data.preview, 'actual-plugin-preview');
  const english = await f.read('scope=operations&match=all&q=star%20atlas%20preview');
  assert.equal(english.data.items[0].handle.operationId, described.operation.id);
  const ties = f.registry.registerOperations('new-tied-operations', ['a', 'A', 'z'].map(id => ({
    contract: fixtureApiContract({ operationId: 'new.tied.' + id, method: 'GET', pathTemplate: '/api/new-tied/' + id,
      description: 'Read a provider selection.', request: { path: empty, query: { type: 'object', properties: { provider: { enum: ['new-gazelle-provider'] } } }, headers: { type: 'object' }, body: { kind: 'none' } }, responses: { '200': resultSchema } }),
    discovery: { title: '同分目录记录', summary: '读取插件选择。', category: { id: 'new.tied', title: '同分目录' }, keywords: ['同分目录'] },
    handler: () => ({ status: 200, body: { code: 0 } })
  })));
  const sameQuery = 'new-gazelle-provider';
  const sameUnified = await f.read('scope=operations&match=all&q=' + sameQuery);
  const sameDirectory = await (await nativeHttpTestFetch(f.base + '/api/agent/operations?' + new URLSearchParams({ query: sameQuery, match: 'all' }))).json();
  assert.deepEqual(sameUnified.data.items.map((item: any) => item.handle.operationId), ['new.tied.A', 'new.tied.a', 'new.tied.z']);
  assert.deepEqual(sameUnified.data.items.map((item: any) => item.handle.operationId), sameDirectory.data.items.map((item: any) => item.operationId));
  await ties.dispose();
  const cursor = (await f.read('scope=operations&limit=1&q=star%20atlas')).data.nextCursor;
  await registration.dispose();
  const unloaded = await f.read('scope=operations&q=' + encodeURIComponent(query));
  assert.equal(unloaded.data.items.length, 0);
  const staleCursor = await f.read('scope=operations&limit=1&q=star%20atlas&cursor=' + encodeURIComponent(cursor));
  assert.equal(staleCursor.status, 409);
});
test('scenario 13 — many role lanes are queued by the search, not rejected as busy by an owner pool', async (t) => {
  // A real installation can carry dozens of roles. Every role-scoped source adds a lane,
  // and an unbounded fan-out hands the surplus to owner pools whose own queues are smaller.
  const snapshot = { searchSources: [{ scope: 'notes', legend: 'fixture notes', kinds: ['note'], operationId: 'fixture.notes' }] } as unknown as ReturnType<ManagerPluginRouteRegistry['catalogSnapshot']>;
  const lanes: SearchLane[] = Array.from({ length: 40 }, (_, index) => ({
    key: 'notes:' + index, source: 'notes', agent: 'role-' + index,
    read: async () => ({ version: 'one', complete: true, items: [{ source: 'notes', kind: 'note', agent: 'role-' + index,
      label: '空调检查 ' + index, excerpt: '卧室 空调 the same words every lane shares', origin: { noteId: index },
      detailUrl: '/fixture/notes/' + index, handle: { detailUrl: '/fixture/notes/' + index }, searchText: '卧室 空调', evidence: { state: 'unknown' as const } }] })
  }));
  let inFlight = 0, peak = 0, rejections = 0;
  for (const lane of lanes) {
    const original = lane.read;
    lane.read = async options => {
      inFlight++; peak = Math.max(peak, inFlight);
      // An owner pool that refuses work beyond its own small queue is what the old code tripped.
      if (inFlight > 8) { inFlight--; rejections++; throw Object.assign(new Error('Manager read workers are busy; retry shortly.'), { code: 'busy' }); }
      try { return await original(options); } finally { inFlight--; }
    };
  }
  const response = await runUnifiedSearch({ snapshot, query: parseSearchQuery(new URLSearchParams('scope=notes&q=' + encodeURIComponent('卧室 空调') + '&limit=5&budgetMs=10000'), snapshot), lanes });
  assert.equal(response.body.data.degraded.length, 0, 'no lane may be rejected as busy');
  assert.equal(rejections, 0);
  assert.ok(peak <= 8, 'in-flight lanes stay within the configured bound, saw ' + peak);
  assert.equal(response.body.data.items.length, 5);
  assert.equal(response.body.data.coverage.sources.find(item => item.source === 'notes')?.status, 'ok');
});

test('search drops late results and never starts queued readers beyond the original deadline', async t => {
  const snapshot = { searchSources: [{ scope: 'notes', legend: 'fixture', kinds: ['note'], operationId: 'fixture.notes' }] } as unknown as ReturnType<ManagerPluginRouteRegistry['catalogSnapshot']>;
  const query = parseSearchQuery(new URLSearchParams('scope=notes&q=sample&budgetMs=5000'), snapshot);
  let now = performance.now();
  t.mock.method(performance, 'now', () => now);
  const started: number[] = [];
  const lanes: SearchLane[] = Array.from({ length: 25 }, (_, i) => ({
    key: 'notes:' + i, source: 'notes', agent: 'role-' + i,
    async read() {
      started.push(i);
      if (i === 1) now += 6000;
      return { complete: true, version: 'one', items: [] };
    }
  }));
  const result = await runUnifiedSearch({ snapshot, query, lanes });
  assert.deepEqual(started, [0, 1]);
  assert.equal(result.status, 200);
  assert.equal(result.body.data.coverage.state, 'partial');
  assert.equal(result.body.data.degraded.length, 24);
  assert.ok(result.body.data.degraded.every(row => row.errorCode === 'DEADLINE_EXCEEDED'));
  assert.deepEqual(result.body.data.coverage.sources[0].coverage.map(row => row.agent), ['role-0']);
});
