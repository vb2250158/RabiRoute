import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';
import ts from 'typescript';
import { parse } from '@vue/compiler-sfc';
import { computed, effectScope, nextTick, reactive, ref, shallowRef, watch } from 'vue';
import { endpointHistoryJoins, groupAdjacentMessages, historyConversationRows, taskHistoryJoins, type HistoryConversationItem } from '../src/historyConversationPresentation';
import { isWebPageRouteActive } from '../src/pluginPages';
import type { PersonaChatReply } from '../../src/shared/personaChatHistory';
import type { MessageContextRecord } from '../../src/messageContextStore';
import { qqConfiguredRoute, qqConversationIdentity } from '../src/qqMessagePresentation';
import { conversationListWidth, conversationPaneWidths, HISTORY_DEFAULT_WIDTH, HISTORY_DETAILS_WIDTH_KEY } from '../src/historyConversationLayout';
import { sortAgentSessions } from '../src/agentSessions/state/agentSessionList';
import { readSessionDirectory, directoryAgent, displayTask, agentNodeLabel, agentSessionProject, agentSessionMembersAvailable, agentSessionRunning, publishedSessionManifests } from '../src/agentSessions/state/agentSessionClient';
import { sessionState } from '../src/historySessionState';
import { createWebChatOutbox } from '../src/agentSessions/state/agentWebChatOutbox';
import { agentSessionDraftKey } from '../src/agentSessions/state/agentWebChatDrafts';
import { dshWebChatEvents, mergeBySequence, sessionProgressRows, webChatHistory, webChatTimeline } from '../src/agentSessions/state/agentWebChatHistory';
import { readSessionProgress } from '../src/agentSessions/state/agentSessionCache';
import { agentAvatarPresentation } from '../src/agentAdapters/agentAvatarPresentation';
import { peerManagerPath } from '../src/peerManagerTarget';

test('adjacent Agent deliveries join by source task within five minutes on the same day', () => {
  const local = new Date(2026, 11, 9, 12, 24);
  const first: PersonaChatReply = {
    id: 'first', sessionId: 'task-a', sessionTitle: 'Same title', kind: 'agent_delivery',
    receivedAt: local.toISOString(), deliveryStatus: 'delivered', text: 'First message',
  };
  const later = (elapsed: number, fields: Partial<PersonaChatReply> = {}) => ({
    ...first, id: 'next', receivedAt: new Date(local.getTime() + elapsed).toISOString(), ...fields,
  });
  assert.equal(taskHistoryJoins(first, later(299_999, { sessionTitle: 'Renamed' })), true);
  assert.equal(taskHistoryJoins(first, later(300_000)), false);
  assert.equal(taskHistoryJoins(first, later(-1)), false);
  assert.equal(taskHistoryJoins(first, later(1, { sessionId: 'task-b' })), false);
  assert.equal(taskHistoryJoins(first, later(1, {
    sourceTaskOwner: { kind: 'instance', provider: 'codex', agentId: 'codex', nodeId: 'remote' },
  })), false);
  assert.equal(taskHistoryJoins(first, later(1, { deliveryStatus: 'unconfirmed' })), false);
  assert.equal(taskHistoryJoins(first, later(1, { receivedAt: '' })), false);
  assert.equal(taskHistoryJoins(first, later(1, { kind: 'user_delivery' })), false);
  assert.equal(taskHistoryJoins({ ...first, kind: 'user_delivery' }, later(1, { kind: 'user_delivery' })), true);
  assert.equal(taskHistoryJoins(
    { ...first, receivedAt: new Date(2026, 11, 9, 23, 59).toISOString() },
    later(0, { receivedAt: new Date(2026, 11, 10, 0, 1).toISOString() }),
  ), false);
});

test('endpoint grouping keeps row identity and breaks on a new sender or unsafe delivery state', () => {
  const entry: MessageContextRecord = {
    id: 'qq-1', adapter: 'napcat', conversationKey: 'group', direction: 'inbound',
    status: 'accepted', sender: 'Same nickname', qqSenderId: '1', time: 1796819040, text: 'First standard message',
  };
  const next = { ...entry, id: 'qq-2', time: entry.time + 50 };
  const differentSender = { ...next, id: 'qq-3', qqSenderId: '2' };
  const canJoin = (previous: MessageContextRecord, current: MessageContextRecord) =>
    endpointHistoryJoins(previous, current, record => record.qqSenderId);
  const grouped = groupAdjacentMessages([entry, next, differentSender], row => row.id!, canJoin);
  assert.deepEqual([...grouped.joinsNext], ['qq-1']);
  assert.deepEqual([...grouped.joinsPrevious], ['qq-2']);
  assert.equal(canJoin(entry, { ...next, qqSenderId: undefined }), false);
  assert.equal(canJoin(entry, { ...next, direction: 'outbound' }), false);
  assert.equal(canJoin({ ...entry, status: 'failed' }, { ...next, status: 'failed' }), false);
  assert.equal(canJoin(entry, { ...next, conversationKey: 'different group' }), false);
  assert.equal(canJoin(entry, { ...next, sourceDeviceId: 'another-device' }), false);
});

test('all channels reserve reading space without discarding a wider stored preference',()=>{
  assert.equal(conversationListWidth(360,1200,true),360);
  assert.equal(conversationListWidth(360,800,true),242);
  assert.equal(conversationListWidth(360,1200,true),360);
  assert.equal(conversationListWidth(360,800,false),360);
  assert.equal(conversationListWidth(180,1200,false),200);
  assert.equal(conversationListWidth(900,1600,false),420);
  assert.equal(conversationListWidth(Number.NaN,1200,false),HISTORY_DEFAULT_WIDTH);
});


const layoutRoot = new URL('../../', import.meta.url);
const componentPath = (name:string) => new URL(name === "NapcatConversationHistory"
  ? `ribiwebgui/src/messageServices/components/${name}.vue`
  : `ribiwebgui/src/agentSessions/components/${name}.vue`,layoutRoot);
function actualLayoutHandlers(hasDetails = () => true) {
  const mounted:(()=>void)[]=[],unmounted:(()=>void)[]=[],deactivated:(()=>void)[]=[], listeners=new Map<string,()=>void>();
  const storage=new Map<string,string>([['rabiroute.history.conversation-list-width','360']]);
  const window={innerWidth:1440,addEventListener:(name:string,callback:()=>void)=>listeners.set(name,callback),removeEventListener:(name:string)=>listeners.delete(name)};
  let resize!:(entries:unknown[])=>void,disconnected=false;
  const ResizeObserver=class{constructor(callback:(entries:unknown[])=>void){resize=callback;}observe(){}disconnect(){disconnected=true;}};
  const source=readFileSync(new URL('ribiwebgui/src/historyConversationLayout.ts',layoutRoot),'utf8');
  const emitted=transformSync(source,{loader:'ts',format:'cjs',target:'es2022'}).code;
  const module={exports:{} as any};
  new Function('require','module','exports','window','localStorage','ResizeObserver',emitted)(()=>({computed,ref,watch,
    onMounted:(fn:()=>void)=>mounted.push(fn),onBeforeUnmount:(fn:()=>void)=>unmounted.push(fn),onDeactivated:(fn:()=>void)=>deactivated.push(fn)}),module,module.exports,window,
    {getItem:(key:string)=>storage.get(key)??null,setItem:(key:string,value:string)=>storage.set(key,value)},ResizeObserver);
  const state=module.exports.useHistoryConversationLayout(ref({clientWidth:1200}),hasDetails);
  mounted.forEach(fn=>fn());
  return {state,storage,window,listeners,resize:(width:number)=>resize([{contentRect:{width}}]),deactivate:()=>deactivated.forEach(fn=>fn()),
    unmount:()=>unmounted.forEach(fn=>fn()),disconnected:()=>disconnected};
}
function sfcSetup(name:string,bindings:Record<string,unknown>,expose:string) {
  bindings={defineExpose(){},onMounted(){},onBeforeUnmount(){},useRoute:()=>({query:{}}),
    useRouter:()=>({push(){}}),sharedDirectoryKey:Symbol('sharedDirectory'),inject:(_key:unknown,fallback:unknown)=>fallback,
    shallowRef, useAgentSessionOutbox:createWebChatOutbox, useAgentSessionDrafts:()=>new Map(), agentSessionDraftKey,
    dshWebChatEvents, mergeBySequence, sessionProgressRows, webChatHistory, webChatTimeline, readSessionProgress,
    bindChatHistoryScroll:()=>({dispose(){},restorePosition(){}}),...bindings};
  const parsed=parse(readFileSync(componentPath(name),'utf8'));assert.deepEqual(parsed.errors,[]);
  const source=ts.createSourceFile('fixture.ts',parsed.descriptor.scriptSetup!.content,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
  const body=source.statements.filter(node=>!ts.isImportDeclaration(node)).map(node=>node.getFullText(source)).join('\n');
  const emitted=ts.transpileModule(body,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  return new Function(...Object.keys(bindings),emitted+`;return {${expose}};`)(...Object.values(bindings));
}

test('shared session drafts and pending messages follow the member even when the grant and display name match', async () => {
  const scope = effectScope();
  const space = (id: string) => ({ id: 'space', members: [{ id, name: 'same', mine: true }], grants: [] });
  const list = shallowRef({ me: 'same', spaces: [space('member-a')] });
  const sessions = shallowRef([{ key: 'session', threadKey: 'thread', access: [{ spaceId: 'space', grantId: 'grant', canSend: true }] }]);
  const state = scope.run(() => sfcSetup('SharedAgentSessions', {
    computed, ref, nextTick, watch, onScopeDispose() {},
    useRoute: () => ({ query: { space: 'space', sharedThread: 'session' } }),
    useI18n: () => ({ t: (text: string) => text, locale: ref('en') }),
    inject: () => ({ list, sessions, accountId: ref('same-host'), revision: ref(0) }),
    workspaceRequest: async () => ({ messages: [], canSend: true })
  }, 'composer,key,outgoing,pending'))!;
  try {
    await nextTick();
    const original = state.composer.value.key;
    state.outgoing.value.push({ key: state.key.value, text: 'pending' });
    assert.equal(state.pending.value.length, 1);
    list.value = { me: 'same', spaces: [space('member-b')] };
    await nextTick();
    await nextTick();
    assert.notEqual(state.composer.value.key, original);
    assert.equal(state.pending.value.length, 0);
  } finally { scope.stop(); }
});

test('Agent rules follow the mounted bookmark and stop when role configuration disappears', () => {
  const scope = effectScope(), opened: unknown[] = [];
  const route = reactive({ params: { roleId: 'saved role' }, query: { source: 'original' } });
  const pages = ref({ mode: 'catalog', pages: [{ routeId: 'route.persona' }] });
  function mount() {
    return scope.run(() => sfcSetup('../AgentSessionsPage', {
      computed, watch, useRoute: () => route, useRouter: () => ({ push: (target: unknown) => opened.push(target) }),
      useI18n: () => ({ t: String }), provideAgentSessionDrafts() {}, provide() {}, useSharedDirectory() {},
      onActivated() {}, onDeactivated() {}, onScopeDispose() {}, registeredWebPages: () => [],
      onTrustedWebPageRegistrationChange() {}, pluginCatalogStore: { pages }, isWebPageRouteActive
    }, 'canConfigure,configureAgent,sourceDeviceId'))!;
  }
  try {
    const page = mount();
    assert.equal(page.canConfigure.value, true);
    page.configureAgent('codex');
    assert.deepEqual(opened, [{ path: '/roles/saved%20role/config',
      query: { tab: 'automation', hookAgent: 'codex', source: 'original' } }]);
    pages.value.pages = [];
    assert.equal(page.canConfigure.value, false);
    page.configureAgent('blocked');
    pages.value.pages = [{ routeId: 'route.persona' }];
    route.query.source = 'changed';
    assert.equal(page.sourceDeviceId, 'original');
    page.configureAgent('stale');
    route.params.roleId = '';
    const standalone = mount();
    assert.equal(standalone.sourceDeviceId, 'changed');
    assert.equal(standalone.canConfigure.value, false);
    standalone.configureAgent('standalone');
    assert.equal(opened.length, 1);
  } finally { scope.stop(); }
});

test('Agent timeline keeps dates stable during side reads and offers a jump back from older messages', async () => {
  const scope = effectScope();
  const reads: Array<{ signal: AbortSignal; finish: (page: unknown) => void }> = [];
  const state = scope.run(() => sfcSetup('AgentSessions', {
    reactive, computed, ref, watch, nextTick, defineProps: () => ({ roleId: 'fixture', sourceDeviceId: '', active: false }),
    pluginCatalogStore: { currentCatalog: () => null }, publishedSessionManifests, peerManagerPath,
    document: Object.assign(new EventTarget(), { hidden: false }), window: new EventTarget(),
    useI18n: () => ({ t: (text: string) => text, locale: ref('en') }),
    writeAgentSessionSelection() {}, agentSessionMembersAvailable: () => true, userFacingError: () => 'unavailable',
    createAgentSessionClient: () => ({
      members: (_owner: unknown, _id: string, _offset: number, signal: AbortSignal) =>
        new Promise(finish => reads.push({ signal, finish }))
    })
  }, 'entries,chooseRoot,events,rowTimes,query,layout,loadMembers,members,memberRead,unread,awayFromLatest,showLatest'))!;
  try {
    const source = 'local\u0000fixture';
    state.entries.set(source, { node: { id: 'local' }, agent: { key: 'fixture', provider: 'crush' },
      tasks: [{ id: 'a' }, { id: 'b' }], live: true });
    state.chooseRoot(source + '\u0000a');
    const pane = Object.assign(new EventTarget(), { scrollTop: 20, scrollHeight: 1600, clientHeight: 400 });
    state.layout.value = { scrollElement: pane, restoreScroll(top: number) { pane.scrollTop = Math.min(1200, top); } };
    await nextTick();
    state.events.value = ['2026-06-01T10:30', '2026-06-01T10:32', '2026-06-02T09:00', ''].map((time, sequence) =>
      ({ time, sequence, id: String(sequence), role: 'assistant', text: 'row ' + sequence }));
    const dates = state.rowTimes.value;
    assert.deepEqual(dates.map((row: { heading?: string }) => !!row.heading), [true, false, true, false]);
    assert.equal(dates[3].time, undefined);
    pane.dispatchEvent(new Event('scroll'));
    assert.equal(state.awayFromLatest.value, true);
    state.unread.value = true;
    state.showLatest();
    assert.equal(pane.scrollTop, 1200);
    assert.equal(state.awayFromLatest.value || state.unread.value, false);
    state.query.value = 'fixture';
    const initial = state.loadMembers('initial');
    assert.equal(state.memberRead.value, 'initial');
    reads[0]!.finish({ items: [{ id: 'child' }], nextOffset: 1 });
    await initial;
    assert.equal(state.rowTimes.value, dates);
    const more = state.loadMembers('more');
    assert.equal(state.memberRead.value, 'more');
    state.chooseRoot(source + '\u0000b');
    await nextTick();
    assert.equal(reads[1]!.signal.aborted, true);
    reads[1]!.finish({ items: [{ id: 'old-child' }], nextOffset: null });
    await more;
    assert.deepEqual(state.members.value, []);
    assert.equal(state.memberRead.value, '');
  } finally { scope.stop(); }
});

for (const roleId of ['fixture', '']) test('Agent sessions render cached rows, coalesce changes, recover and discard denied or late results (' + (roleId ? 'role' : 'standalone') + ')', async () => {
  const source = roleId ? 'original-device' : '';
  const scope = effectScope(), props = reactive({ roleId, sourceDeviceId: source, active:false }), events = new EventTarget();
  const calls:string[] = [], pending:Array<(r:Response)=>void> = [], snapshots:unknown[] = [];
  const node = {id:'local', kind:'local', name:'local', online:true};
  const agent = {key:'local:codex', provider:'codex', id:'local:local:codex', routes:[]};
  const cached = {key:'local\u0000local:codex', node, agent, tasks:[{id:'old',title:'cached'},{id:'Untitled-42'}], nextOffset:null, readAt:Date.now()};
  const state = scope.run(() => sfcSetup('AgentSessions', {
    reactive, computed, ref, watch, defineProps:()=>props, onBeforeUnmount:()=>{},
    fetch:(url:string)=>{ calls.push(url); return new Promise<Response>(d=>pending.push(d)); },
    useI18n:()=>({t:(s:string)=>s,locale:ref('zh')}),
    managerEventSource:()=>Object.assign(events,{close(){}}), pluginCatalogStore:{currentCatalog:()=>null,agentAdapters:ref([])},
    agentAvatarPresentation, sessionState, sortAgentSessions,
    readSessionDirectory, directoryAgent, displayTask, publishedSessionManifests, agentSessionMembersAvailable,
    agentSessionRunning, agentNodeLabel, agentSessionProject, deviceSystemIcon:()=>'',
    readAgentSessionSelection:()=>undefined, writeAgentSessionSelection(){},
    readAgentSessionPins:()=>new Set(), writeAgentSessionPins(){},
    readAgentSessionOverview:(device:string,owner:string)=>{
      assert.deepEqual([device,owner],[source,props.roleId]);
      return {nodes:[node],pages:[cached]};
    },
    writeAgentSessionOverview:(_s:string,_r:string,v:unknown)=>snapshots.push(v),
    previewAccessDenied:(s:number)=>s===403, userFacingError:()=> 'denied',
  }, 'items,nodeLoading,nodeError,query,statusFilter,sourceFilter,visibleItems,searchLines,chooseRoot,selected,back,syncDirectory,closeDirectory'))!;
  const flush = () => new Promise<void>(d=>setImmediate(d));
  const data = {ready:true, peerReady:true, sources:[
    {sourceId:'a', host:true, instanceId:'host', agentId:'local:codex', provider:'codex', state:'ready',
      items:[{id:'new',title:'updated',state:'running',updatedAt:'2026-12-21T09:00:00Z'}]},
    {sourceId:'b', host:false, instanceId:'node', agentId:'default', provider:'codex', state:'ready',
      items:[{id:'remote',title:'remote',updatedAt:'2026-12-22T09:00:00Z'}]},
  ]};
  try {
    props.active = true;
    await nextTick();
    assert.equal(state.items.value[0].title,'cached');
    assert.equal(state.nodeLoading.value,false);
    // A missing title must leave both search by ID and the real selection path usable.
    state.query.value = 'untitled-42';
    assert.equal(state.visibleItems.value.length,1);
    assert.equal(state.visibleItems.value[0].title,'Untitled-42');
    state.chooseRoot(state.visibleItems.value[0].key);
    assert.equal(state.selected.value.id,'Untitled-42');
    state.back();
    state.query.value = '';
    events.dispatchEvent(new Event('agent_thread_directory_changed'));
    events.dispatchEvent(new Event('agent_thread_directory_changed'));
    assert.equal(calls.length,1);
    pending.shift()!(new Response(null,{status:503}));
    await flush();
    assert.equal(state.nodeError.value,'');
    assert.equal(state.items.value[0].title,'cached');
    await new Promise(r=>setTimeout(r,120));
    assert.equal(calls.length,2);
    pending.shift()!(Response.json({code:0,data}));
    await flush();
    assert.equal(state.items.value[0].title,'updated');
    assert.equal(state.items.value[0].running,true);
    // All devices are immediately searchable. A filter must not initiate a read.
    assert.equal(state.items.value[1].title, 'remote');
    state.sourceFilter.value = 'node:node';
    assert.equal(state.visibleItems.value.length, 1);
    assert.equal(state.visibleItems.value[0].title, 'remote');
    state.sourceFilter.value = '';
    state.statusFilter.value = 'running';
    assert.equal(state.visibleItems.value[0].state, 'running');
    assert.equal(state.visibleItems.value.length, 1);
    state.statusFilter.value = 'all';
    state.query.value = 'codex remote';
    assert.equal(state.visibleItems.value[0].title, 'remote');
    const lines = state.searchLines.value;
    state.query.value = '  REMO   codEX ';
    assert.equal(state.visibleItems.value[0].title, 'remote');
    assert.equal(state.searchLines.value, lines, 'subsequent keystrokes reuse the same directory text');
    state.query.value = 'codex updated';
    assert.equal(state.visibleItems.value[0].title, 'updated');
    state.query.value = '';
    assert.equal(state.items.value.length,2);
    assert.equal(calls.length,2);
    assert.ok(calls.every(path=>path.startsWith('/api/agent/thread-directory?view=overview')));
    const denied = state.syncDirectory();
    pending.shift()!(new Response(null,{status:403}));
    await denied;
    assert.equal(state.items.value.length,0);
    assert.equal(state.searchLines.value.length,0);
    assert.equal(snapshots.at(-1),undefined);
    props.active = false;
    await nextTick();
    props.roleId = 'second';
    props.active = true;
    await nextTick();
    props.active = false;
    await nextTick();
    pending.shift()!(Response.json({code:0,data}));
    await flush();
    assert.equal(state.items.value[0].title,'cached');
  } finally {
    state.closeDirectory();
    scope.stop();
  }
});

function conversationReader() {
  const scope = effectScope(), cleanup: (() => void)[] = [];
  const document = Object.assign(new EventTarget(), { hidden: false });
  const props = reactive({ roleId: 'fixture', sourceDeviceId: '', active: true });
  const reads: { id: string; signal: AbortSignal; resolve: (value: unknown) => void; reject: (reason: unknown) => void }[] = [];
  const state = scope.run(() => sfcSetup('AgentSessions', {
    reactive, computed, ref, watch, nextTick, defineProps: () => props,
    window: new EventTarget(), document,
    managerEventSource: () => Object.assign(new EventTarget(), { close() {} }),
    readAgentSessionPins: () => new Set(), readAgentSessionOverview: () => undefined,
    readAgentSessionSelection: () => undefined, writeAgentSessionSelection() {},
    readSessionDirectory: () => new Promise(() => {}),
    onBeforeUnmount: (fn: () => void) => cleanup.push(fn), useI18n: () => ({ t: (text: string) => text }),
    userFacingError: () => 'denied',
    createAgentSessionClient: () => ({
      history: (_agent: unknown, id: string, _cursor: unknown, signal: AbortSignal) =>
        new Promise((resolve, reject) => reads.push({ id, signal, resolve, reject }))
    }),
    latestAgentConversationPage: (_provider: string, read: (cursor: unknown, signal: AbortSignal) => Promise<unknown>, signal: AbortSignal) => read(undefined, signal),
    pluginCatalogStore: { currentCatalog: () => null },
    publishedSessionManifests, agentSessionMembersAvailable, peerManagerPath,
  }, 'entries,chooseRoot,events,historyError,layout,loadHistory,loadingHistory,loadingOlder,olderHistory'))!;
  const source = 'local\u0000crush';
  const choose = async (id: string) => { state.chooseRoot(source + '\u0000' + id); await nextTick(); };
  const flush = () => new Promise<void>(resolve => setImmediate(resolve));
  const page = (sequence: number) => ({
    events: [{ sequence, id: String(sequence), role: 'assistant', text: 'reply ' + sequence, time: '' }], partial: false, older: null
  });
  const visible = () => state.events.value.map((e: {sequence: number}) => e.sequence);
  state.entries.set(source, {
    node: { id: 'local', kind: 'local', online: true }, sourceId: 'first',
    agent: { key: 'crush', provider: 'crush' }, tasks: [{ id: 'a' }, { id: 'b' }], live: true
  });
  return { state, source, document, props, choose, visible, reads, page, flush,
    dispose() { cleanup.forEach(close => close()); scope.stop(); } };
}

test('a recent conversation paints before the live read, then drops stale, late and denied content', async () => {
  const { state, source, choose, visible, reads, page, flush, dispose } = conversationReader();
  try {
    await choose('a');
    reads[0]!.resolve(page(1));
    await flush();
    await choose('b');
    assert.deepEqual(visible(), []);
    await choose('a');
    assert.deepEqual(visible(), [1]);
    assert.equal(reads[1]!.signal.aborted, true);
    reads[1]!.resolve(page(2));
    await flush();
    assert.deepEqual(visible(), [1]);
    reads[2]!.resolve(page(3));
    await flush();
    assert.deepEqual(visible(), [3]);
    await choose('b');
    await choose('a');
    assert.deepEqual(visible(), [3]);
    reads[4]!.reject({ status: 403 });
    await flush();
    assert.deepEqual(visible(), []);
    assert.equal(state.historyError.value, 'denied');
    await choose('b');
    await choose('a');
    assert.deepEqual(visible(), []);
    let pages = 0;
    const older = async (): Promise<unknown> => ({ ...page(9 - ++pages), older });
    const pane = Object.assign(new EventTarget(), { scrollTop: 0, scrollHeight: 640, clientHeight: 640 });
    state.layout.value = { scrollElement: pane, restoreScroll() {} };
    reads[6]!.resolve({ ...page(9), older });
    await flush();
    assert.equal(pages, 2);
    assert.deepEqual(visible(), [7, 8, 9]);
    state.entries.get(source).sourceId = 'another';
    await nextTick();
    assert.deepEqual(visible(), []);
  } finally {
    dispose();
  }
});

test('a warm switch revalidates once without rebuilding identical messages or keeping stale rows', async t => {
  const { state, choose, visible, reads, page, flush, dispose } = conversationReader();
  t.after(dispose);
  await choose('a');
  reads[0]!.resolve({ ...page(2), events: [...page(1).events, ...page(2).events] });
  await flush();
  const painted = state.events.value;
  await choose('b');
  await choose('a');
  assert.equal(state.events.value, painted);
  assert.equal(state.loadingHistory.value, false);
  void state.loadHistory();
  assert.equal(reads.length, 3);
  const older = async () => page(0);
  reads[2]!.resolve({ ...page(2), events: [...page(1).events, ...page(2).events], older });
  await flush();
  assert.equal(state.events.value, painted);
  assert.equal(state.olderHistory.value, older);
  await choose('b');
  await choose('a');
  reads[4]!.resolve(page(2));
  await flush();
  assert.deepEqual(visible(), [2]);
});

test('changes during an empty read or while hidden coalesce and fetch the final reply on return', async t => {
  const { state, source, document, choose, visible, reads, page, flush, dispose } = conversationReader();
  t.after(dispose);
  await choose('a');
  const task = state.entries.get(source).tasks[0];
  task.active = true;
  await nextTick();
  task.active = false;
  await nextTick();
  assert.equal(reads.length, 1);
  reads[0]!.resolve({ events: [], older: null, partial: false });
  await flush();
  assert.equal(reads.length, 2);
  reads[1]!.resolve({ events: [], older: null, partial: false });
  await flush();
  document.hidden = true;
  task.updatedAt = 'first';
  await nextTick();
  task.lastMessageTime = 'final';
  await nextTick();
  assert.equal(reads.length, 2);
  document.hidden = false;
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(reads.length, 3);
  reads[2]!.resolve(page(3));
  await flush();
  assert.deepEqual(visible(), [3]);
  assert.equal(reads.length, 3);
});

test('obsolete reads and invalidations stay cancelled on A to B to A and when deactivated', async t => {
  const { state, props, source, choose, visible, reads, page, flush, dispose } = conversationReader();
  t.after(dispose);
  await choose('a');
  state.entries.get(source).tasks[0].updatedAt = 'changed';
  await nextTick();
  await choose('b');
  await choose('a');
  reads[2]!.resolve(page(3));
  await flush();
  reads[0]!.resolve(page(1));
  reads[1]!.reject({ status: 403 });
  await flush();
  assert.equal(reads.length, 3);
  assert.deepEqual(visible(), [3]);
  assert.equal(state.historyError.value, '');
  await choose('b');
  assert.equal(state.loadingHistory.value, true);
  props.active = false;
  await nextTick();
  assert.equal(reads[3]!.signal.aborted, true);
  assert.equal(state.loadingHistory.value, false);
  props.active = true;
  await nextTick();
  reads[4]!.resolve(page(5));
  await flush();
  assert.deepEqual(visible(), [5]);
});

test('automatic fill keeps an empty first screen busy continuously and clears paging on a switch', async t => {
  const { state, choose, visible, reads, page, flush, dispose } = conversationReader();
  t.after(dispose);
  const pane = Object.assign(new EventTarget(), { scrollTop: 0, scrollHeight: 640, clientHeight: 640 });
  state.layout.value = { scrollElement: pane, restoreScroll() {} };
  const loading: boolean[] = [];
  const stop = watch(() => state.loadingHistory.value, value => loading.push(value), { flush: 'sync' });
  t.after(stop);
  await choose('a');
  let resolveOlder!: (value: unknown) => void;
  reads[0]!.resolve({ events: [], partial: false, older: () => new Promise(resolve => { resolveOlder = resolve; }) });
  await flush();
  assert.deepEqual(loading, [true]);
  assert.equal(state.loadingOlder.value, true);
  await choose('b');
  assert.equal(state.loadingOlder.value, false);
  assert.equal(state.loadingHistory.value, true);
  resolveOlder(page(1));
  reads[1]!.resolve(page(2));
  await flush();
  assert.equal(state.loadingHistory.value, false);
  assert.deepEqual(visible(), [2]);
});

test('returning from a child through its original session row keeps the new history read active', async () => {
  const scope = effectScope();
  const reads: { id: string; signal: AbortSignal }[] = [];
  const cleanup: (() => void)[] = [];
  const state = scope.run(() => sfcSetup('AgentSessions', {
    reactive, computed, ref, watch, defineProps: () => ({ roleId: 'fixture', sourceDeviceId: '', active: true }),
    window: new EventTarget(), document: new EventTarget(),
    managerEventSource: () => Object.assign(new EventTarget(), { close() {} }),
    readAgentSessionPins: () => new Set(), readAgentSessionOverview: () => undefined,
    readAgentSessionSelection: () => undefined,
    readSessionDirectory: () => new Promise(() => {}),
    onBeforeUnmount: (fn: () => void) => cleanup.push(fn), useI18n: () => ({ t: (text: string) => text }),
    createAgentSessionClient: () => ({
      history: (_agent: unknown, id: string, _cursor: unknown, signal: AbortSignal) => {
        reads.push({ id, signal });
        return new Promise(resolve => signal.addEventListener('abort', () => resolve({ events: [] }), { once: true }));
      }
    }),
    latestAgentConversationPage: (_provider: string, read: (cursor: unknown, signal: AbortSignal) => Promise<unknown>, signal: AbortSignal) => read(undefined, signal),
    pluginCatalogStore: { currentCatalog: () => null },
    publishedSessionManifests, agentSessionMembersAvailable, peerManagerPath,
    writeAgentSessionSelection() {}
  }, 'entries,chooseRoot,chooseMember'))!;
  const rootKey = ['local', 'crush', 'parent'].join('\u0000');
  state.entries.set(['local', 'crush'].join('\u0000'), {
    node: { id: 'local', kind: 'local', online: true },
    agent: { key: 'crush', provider: 'crush' },
    tasks: [{ id: 'parent' }],
    live: true
  });
  try {
    state.chooseRoot(rootKey);
    await nextTick();
    state.chooseMember({ id: 'child', readOnly: true });
    await nextTick();
    state.chooseRoot(rootKey);
    await nextTick();
    assert.deepEqual(reads.map(read => read.id), ['parent', 'child', 'parent']);
    assert.deepEqual(reads.map(read => read.signal.aborted), [true, true, false]);
  } finally {
    cleanup.forEach(close => close());
    scope.stop();
  }
});


test('actual width key/drag handlers retain a wider preference at the visible maximum and release pointer ownership',()=>{
  const f=actualLayoutHandlers(),state=f.state;
  assert.equal(state.width.value,360);f.resize(800);assert.equal(state.width.value,242);
  let prevented=0;state.key({key:'ArrowRight',preventDefault:()=>prevented++});
  assert.equal(prevented,1);f.resize(1200);assert.equal(state.width.value,360);
  f.resize(800);
  const capture=new Set<number>(),element={setPointerCapture:(id:number)=>capture.add(id),hasPointerCapture:(id:number)=>capture.has(id),releasePointerCapture:(id:number)=>capture.delete(id)};
  state.start({button:0,pointerId:7,clientX:100,currentTarget:element,preventDefault(){}});
  assert.equal(capture.has(7),true);state.move({pointerId:7,clientX:120});state.stop();
  assert.equal(capture.size,0);f.resize(1200);assert.equal(state.width.value,360);
  state.key({key:'ArrowLeft',preventDefault(){}});assert.equal(state.width.value,344);
  state.reset();assert.equal(state.width.value,HISTORY_DEFAULT_WIDTH);
  state.start({button:0,pointerId:8,clientX:100,currentTarget:element,preventDefault(){}});
  f.deactivate();assert.equal(capture.size,0);assert.equal(state.dragging.value,false);
  f.unmount();assert.equal(f.disconnected(),true);assert.equal(f.listeners.size,0);
});

test('actual shared layout keeps controlled mobile list/info state during background key aliases',async()=>{
  const props=reactive({items:[],selected:'stored-key',search:'',detailOpen:false,infoOpen:true,hasDetails:true});
  const detailsVisible=ref(false);
  const events:unknown[][]=[];const scope=effectScope();
  const state=scope.run(()=>sfcSetup('HistoryConversationLayout',{computed,ref,watch,defineProps:()=>props,
    defineEmits:()=>((...args:unknown[])=>{events.push(args);if(args[0]==='update:detailOpen')props.detailOpen=Boolean(args[1]);if(args[0]==='update:infoOpen')props.infoOpen=Boolean(args[1]);}),
    useI18n:()=>({t:(x:string)=>x,locale:ref('en')}),useHistoryConversationLayout:()=>({width:ref(260),maximum:ref(420),detailsVisible,dragging:ref(false),start(){},move(){},stop(){},key(){},reset(){}}),
    historyConversationRows:()=>[], historyDeviceRows:()=>[], qqConversationTime:()=>''},'detailOpen,infoOpen,choose,back'))!;
  try {
    assert.deepEqual(events.at(-1),['details-visible',true]);
    props.infoOpen=false;await nextTick();
    assert.deepEqual(events.at(-1),['details-visible',false]);
    detailsVisible.value=true;await nextTick();
    assert.deepEqual(events.at(-1),['details-visible',true]);
    props.infoOpen=true;detailsVisible.value=false;await nextTick();
    props.selected='qq-live:key';await nextTick();assert.equal(state.detailOpen.value,false);assert.equal(state.infoOpen.value,true);
    assert.equal(events.some(row=>row[0]==='update:detailOpen'),false);
    state.choose('qq-live:key');assert.equal(state.detailOpen.value,true);
    state.back();assert.equal(state.detailOpen.value,false);assert.ok(events.some(row=>row[0]==='back'));
  }finally{scope.stop();}
});

test('flat sessions retain virtual offsets across status updates, move focus locally and respect IME confirmation',async()=>{
  const session = (key:string, title = key) => ({key, title, preview:'', time:''});
  const props = reactive({items:[session('a'),session('b')], flatSessions:true, selected:'a', search:''});
  const scope = effectScope(), events:string[] = [], offsets:number[] = [], reveal:unknown[] = [];
  const state = scope.run(()=>sfcSetup('HistoryConversationLayout', {
    computed,ref,watch,nextTick,defineProps:()=>props,defineEmits:()=>((name:string)=>events.push(name)),
    useI18n:()=>({t:(x:string)=>x,locale:ref('en')}),
    useHistoryConversationLayout:()=>({width:ref(260),maximum:ref(420),detailsVisible:ref(false),dragging:ref(false)}),
  },'rows,searchEnter,root,conversationList,moveFocus,focusedKey'))!;
  try {
    const original = state.rows.value;
    const title = computed(()=>state.rows.value[0].conversation.title);
    assert.equal(title.value,'a');
    props.items = [session('a','renamed'),session('b')];
    await nextTick();
    assert.equal(state.rows.value,original);
    assert.equal(title.value,'renamed');
    state.root.value = {querySelector:()=>({focus(){},scrollIntoView:(options:unknown)=>reveal.push(options)})};
    state.conversationList.value = {scrollToIndex:(i:number)=>offsets.push(i)};
    await state.moveFocus(1);
    assert.equal(state.focusedKey.value,'b');
    assert.deepEqual(offsets,[]);
    assert.deepEqual(reveal,[{block:'nearest',inline:'nearest'}]);
    props.items = [session('b'),session('a')];
    assert.notEqual(state.rows.value,original);
    assert.deepEqual(state.rows.value.map((row:{key:string})=>row.key),['b','a']);
    state.root.value = {querySelector:()=>null};
    await state.moveFocus(1);
    assert.deepEqual(offsets,[1]);
    props.search = 'renamed';
    await nextTick();
    assert.deepEqual(offsets,[1,0]);
    state.searchEnter({isComposing:true});
    state.searchEnter({keyCode:229});
    assert.ok(!events.includes('search'));
    state.searchEnter({preventDefault(){}});
    assert.equal(events.filter(name=>name==='search').length,1);
  } finally { scope.stop(); }
});

test('actual QQ handlers preserve members and pane position across a canonical key alias, then close on a different source',async()=>{
  const props=reactive({roleId:'fixture',version:0,messageVersion:0,active:false,routes:[{routeId:'route',instanceId:'instance',name:'Current'}]});
  const cleanup:(()=>void)[]=[],scroll:number[]=[];
  const window={scrollY:700,addEventListener(){},removeEventListener(){},scrollTo:(_x:number,y:number)=>{scroll.push(y);window.scrollY=y;}};
  const scope=effectScope();
  const state=scope.run(()=>sfcSetup('NapcatConversationHistory',{computed,ref,watch,nextTick,onBeforeUnmount:(fn:()=>void)=>cleanup.push(fn),defineProps:()=>props,
    useDisplay:()=>({width:ref(390)}),useI18n:()=>({t:(x:string)=>x,locale:ref('en')}),useMessageReadSource:()=>({fetch:async()=>{throw new Error('Unexpected read in this layout-only fixture');}}),
    window,qqConfiguredRoute,qqConversationIdentity,userFacingError:String,waitForChatHistoryFrame:async(signal:AbortSignal)=>!signal.aborted},
    'conversations,selectedKey,membersOpen,detailOpen,showList,choose,conversationLayout'))!;
  const pane={scrollTop:700,addEventListener(){},removeEventListener(){}};state.conversationLayout.value={scrollElement:pane,restoreScroll:(top:number)=>{pane.scrollTop=top;}};
  const stored={conversationKey:'stored-key',gatewayId:'route',instanceId:'instance',kind:'group',target:'10001',time:1,preview:''};
  try {
    state.conversations.value=[stored];state.selectedKey.value=stored.conversationKey;await nextTick();
    state.detailOpen.value=true;state.showList();state.membersOpen.value=true;
    const canonical={...stored,conversationKey:'qq-live:key',storedConversationKey:stored.conversationKey};
    state.conversations.value=[canonical];state.selectedKey.value=canonical.conversationKey;await nextTick();
    assert.equal(state.detailOpen.value,false);assert.equal(state.membersOpen.value,true);
    window.scrollY=0;pane.scrollTop=0;await state.choose(canonical);assert.equal(state.detailOpen.value,true);assert.equal(pane.scrollTop,700);assert.equal(window.scrollY,0);assert.equal(scroll.length,0);
    state.membersOpen.value=true;
    const different={...canonical,conversationKey:'other-source',gatewayId:'other-route'};
    state.conversations.value=[canonical,different];state.selectedKey.value=different.conversationKey;await nextTick();
    assert.equal(state.membersOpen.value,false);
  }finally{cleanup.forEach(fn=>fn());scope.stop();}
});

test('shared history owns a thin internal message scroller with fixed mobile navigation',()=>{
  const source=readFileSync(componentPath('HistoryConversationLayout'),'utf8');
  assert.match(source,/class="history-message-scroll" data-history-scroll/);
  assert.match(source,/history-message-scroll\{[^}]*overflow-y:auto/);
  assert.match(source,/scrollbar-width:thin/);
  assert.match(source,/::-webkit-scrollbar\{width:6px/);
  assert.doesNotMatch(source,/history-detail\{[^}]*overflow-y:(?:auto|scroll)/);
});


test('both side panes preserve the reading column within their visible bounds',()=>{
  for(const available of [800,1000,1200,1600]) for(const left of [200,260,360,420,NaN]) for(const right of [180,222,320,420,NaN]) {
    const sizes=conversationPaneWidths(left,right,available,true);
    assert.ok(sizes.list>=200&&sizes.list<=420);
    assert.ok(sizes.info>=180&&sizes.info<=420);
    assert.ok(available-sizes.list-sizes.info-24>=312);
  }
  assert.equal(conversationPaneWidths(360,360,1200,false).info,0);
});

test('actual right pane drag reverses pointer direction, persists independently and survives a narrow viewport',()=>{
  const f=actualLayoutHandlers(),state=f.state;
  const capture=new Set<number>(),element={setPointerCapture:(id:number)=>capture.add(id),hasPointerCapture:(id:number)=>capture.has(id),releasePointerCapture:(id:number)=>capture.delete(id)};
  assert.equal(state.detailsWidth.value,222);
  state.details.start({button:0,pointerId:9,clientX:900,currentTarget:element,preventDefault(){}});
  state.details.move({pointerId:9,clientX:860});
  assert.equal(state.detailsWidth.value,262);
  assert.equal(state.width.value,360);
  assert.equal(f.storage.has(HISTORY_DETAILS_WIDTH_KEY),false,'a pointer move does not synchronously write browser storage');
  state.details.stop();
  assert.equal(capture.size,0);assert.equal(f.storage.get(HISTORY_DETAILS_WIDTH_KEY),'262');
  assert.equal(f.storage.get('rabiroute.history.conversation-list-width'),'360');
  f.resize(800);assert.equal(state.width.value,202);assert.equal(state.detailsWidth.value,262);
  state.details.key({key:'ArrowLeft',preventDefault(){}}); // Already at the visible maximum.
  f.resize(1200);assert.equal(state.width.value,360);assert.equal(state.detailsWidth.value,262);
  state.details.key({key:'ArrowRight',preventDefault(){}});assert.equal(state.detailsWidth.value,246);
  state.details.key({key:'Home',preventDefault(){}});assert.equal(state.detailsWidth.value,180);
  state.details.reset();assert.equal(state.detailsWidth.value,222);
  state.details.start({button:0,pointerId:10,clientX:900,currentTarget:element,preventDefault(){}});
  f.window.innerWidth=900;f.listeners.get('resize')!();
  assert.equal(capture.size,0);assert.equal(state.details.dragging.value,false);assert.equal(state.detailsWidth.value,0);
  const saved=f.storage.get(HISTORY_DETAILS_WIDTH_KEY);
  state.details.key({key:'End',preventDefault(){throw new Error('Hidden separator accepted a key');}});
  assert.equal(f.storage.get(HISTORY_DETAILS_WIDTH_KEY),saved);
  f.window.innerWidth=1440;f.listeners.get('resize')!();assert.equal(state.detailsWidth.value,222);
  state.details.start({button:0,pointerId:11,clientX:900,currentTarget:element,preventDefault(){}});
  state.start({button:0,pointerId:12,clientX:100,currentTarget:element,preventDefault(){}});
  assert.equal(capture.has(11),false,'starting another separator releases the previous pointer');
  f.deactivate();assert.equal(capture.size,0);f.unmount();
});

test('shared details separator uses keyboard and pointer handlers and disappears with the desktop details rail',()=>{
  const source=readFileSync(componentPath('HistoryConversationLayout'),'utf8');
  assert.match(source,/history-info-splitter[^>]*role="separator"/);
  assert.match(source,/@pointermove="details.move"/);assert.match(source,/@keydown="details.key"/);
  assert.match(source,/minmax\(0,1fr\) 12px var\(--history-details-width\)/);
  assert.match(source,/history-info,.history-info-splitter\{display:none;/);
});


test('Agent sessions and message previews share virtual and rendered heights without changing compact rows or pane widths',()=>{
  const detailsWidth=ref(222),scope=effectScope();
  const noop=()=>{};
  const props=reactive({selected:'',hasDetails:true,flatSessions:false,previewRows:false,compact:false});
  const state=scope.run(()=>sfcSetup('HistoryConversationLayout',{computed,ref,watch,defineProps:()=>props,defineEmits:()=>noop,
    useI18n:()=>({t:(text:string)=>text,locale:ref('en')}),qqConversationTime:()=>'', historyConversationRows:()=>[], historyDeviceRows:()=>[],
    useHistoryConversationLayout:()=>({width:ref(260),maximum:ref(420),detailsVisible:ref(true),detailsWidth,detailsMaximum:ref(420),dragging:ref(false),start:noop,move:noop,stop:noop,key:noop,reset:noop,
      details:{dragging:ref(false),start:noop,move:noop,stop:noop,key:noop,reset:noop}})},'style,rowHeight'))!;
  try {
    assert.equal(state.rowHeight.value,40);
    props.compact=true;
    assert.equal(state.rowHeight.value,30);
    props.compact=false;
    props.previewRows=true;
    assert.equal(state.rowHeight.value,72);
    assert.equal(state.style.value['--history-row-height'],'72px');
    props.previewRows=false;
    props.flatSessions=true;
    assert.equal(state.rowHeight.value,68);
    assert.equal(state.style.value['--history-row-height'],'68px');
    assert.equal(state.style.value['--history-details-width'],'222px');
    detailsWidth.value=342;
    assert.equal(state.style.value['--history-details-width'],'342px');
  }
  finally{scope.stop();}
});


test('details disappearing while captured stops the actual right resizer before SFC removal',async()=>{
  const hasDetails=ref(true),scope=effectScope();
  const f=scope.run(()=>actualLayoutHandlers(()=>hasDetails.value))!;
  const capture=new Set<number>(),released:number[]=[],element={setPointerCapture:(id:number)=>capture.add(id),hasPointerCapture:(id:number)=>capture.has(id),releasePointerCapture:(id:number)=>{capture.delete(id);released.push(id);}};
  try {
    f.state.details.start({button:0,pointerId:31,clientX:900,currentTarget:element,preventDefault(){}});
    f.state.details.move({pointerId:31,clientX:860});
    assert.equal(f.state.details.dragging.value,true);assert.equal(capture.has(31),true);assert.equal(f.state.detailsWidth.value,262);
    await nextTick();assert.equal(f.state.details.dragging.value,true,'an unchanged visible rail keeps the current drag');
    hasDetails.value=false;await nextTick();
    assert.equal(f.state.details.dragging.value,false);assert.equal(capture.size,0);assert.deepEqual(released,[31]);
    assert.equal(f.storage.get(HISTORY_DETAILS_WIDTH_KEY),'262');assert.equal(f.state.detailsWidth.value,0);
    hasDetails.value=true;await nextTick();assert.equal(f.state.detailsWidth.value,262);assert.equal(f.state.details.dragging.value,false);
    f.state.details.start({button:0,pointerId:32,clientX:900,currentTarget:element,preventDefault(){}});
    f.window.innerWidth=900;f.listeners.get('resize')!();assert.equal(capture.size,0);assert.equal(f.state.details.dragging.value,false);
    f.window.innerWidth=1440;f.listeners.get('resize')!();f.state.details.start({button:0,pointerId:33,clientX:900,currentTarget:element,preventDefault(){}});
    f.deactivate();assert.equal(capture.size,0);assert.equal(f.state.details.dragging.value,false);
  }finally{f.unmount();scope.stop();}
});


test('project rows retain first-seen project order, task identity and within-project recency across loaded pages', () => {
  const item = (key:string, project:string):HistoryConversationItem => ({key,title:key,preview:'',time:'',group:{key:project,title:project,path:'/projects/'+project}});
  const items = [item('latest-a','a'),item('latest-b','b'),item('older-a','a'),item('older-b','b')];
  const grouped = historyConversationRows(items,true);
  assert.deepEqual(grouped.map(row => row.key), ['project:a','latest-a','older-a','project:b','latest-b','older-b']);
  assert.deepEqual(historyConversationRows(items,false).map(row => row.key), items.map(item => item.key));
  assert.deepEqual(historyConversationRows(items,true,new Set(['project:a'])).map(row=>row.key), ['project:a','project:b','latest-b','older-b']);
  assert.deepEqual(historyConversationRows(items,false,new Set(['project:a'])).map(row=>row.key), items.map(item=>item.key));
  assert.equal(grouped[1].kind === 'conversation' && grouped[1].conversation, items[0]);
  assert.deepEqual(historyConversationRows([],true), []);
  const ungrouped = {key:'no-project',title:'Untitled',preview:'',time:''};
  assert.deepEqual(historyConversationRows([ungrouped],true),[{kind:'conversation',key:'no-project',conversation:ungrouped}]);
});


test('project folder view previews five sessions and expands only the requested folder',()=>{
  const items=Array.from({length:8},(_,index)=>({key:'task-'+index,title:'Task',preview:'Last reply',time:'',group:{key:'project',title:'Project',path:'/project'}}));
  const options={limit:5,expanded:new Set<string>()};
  const rows=historyConversationRows(items,true,new Set(),options);
  assert.equal(rows.filter(row=>row.kind==='conversation').length,5);assert.equal(rows.at(-1)?.kind,'more');
  options.expanded.add('project:project');
  assert.equal(historyConversationRows(items,true,new Set(),options).filter(row=>row.kind==='conversation').length,8);
  assert.equal(historyConversationRows(items,false,new Set(),options).length,8);
});

test('a device without defaultOpen starts folded so one PC never buries the rest',async()=>{
  const module=await import('../src/historyConversationPresentation');
  const devices=[{key:'local',title:'本机',online:true,defaultOpen:true},{key:'peer:b',title:'远端',online:true}];
  const items=Array.from({length:40},(_,index)=>({key:'t'+index,title:'Task '+index,preview:'',time:'2026-11-27T0'+(index%9)+':00:00Z',
    device:devices[0],group:{key:'p',title:'P',path:'C:/p'}}));
  // Devices with no loaded rows still render their own header row.
  const rows=module.historyDeviceRows(items,devices,new Set(['device:peer:b']),{limit:5,expanded:new Set()});
  assert.deepEqual(rows.filter(row=>row.kind==='device').map(row=>row.key),['device:local','device:peer:b']);
  assert.equal(rows.find(row=>row.key==='device:peer:b')!.loaded,false);
  const layout=readFileSync(componentPath('HistoryConversationLayout'),'utf8');
  assert.match(layout,/defaultOpen !== true/);
  assert.match(layout,/OPEN_PROJECTS_PER_DEVICE = 0/);
  // Both collapse levels must reach the tree builder, not just the chevron state.
  assert.match(layout,/collapsedKeys\.value/);
});

test('Agent sessions have flat status rows while other histories may still group by project',()=>{
  const sessions=readFileSync(componentPath('AgentSessions'),'utf8');
  assert.doesNotMatch(sessions,/<v-menu\b/);
  assert.doesNotMatch(sessions,/<v-tabs\b/);
  assert.match(sessions,/flat-sessions/);
  assert.doesNotMatch(sessions,/:devices="devices"/);
  const layout=readFileSync(componentPath('HistoryConversationLayout'),'utf8');
  assert.match(layout,/row\.kind==='device'/);
  assert.match(layout,/row\.kind==='group'/);
  assert.match(layout,/flat-session-context/);
  assert.match(layout,/flat-session-status/);
  assert.doesNotMatch(layout,/<v-list-item-subtitle/);
  assert.match(layout,/toggleDevice\(row\)/);
});

test('device notices appear only beneath expanded nodes without visible sessions', async () => {
  const { historyDeviceRows } = await import('../src/historyConversationPresentation');
  const devices = ['empty', 'unavailable', 'collapsed', 'loaded'].map(key => ({key, title:key, online:true}));
  const items = [{key:'session',title:'Match',preview:'',time:'',device:devices[3]}];
  const status = new Map([['empty','暂无会话。'],['unavailable','暂无可读取的 Agent'],['collapsed','会话读取未完成'],['loaded','没有匹配的会话。']]);
  const rows = historyDeviceRows(items, devices, new Set(['device:collapsed']), {limit:5, expanded:new Set(), status});
  assert.deepEqual(rows.filter(row=>row.kind==='status').map(row=>row.label), ['暂无会话。','暂无可读取的 Agent']);
});
