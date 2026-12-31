import { readFileSync } from 'node:fs';
import { computed, effectScope, nextTick, reactive, ref, watch, type Ref, type ComputedRef } from 'vue';
import { parse } from '@vue/compiler-sfc';
import ts from 'typescript';
import { historyPageForDisplay,mergeSavedHistoryWindow } from '../src/historyConversationPresentation';
import assert from 'node:assert/strict';
import test from 'node:test';
import {qqDisplayParts,qqHistoryRecord,mergeQqHistoryWindow,mergeQqConversations,qqConversationIdentity,qqConfiguredRoute,qqMessagePreview} from '../src/qqMessagePresentation';
import type { QqConversation, QqGroupMember } from '../../src/shared/qqConversationHistory';
import { messageServiceHistoryUrl } from '../src/messageServices/model/messageServiceHistoryClient';
import {qqPreviewRead,qqNavigationRead} from '../src/qqPreviewQueue';
const selection={routeId:'test',kind:'group' as const,target:'10001'};
const row=(id:number)=>qqHistoryRecord({messageId:String(id),time:id,sender:'20002',text:`message ${id}`},selection);

test('legacy text/@/reply are not files; unnamed real media and old files remain readable',()=>{
  const parts=qqDisplayParts('晚一点',undefined,[{kind:'text'},{kind:'at'},{kind:'reply'},{name:'old.pdf'},{kind:'image'},{kind:'audio'}]);
  assert.deepEqual(parts.map(p=>p.kind),['text','media','media','media']);
  assert.deepEqual(parts.filter(p=>p.kind==='media').map(p=>[p.index,p.mediaKind]),[[0,'file'],[1,'image'],[2,'record']]);
  assert.deepEqual(qqDisplayParts('[CQ:image,file=literal]',[{kind:'text',text:'[CQ:image,file=literal]'}],[{kind:'file',name:'not-an-extra-file'}]),[{kind:'text',text:'[CQ:image,file=literal]'}]);
});
test('new messages merge without dropping a loaded older page or inventing a bridge across a gap',()=>{
  const current=Array.from({length:60},(_,i)=>row(i+1));
  const merged=mergeQqHistoryWindow(current,Array.from({length:50},(_,i)=>row(i+12)),true);
  assert.equal(merged.entries.length,61);assert.equal(merged.entries[0]?.messageId,'1');assert.equal(merged.entries.at(-1)?.messageId,'61');
  const gap=mergeQqHistoryWindow(current,[row(90),row(91)],false);
  assert.equal(gap.entries,current);assert.equal(gap.newerAvailable,true);
  const sameSecond=mergeQqHistoryWindow([row(1),row(2)].map(r=>({...r,time:100})),[row(3),row(4)].map(r=>({...r,time:100})),false);
  assert.equal(sameSecond.newerAvailable,true);
  const bounded=mergeQqHistoryWindow(Array.from({length:200},(_,i)=>row(i+1)),[row(200),row(201)],false);
  assert.equal(bounded.entries[0]?.messageId,'1');assert.equal(bounded.entries.at(-1)?.messageId,'200');assert.equal(bounded.newerAvailable,true);
});
test('preview lane releases rejected work and skips cancelled queued requests',async()=>{
  let release!:()=>void,started=false,third=false;
  const first=qqPreviewRead(new AbortController().signal,()=>new Promise<void>(resolve=>{release=resolve;}));
  await Promise.resolve();
  const aborted=new AbortController();
  const second=qqPreviewRead(aborted.signal,async()=>{started=true;});
  const rejection=assert.rejects(second);aborted.abort();
  const last=qqPreviewRead(new AbortController().signal,async()=>{third=true;});
  release();await first;await rejection;await last;assert.equal(started,false);assert.equal(third,true);
});

test('navigation uses its own single lane and remains available during a slow preview',async()=>{
  const signal=new AbortController().signal;
  let releasePreview!:()=>void,releaseNavigation!:()=>void,active=0,maximum=0,secondStarted=false;
  const enter=()=>{active++;maximum=Math.max(maximum,active);};
  const preview=qqPreviewRead(signal,async()=>{enter();await new Promise<void>(resolve=>releasePreview=resolve);active--;});
  const first=qqNavigationRead(signal,async()=>{enter();await new Promise<void>(resolve=>releaseNavigation=resolve);active--;});
  const second=qqNavigationRead(signal,async()=>{enter();secondStarted=true;active--;});
  await Promise.resolve();assert.equal(active,2);assert.equal(secondStarted,false);
  releaseNavigation();await first;await second;
  assert.equal(secondStarted,true);assert.equal(active,1);assert.equal(maximum,2);
  releasePreview();await preview;assert.equal(active,0);
});

test('configured QQ sources remain exact; missing route and old instance do not impersonate current chats',async()=>{
  const routes=[{routeId:'route',name:'Current QQ',instanceId:'napcat-1'},{routeId:'other',name:'Other QQ',instanceId:'napcat-1'}];
  const current={conversationKey:'current',gatewayId:'route',instanceId:'napcat-1',kind:'group' as const,target:'10001',time:200,preview:'current'};
  const legacy=[{...current,conversationKey:'default',instanceId:'default'},{...current,conversationKey:'missing-route',gatewayId:undefined},{...current,conversationKey:'missing-instance',instanceId:undefined}];
  assert.equal(qqConfiguredRoute(current,routes),routes[0]);
  assert.equal(qqConfiguredRoute({...current,gatewayId:'other'},routes),routes[1]);
  for(const row of legacy)assert.equal(qqConfiguredRoute(row,routes),undefined);
  const merged=mergeQqConversations([current],legacy);assert.equal(merged.length,4);assert.deepEqual(merged.map(row=>row.conversationKey),['current','default','missing-route','missing-instance']);
  assert.equal(qqConfiguredRoute({...current,instanceId:undefined},[{routeId:'route',name:'Legacy configured'}])?.name,'Legacy configured');
});

/** Only this fixed repository SFC is evaluated; API/message values remain private data. */
function historyComponent(name: 'MessageEndpointHistory' | 'NapcatConversationHistory' | 'EndpointConversationHistory') {
  const file=new URL('../src/messageServices/components/'+name+'.vue',import.meta.url);
  const {descriptor,errors}=parse(readFileSync(file,'utf8'));
  assert.deepEqual(errors,[]);assert.ok(descriptor.scriptSetup);
  const source=ts.createSourceFile('endpoint.ts',descriptor.scriptSetup.content,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
  const body=source.statements.filter(node=>!ts.isImportDeclaration(node)).map(node=>node.getFullText(source)).join('\n');
  return ts.transpileModule(body,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
}

test('endpoint hints keep the current read alive, coalesce and yield to paging; denial and hide drop the queue', async t => {
  const props = reactive({roleId:'fixture', adapter:'system', version:1, messageVersion:0, active:true});
  const reads: Array<{cursor:string|null; signal:AbortSignal; finish:(value:Response)=>void}> = [];
  const api = (url:string, {signal}:{signal:AbortSignal}) => new Promise<Response>(finish => {
    reads.push({cursor:new URL(url,'http://fixture').searchParams.get('cursor'), signal, finish});
  });
  let unmount!: () => void;
  const scope = effectScope();
  const writes: unknown[] = [];
  const bindings = {
    computed, ref, watch, defineProps:()=>props, onBeforeUnmount:(fn:()=>void)=>{unmount=fn;},
    useMessageReadSource:()=>({deviceId:'local',fetch:api}), useI18n:()=>({t:String}),
    readPreview:()=>undefined, writePreview:(_:unknown,value:unknown)=>writes.push(value),
    previewAccessDenied:(status:number)=>status===403, userFacingError:String
  };
  const script = historyComponent('EndpointConversationHistory');
  const state = scope.run(()=>new Function(...Object.keys(bindings),script+
    ';return {load,conversations,selectedKey,cursor,loading};')(...Object.values(bindings))) as {
    load:(more?:boolean)=>Promise<void>; conversations:Ref<{conversationKey:string}[]>; selectedKey:Ref<string>;
    cursor:Ref<string|null>; loading:Ref<boolean>
  };
  t.after(()=>{unmount();scope.stop();});
  const hint = async()=>{props.messageVersion++;await nextTick();};
  const flush = async()=>{await new Promise<void>(resolve=>setImmediate(resolve));await nextTick();};
  const finish = async(index:number, key:string, next:string|null)=>{
    reads[index]!.finish(Response.json({code:0,data:{conversations:[{conversationKey:key,time:1}],nextConversationCursor:next}}));
    await flush();
  };
  await hint();await hint();await hint();
  assert.equal(reads.length,1);
  assert.equal(reads[0]!.signal.aborted,false);
  await finish(0,'first','a');
  assert.equal(state.selectedKey.value,'first');
  assert.equal(reads.length,2);
  assert.equal(state.loading.value,false);
  await state.load(true);
  await hint();
  await finish(1,'first','a');
  assert.equal(reads[2]!.cursor,'a');
  await hint();
  assert.equal(reads[2]!.signal.aborted,false);
  await finish(2,'older','b');
  assert.equal(reads.length,4);
  assert.equal(reads[3]!.cursor,null);
  await finish(3,'first','a');
  assert.equal(state.cursor.value,'b');
  assert.equal(state.selectedKey.value,'first');
  assert.deepEqual(state.conversations.value.map(item=>item.conversationKey),['first','older']);
  await hint();
  await finish(4,'new','new-boundary');
  assert.equal(state.cursor.value,'new-boundary');
  await hint();await hint();
  reads[5]!.finish(new Response('',{status:403}));await flush();
  assert.equal(reads.length,6);
  assert.equal(state.conversations.value.length,0);
  assert.equal(state.selectedKey.value,'');
  assert.equal(writes.at(-1),undefined);
  await hint();await hint();
  props.active=false;await nextTick();
  assert.equal(reads[6]!.signal.aborted,true);
  props.active=true;await nextTick();
  await finish(6,'stale',null);
  assert.equal(reads.length,8);
  assert.equal(state.conversations.value.length,0);
  assert.equal(state.loading.value,true);
  await hint();unmount();
  assert.equal(reads[7]!.signal.aborted,true);
  await finish(7,'late',null);
  assert.equal(reads.length,8);
  assert.equal(state.conversations.value.length,0);
});

function actualEndpointHistory(pages:unknown[]) {
  const emitted=historyComponent('MessageEndpointHistory');
  let activate!: () => void, deactivate!: () => void, unmount!: () => void;
  const props={roleId:'fixture',adapter:'napcat',title:'Fixture',version:1,active:true,bubble:true,qqLive:true,qqSelection:selection,ownQqId:'20002',conversationKey:'original-conversation'};
  const watches:{source:()=>unknown;callback:(value:unknown)=>void}[]=[];
  const calls:string[]=[];let started!:()=>void;const firstRead=new Promise<void>(resolve=>{started=resolve;});
  const pane={scrollTop:0,scrollHeight:800,clientHeight:800,addEventListener(){},removeEventListener(){}};
  const bindings={chatHistoryScroller:()=>pane,chatHistoryViewport:()=>({top:0,bottom:800}),computed,ref,defineProps:()=>props,defineEmits:()=>()=>{},useI18n:()=>({t:(text:string)=>text,locale:ref('en')}),
    useMessageReadSource:()=>({fetch:async(url:string)=>{calls.push(url);started();assert.ok(pages.length,'Every read must consume an explicit private page');const data=await pages.shift();if(data instanceof Error)throw data;return {ok:true,json:async()=>({code:0,data})};}}),
    watch:(source:()=>unknown,callback:(value:unknown)=>void)=>{watches.push({source,callback});},onBeforeUnmount:(fn:()=>void)=>{unmount=fn;},onDeactivated:(fn:()=>void)=>{deactivate=fn;},onActivated:(fn:()=>void)=>{activate=fn;},nextTick:async()=>{},
    qqNavigationRead,qqHistoryRecord,mergeQqHistoryWindow,historyPageForDisplay,mergeSavedHistoryWindow,userFacingError:String,waitForChatHistoryFrame:async()=>false,
    window:{innerHeight:800,addEventListener:()=>{},removeEventListener:()=>{}}};
  const state=new Function(...Object.keys(bindings),emitted+';return {load,entries,cursor,skippedCount,unreadablePage,showEmptyHistory,error,loading};')(...Object.values(bindings)) as {
    load(older?:boolean,update?:boolean):Promise<void>;loading:Ref<boolean>;entries:Ref<ReturnType<typeof row>[]>;cursor:Ref<string|null>;skippedCount:Ref<number>;unreadablePage:Ref<boolean>;showEmptyHistory:ComputedRef<boolean>;error:Ref<string>};
  return {...state,calls,props,firstRead,activate,deactivate,unmount,accountChanged:(id:string)=>{const account=watches.find(watch=>watch.source()===props.ownQqId);assert.ok(account);props.ownQqId=id;account.callback(id);}};
}
const livePage=(entries:unknown[],skippedCount?:number)=>({routeId:selection.routeId,instanceId:'fixture-instance',entries,nextCursor:entries.length?'100':null,cursorStalled:!entries.length&&Boolean(skippedCount),completenessUnknown:true,...(skippedCount?{skippedCount}:{})});
const nativeRow=(id:number)=>({messageId:String(id),time:id,sender:'20002',text:'readable '+id,kind:selection.kind,target:selection.target,attachments:[]});

test('actual live history keeps healthy rows and original selection while reporting skipped rows locally',async()=>{
  const state=actualEndpointHistory([livePage([nativeRow(101),nativeRow(100)],1),livePage([nativeRow(99)])]);
  await state.load();
  assert.equal(state.error.value,'');assert.equal(state.skippedCount.value,1);assert.equal(state.unreadablePage.value,false);assert.equal(state.showEmptyHistory.value,false);
  assert.deepEqual(state.entries.value.map(row=>row.messageId),['100','101']);assert.equal(state.cursor.value,'100');
  assert(state.entries.value.every(row=>row.gatewayId===selection.routeId&&row.target===selection.target));
  await state.load(true);
  assert.equal(new URL(state.calls[1]!,'http://fixture').searchParams.get('cursor'),'100');
  assert.deepEqual(state.entries.value.map(row=>row.messageId),['99','100','101']);assert.equal(state.skippedCount.value,0);assert.equal(state.unreadablePage.value,false);
  assert.equal(state.props.conversationKey,'original-conversation');assert.deepEqual(state.props.qqSelection,selection);
});

test('an all-skipped live page is incomplete rather than empty and never erases healthy cached messages',async()=>{
  const state=actualEndpointHistory([livePage([],2),livePage([nativeRow(100)]),livePage([],3)]);
  await state.load();assert.deepEqual([...state.entries.value],[]);assert.equal(state.cursor.value,null);
  assert.equal(state.skippedCount.value,2);assert.equal(state.unreadablePage.value,true);assert.equal(state.showEmptyHistory.value,false);assert.equal(state.error.value,'');
  assert.equal(state.calls.length,1,'a skipped page does not schedule another upstream read');
  await state.load();assert.equal(state.skippedCount.value,0);assert.equal(state.unreadablePage.value,false);assert.equal(state.entries.value[0]?.messageId,'100');
  await state.load();assert.equal(state.entries.value[0]?.messageId,'100');assert.equal(state.cursor.value,null);assert.equal(state.skippedCount.value,3);assert.equal(state.unreadablePage.value,true);assert.equal(state.showEmptyHistory.value,false);
  assert.equal(state.calls.length,3,'no retry is invented for a stalled all-skipped page');
});

test('skipped-page notice follows the cached account and a failed refresh retains readable data',async()=>{
  const state=actualEndpointHistory([livePage([nativeRow(100)],1),new Error('fixture unavailable')]);
  await state.load();await state.load(false,true);
  assert.match(state.error.value,/fixture unavailable/);assert.equal(state.entries.value[0]?.messageId,'100');assert.equal(state.skippedCount.value,1);
  state.props.active=false;state.accountChanged('30003');
  assert.deepEqual(state.entries.value,[]);assert.equal(state.cursor.value,null);assert.equal(state.skippedCount.value,0);assert.equal(state.unreadablePage.value,false);
  assert.equal(state.calls.length,2,'an inactive account switch does not query another account');
});

test('a late skipped-page result from the previous account cannot restore its notice or messages',async()=>{
  let release!:(page:unknown)=>void;const page=new Promise(resolve=>{release=resolve;});
  const state=actualEndpointHistory([page]);const loading=state.load();await state.firstRead;
  state.props.active=false;state.accountChanged('30003');
  release(livePage([nativeRow(100)],1));await loading;
  assert.deepEqual(state.entries.value,[]);assert.equal(state.skippedCount.value,0);assert.equal(state.unreadablePage.value,false);assert.equal(state.cursor.value,null);assert.equal(state.error.value,'');assert.equal(state.calls.length,1);
});

test('returning to a conversation replaces the interrupted initial read exactly once', async () => {
  for (const late of ['ok', 'error']) {
    let release!: (page: unknown) => void;
    const first = new Promise(resolve => { release = resolve; });
    const saved = (id: string) => ({ entries: [{ id, adapter: 'napcat', conversationKey: 'original-conversation',
      messageId: id, text: id, time: 1700000000, direction: 'inbound' }], nextCursor: null, coverage: {} });
    const state = actualEndpointHistory([first, saved('current')]);
    state.props.qqLive = false;
    const previous = state.load();
    await state.firstRead;
    state.activate();
    assert.equal(state.calls.length, 1);
    state.deactivate();
    await state.load(false, true);
    assert.equal(state.calls.length, 1, 'a hidden conversation never drains a pending update');
    state.activate();
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(state.calls.length, 2);
    assert.equal(state.loading.value, false);
    assert.deepEqual(state.entries.value.map(row => row.messageId), ['current']);
    release(late === 'ok' ? saved('old') : new Error('old access denied'));
    await previous;
    state.unmount();
    assert.deepEqual(state.entries.value.map(row => row.messageId), ['current']);
    assert.equal(state.error.value, '');
    assert.equal(state.calls.length, 2);
  }
});

const localRoute = { routeId: 'route', name: 'Local', instanceId: 'slot' };
const group = { kind: 'group', target: '10001', name: 'Group', time: 20, preview: 'live group' };
const friend = { kind: 'private', target: '10002', name: 'Friend', time: 12, preview: 'live chat' };
const member = { id: '20001', name: 'Member', role: 'member' };
function reply(data: unknown, status = 200) {
  return { ok: status === 200, status, json: async () => {
    if (status === 401 || status === 403) throw new SyntaxError('no JSON response on denial');
    return { code: status === 200 ? 0 : 1, data };
  } };
}
function actualNapcatHistory(read: (url: URL, signal: AbortSignal) => ReturnType<typeof reply> | Promise<ReturnType<typeof reply>>,
  routes = [localRoute]) {
  let unmount!: () => void;
  const historyScope = routes.length === 1 ? { directory: 'message-accounts', adapter: 'napcat',
    gatewayId: routes[0]!.routeId, instanceId: routes[0]!.instanceId } : undefined;
  const bindings = {
    computed, ref, watch() {}, useDisplay: () => ({ width: ref(800) }), onBeforeUnmount: (fn: () => void) => { unmount = fn; },
    defineProps: () => ({ roleId: historyScope ? '' : 'local', active: true, historyScope, routes }),
    useI18n: () => ({ t: String, locale: ref('en') }), userFacingError: String,
    qqNavigationRead, qqConfiguredRoute, qqConversationIdentity, mergeQqConversations, qqMessagePreview, messageServiceHistoryUrl,
    useMessageReadSource: () => ({ deviceId: '', fetch: (url: string, init: { signal: AbortSignal }) =>
      read(new URL(url, 'http://fixture'), init.signal) })
  };
  const body = historyComponent('NapcatConversationHistory') +
    ';return {load,loadContacts,loadMembers,choose,selected,conversations,members,memberError,directoryWarning,error};';
  const state = new Function(...Object.keys(bindings), body)(...Object.values(bindings)) as {
    load(): Promise<void>; loadContacts(): Promise<void>; loadMembers(): Promise<void>; choose(item: QqConversation): Promise<void>;
    selected: ComputedRef<QqConversation | undefined>; conversations: Ref<QqConversation[]>; members: Ref<QqGroupMember[]>;
    memberError: Ref<string>; directoryWarning: Ref<string>; error: Ref<string>;
  };
  return { ...state, unmount };
}

test('unmounting an account cancels both its QQ request and its queued refresh', async () => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const signals: AbortSignal[] = [];
  const state = actualNapcatHistory(async (_url, signal) => {
    signals.push(signal);
    await held;
    return reply({ conversations: [] });
  });
  const initial = state.load();
  await state.load();
  assert.equal(signals.length, 1);
  state.unmount();
  assert.equal(signals[0]?.aborted, true);
  release();
  await initial;
  assert.equal(signals.length, 1);
});

test('replacing a QQ login drops its live rows and selection, preserving only authorized archive previews', async () => {
  const stored = { gatewayId: localRoute.routeId, instanceId: localRoute.instanceId,
    ...group, conversationKey: 'archive', time: 1, preview: 'saved', previewFormat: 'plain' };
  let owner = '20001', started!: () => void, release!: () => void, pending!: AbortSignal;
  const reading = new Promise<void>(resolve => { started = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  const state = actualNapcatHistory((url, signal) => {
    if (url.pathname === '/api/message-accounts/conversations') return reply({ conversations: [stored] });
    if (url.pathname === '/api/agent/qq/group-members') {
      const response = reply({ ...localRoute, target: group.target, entries: [member] });
      return { ...response, json: async () => { pending = signal; started(); await held; return response.json(); } };
    }
    return reply({ ...localRoute, account: { userId: owner }, entries: owner === '20001' ? [group, friend] : [] });
  });
  await state.loadContacts();
  await state.load();
  assert.equal(state.error.value, '');
  assert.equal(state.selected.value?.preview, group.preview);
  assert.equal(state.conversations.value.length, 2);
  const late = state.loadMembers();
  await reading;
  owner = '20002';
  await state.loadContacts();
  release();
  await late;
  assert.equal(pending.aborted, true);
  assert.equal(state.members.value.length, 0);
  assert.equal(state.selected.value, undefined);
  assert.deepEqual(state.conversations.value.map(row => [row.conversationKey, row.preview]), [['archive', 'saved']]);
  await state.load();
  assert.equal(state.selected.value, undefined, 'a saved page must not automatically open the old target under the new login');
  state.unmount();
});

test('QQ permission loss clears only the denied data while temporary failures retain same-account details', async () => {
  const other = { ...localRoute, routeId: 'other' };
  let contacts = 200, members = 200, healthCalls = 0;
  const state = actualNapcatHistory(url => {
    if (url.pathname === '/api/message/napcat-health') { healthCalls++; return reply(null, 503); }
    if (url.pathname === '/api/agent/qq/group-members')
      return reply({ ...localRoute, target: group.target, entries: [member] }, members);
    if (url.searchParams.get('routeId') === other.routeId)
      return reply({ ...other, account: { userId: '30001' }, entries: [friend] });
    return reply({ ...localRoute, account: { userId: '20001' }, entries: [group] }, contacts);
  }, [localRoute, other]);
  await state.loadContacts();
  await state.loadMembers();
  contacts = members = 503;
  await state.loadContacts();
  await state.loadMembers();
  assert.equal(state.selected.value?.preview, group.preview);
  assert.equal(state.members.value[0]?.name, member.name);
  assert.equal(healthCalls, 1);
  members = 403;
  await state.loadMembers();
  assert.equal(state.members.value.length, 0);
  assert.match(state.memberError.value, /权限/);
  members = 503;
  await state.loadMembers();
  assert.equal(state.members.value.length, 0, 'a retry must not resurrect the denied snapshot');
  assert.equal(state.conversations.value.length, 2);
  contacts = 401;
  await state.loadContacts();
  assert.equal(healthCalls, 1, 'a denial is not an offline probe');
  const selected = () => state.selected.value;
  assert.equal(selected(), undefined);
  assert.deepEqual(state.conversations.value.map(row => row.gatewayId), [other.routeId]);
  await state.choose(state.conversations.value[0]!);
  assert.equal(selected()?.gatewayId, other.routeId);
  state.unmount();
});

test('malformed QQ lists never poison the previous snapshot, and a confirmed new owner still retires it', async () => {
  let owner = '20001', contacts: unknown = [group, null, friend], members: unknown = [member];
  const state = actualNapcatHistory(url => url.pathname === '/api/agent/qq/group-members'
    ? reply({ ...localRoute, target: group.target, entries: members })
    : reply({ ...localRoute, account: { userId: owner }, entries: contacts }));
  await state.loadContacts();
  assert.equal(state.conversations.value.length, 2);
  assert.ok(state.directoryWarning.value);
  await state.loadMembers();
  members = { invalid: true };
  await state.loadMembers();
  assert.ok(state.memberError.value);
  await state.loadMembers();
  assert.deepEqual(state.members.value.map(item => item.id), [member.id]);
  contacts = 'invalid';
  await state.loadContacts();
  assert.equal(state.conversations.value.length, 2);
  owner = '20002';
  await state.loadContacts();
  assert.equal(state.conversations.value.length, 0);
  assert.equal(state.members.value.length, 0);
  assert.equal(state.selected.value, undefined);
  state.unmount();
});
