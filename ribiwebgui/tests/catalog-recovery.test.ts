import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { parse, compileScript } from '@vue/compiler-sfc';
import { transformSync } from 'esbuild';
import * as vue from 'vue';
import * as presentation from '../src/qqMessagePresentation';
import { createPinia, disposePinia, setActivePinia } from 'pinia';

function fixture(t:test.TestContext,name:'NapcatConversationHistory'|'RoleSourcePicker',fetch:(url:string,init?:any)=>any,store:any={}) {
 const file=new URL(name==='RoleSourcePicker'?'../src/components/RoleSourcePicker.vue':'../src/messageServices/components/NapcatConversationHistory.vue',import.meta.url);
 const descriptor=parse(fs.readFileSync(file,'utf8')).descriptor,script=compileScript(descriptor,{id:'catalog-recovery'}),require=createRequire(file),module={exports:{} as any},unmount:Array<()=>void>=[];
 class RemoteBrowser {devices=[];devicesLoading=false;devicesError='';async refreshDevices(){} invalidate(){}}
 const readMessages = (url: string, init: RequestInit) => url.includes('/message-history-conversations?')
   ? Response.json({ code: 0, data: { conversations: [] } })
   : url.startsWith('/api/agent/qq/group-members?')
     ? Response.json({ code: 0, data: { entries: [] } })
     : fetch(url, init);
 const runtimeVue={...vue,onMounted:()=>{},onBeforeUnmount:(fn:()=>void)=>unmount.push(fn)};
 const customRequire=(name:string):any=>name==='vue'?runtimeVue:name==='vuetify'?{useDisplay:()=>({width:vue.ref(1200)})}:name.endsWith('../source')?{useMessageReadSource:()=>({fetch: readMessages})}:name.endsWith('roleStore')?{useRoleStore:()=>store}:name.endsWith('remotePersonaReference')?{RemotePersonaReferenceBrowser:RemoteBrowser,bootstrapRemotePersonaService:async()=>{},remotePersonaServicePath:(source:string,url:string)=>`/peer/${source}${url}`}:name.endsWith('personaSourcePresentation')?{personaSourceKey:(_meta:any,id:string)=>id,personaSourceOptions:()=>[]}:name.endsWith('i18n/index')?{useI18n:()=>({t:(s:string)=>s,locale:vue.ref('en')})}:name.endsWith('userFacingError')?{userFacingError:(e:any)=>e.message??String(e)}:name.endsWith('qqMessagePresentation')?presentation:name.endsWith('qqPreviewQueue')?{qqNavigationRead:(signal:AbortSignal,run:()=>any)=>{signal.throwIfAborted();return run();}}:name.endsWith('.vue')?{}:require(name);
 vm.runInNewContext(transformSync(script.content,{loader:'ts',format:'cjs',target:'es2022'}).code,{module,exports:module.exports,require:customRequire,AbortController,URLSearchParams,console,window:{scrollY:0}});
 const props=vue.reactive({roleId:'fixture',version:0,active:false,routes:[{routeId:'one',name:'one'}]}),scope=vue.effectScope();
 const model=scope.run(()=>module.exports.default.setup(props,{expose:()=>{},emit:()=>{}}));
 t.after(()=>{for(const fn of unmount)fn();scope.stop();});
 return {model,props,flush:async()=>{await new Promise(resolve=>setImmediate(resolve));await vue.nextTick();}};
}
const response=(route:string,name=route)=>({ok:true,json:async()=>({code:0,data:{instanceId:'napcat',account:{userId:'account-'+route},warnings:[],entries:[{kind:'group',target:route,name}]}})});

test('actual QQ directory releases its request after a route aggregation failure and retains normal/previous routes',async t=>{
 let malformed=false,calls=0;
 const f=fixture(t,'NapcatConversationHistory',async(url)=>{calls++;const route=new URL(url,'http://fixture').searchParams.get('routeId')!;if(malformed&&route==='two')return {ok:true,json:async()=>({code:0,data:{instanceId:'napcat',account:{userId:'account-two'},entries:[null]}})};return response(route,malformed?'updated':'initial');});
 f.props.routes=[{routeId:'one',name:'one'},{routeId:'two',name:'two'}];
 await f.flush();await f.model.loadContacts();assert.equal(calls,0,'inactive pages must not read contacts');
 f.props.active=true;await f.flush();assert.equal(calls,2);assert.equal(f.model.contacts.value.size,2);
 malformed=true;await f.model.loadContacts();assert.equal(calls,4);assert.equal(f.model.contacts.value.size,2);assert.match(f.model.directoryWarning.value,/部分/);
 assert.equal([...f.model.contacts.value.values()].find((x:any)=>x.target==='two').name,'initial');assert.equal([...f.model.contacts.value.values()].find((x:any)=>x.target==='one').name,'updated');
 await f.model.loadContacts();assert.equal(calls,6,'the failed aggregation must release its own pending token');
});

test('an old QQ directory finally cannot release or overwrite a newer source request',async t=>{
 const calls:Array<{url:string,signal:AbortSignal,resolve:(v:any)=>void}>=[];
 const f=fixture(t,'NapcatConversationHistory',(url,init)=>new Promise(resolve=>calls.push({url,signal:init.signal,resolve})));
 f.props.active=true;await f.flush();assert.equal(calls.length,1);
 f.props.routes=[{routeId:'two',name:'two'}];await f.flush();
 assert.equal(calls[0].signal.aborted,true);assert.equal(calls.length,2);
 calls[0].resolve(response('one'));await f.flush();assert.equal(f.model.contacts.value.size,0);
 await f.model.loadContacts();assert.equal(calls.length,2,'old finally must not release the newer pending request');
 calls[1].resolve(response('two'));await f.flush();
 assert.equal(f.model.contacts.value.size,1);assert.equal([...f.model.contacts.value.values()][0].target,'two');
 assert.equal(calls.length,3,'only one queued refresh starts after the current read');
 f.props.active=false;await f.flush();assert.equal(calls[2].signal.aborted,true);
 calls[2].resolve(response('two','stale'));await f.flush();
 assert.notEqual([...f.model.contacts.value.values()][0]?.name,'stale');
});

// Mount the picker against the same catalog owner that supplies the role page.
async function picker(t: test.TestContext, respond: (url: URL) => Response) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const original = globalThis.fetch;
  const pinia = createPinia();
  setActivePinia(pinia);
  Object.defineProperty(globalThis, 'window', {
    value: Object.assign(new EventTarget(), { location: { pathname: '/', hash: '' }, navigator: { language: 'zh-CN' } }),
    configurable: true
  });
  t.after(() => {
    disposePinia(pinia);
    globalThis.fetch = original;
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  globalThis.fetch = async (input, init) => {
    assert.equal(init?.method ?? 'GET', 'GET');
    return respond(new URL(String(input), 'http://fixture'));
  };
  const { useRoleStore } = await import('../src/stores/roleStore');
  const store = useRoleStore();
  const view = fixture(t, 'RoleSourcePicker', () => assert.fail('only the store reads the role catalog'), store);
  return { ...view, store, ids: () => Array.from(view.model.items.value, (v: { roleId: string }) => v.roleId) };
}

test('the real picker reuses its role page, keeps a partial tail and drops it on revocation', async t => {
  const row = (roleId: string) => ({ roleId, title: roleId, archivedAt: null });
  let mode = 'initial', calls = 0;
  const { model, store, ids } = await picker(t, url => {
    calls++;
    assert.equal(url.pathname, '/api/roles');
    if (mode === 'forbidden') return Response.json({ code: -1, message: 'forbidden' }, { status: 403 });
    if (mode === 'partial' && url.searchParams.has('cursor')) return Response.json({ code: -1, message: 'unavailable' }, { status: 503 });
    return Response.json({ code: 0, data: { roles: (mode === 'initial' ? ['a', 'b', 'c'] : ['a']).map(row),
      nextCursor: mode === 'partial' ? 'next' : null } });
  });
  store.selectedRoleId = 'b';
  await store.loadCatalog();
  model.toggle(true);
  await store.ensureCatalog();
  assert.equal(calls, 1, 'opening a loaded picker uses the current catalog');
  mode = 'partial';
  model.browse('', true);
  await assert.rejects(store.ensureCatalog(), /unavailable/);
  assert.deepEqual(ids(), ['a', 'b', 'c']);
  assert.equal(model.partial.value, true);
  assert.match(model.error.value, /unavailable/);
  mode = 'complete';
  model.browse('', true);
  await store.ensureCatalog();
  assert.deepEqual(ids(), ['a']);
  assert.equal(model.partial.value, false);
  mode = 'forbidden';
  model.browse('', true);
  await assert.rejects(store.ensureCatalog(), /forbidden/);
  assert.deepEqual(ids(), []);
  assert.equal(model.partial.value, false);
  assert.equal(calls, 5);
  model.toggle(false);
  model.browse('other-source');
  assert.equal(model.source.value, '');
  assert.equal(calls, 5, 'a closed picker does not start another read');
});

test('opening the picker requests activity only once and puts the last active role first', async t => {
  let calls = 0;
  const { model, store, ids } = await picker(t, url => {
    calls++;
    assert.equal(url.searchParams.get('activity'), '1');
    return Response.json({ code: 0, data: { roles: [{ roleId: 'old', title: 'A', archivedAt: null },
      { roleId: 'active', title: 'Z', archivedAt: null, lastActiveAt: 100, avatarConfigured: false, avatarUrl: '/missing-avatar' }],
      nextCursor: null } });
  });
  model.browse('');
  assert.equal(calls, 0, 'a hidden picker is idle');
  model.toggle(true);
  await store.ensureCatalog();
  assert.deepEqual(ids(), ['active', 'old']);
  assert.equal(model.items.value[0].avatarUrl, undefined);
  assert.equal(calls, 1);
});
