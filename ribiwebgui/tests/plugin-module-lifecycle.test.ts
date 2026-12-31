import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { setImmediate as turn } from 'node:timers/promises';
import { registeredWebCommands } from '../src/pluginCommands';
import { retainMountedTrustedWebPage } from '../src/pluginPages';
import { installWebRuntime } from '../src/webRuntime';
register(new URL('./fixtures/web-module-lifecycle-loader.mjs', import.meta.url));
const {refreshWebPluginModules: refresh, disposeWebPluginModules: dispose, webPluginModulesPending: pending,
  prefetchWebPluginModuleCatalog: prefetch} = await import('../src/pluginModules');
type Api = {instanceIds: readonly string[];forInstance(id:string):{registerCommand(input:unknown):()=>void;registerPage(input:unknown):()=>void}};
type Activate = (id:string, revision:string, api:Api)=>unknown;
function gate() { let release!:()=>void;const promise=new Promise<void>(resolve=>release=resolve);return {promise,release}; }
const descriptor=(id:string,rev='a')=>({id,pluginId:`fixture.${id}`,version:'1',rev:rev.repeat(64),entryPath:'entry.mjs',instances:[{instanceId:id}]});
const keys=()=>registeredWebCommands().filter(x=>x.handlerId.startsWith('lifecycle.')).map(x=>x.handlerId).sort();
function command(api:Api,id:string) { return api.forInstance(api.instanceIds[0]!).registerCommand({handlerId:`lifecycle.${id}`,allowedSlots:[],allowedIcons:[],execute(){}}); }
async function until(check:()=>boolean) { const deadline=performance.now()+3000;while(!check()){assert.ok(performance.now()<deadline,'controlled lifecycle observation did not settle');await turn();} }
async function fixture(run:(f:{catalog:ReturnType<typeof descriptor>[];activate:Activate;reads:number})=>Promise<void>) {
  const previousFetch=globalThis.fetch;
  const f={catalog:[] as ReturnType<typeof descriptor>[],activate:((_id,_rev,_api)=>{}) as Activate,reads:0};
  const globals=globalThis as unknown as {__webModuleLifecycleTest?:typeof f};globals.__webModuleLifecycleTest=f;
  globalThis.fetch=async(input)=>{assert.ok(String(input).startsWith('/api/plugins/modules'));f.reads++;return new Response(JSON.stringify({code:0,data:{modules:f.catalog}}),{status:200});};
  try {await run(f);} finally {await dispose();globalThis.fetch=previousFetch;delete globals.__webModuleLifecycleTest;assert.deepEqual(keys(),[]);}
}

test('prefetch performs only a metadata read and cannot survive owner revocation',async()=>fixture(async f=>{
  f.activate=(_id,_rev,api)=>command(api,api.instanceIds[0]!);
  f.catalog=[descriptor('old')];
  const beforeRevocation=await prefetch(new AbortController().signal);
  assert.deepEqual(keys(),[]);
  await dispose();
  f.catalog=[descriptor('current')];
  await refresh({prefetched:beforeRevocation});
  assert.deepEqual(keys(),['lifecycle.current']);
  assert.equal(f.reads,2);
}));

test('background catalog intents do not join hung activation; default refresh still awaits its original work',async()=>fixture(async f=>{
  const a=gate();let entered=false,finished=false;
  f.activate=async(id,_rev,api)=>{if(id==='a'){entered=true;await a.promise;}return command(api,id);};
  f.catalog=[descriptor('a'),descriptor('b')];
  const original=refresh().then(()=>{finished=true;});
  try {
    await until(()=>entered&&keys().includes('lifecycle.b'));assert.equal(finished,false);assert.equal(pending(),true);
    f.catalog=[descriptor('b'),descriptor('c')];await refresh({initialization:'background'});
    await until(()=>keys().includes('lifecycle.c'));assert.equal(finished,false);assert.equal(f.reads,2);
    assert.equal(keys().includes('lifecycle.a'),false);assert.equal(pending(),false);
  } finally {a.release();await original;}
}));

test('rejected activation is local, observed, and retried only by a later explicit catalog intent',async()=>fixture(async f=>{
  let attempts=0;const originalWarn=console.warn;const warnings:unknown[][]=[];console.warn=(...args)=>warnings.push(args);
  f.activate=(id,_rev,api)=>{if(id==='a'){attempts++;throw new Error('controlled activation failure');}return command(api,id);};
  f.catalog=[descriptor('a'),descriptor('b')];
  try {await assert.rejects(refresh(),AggregateError);assert.deepEqual(keys(),['lifecycle.b']);assert.equal(attempts,1);await turn();assert.equal(attempts,1);assert.equal(pending(),false);assert.ok(warnings.length);
    await assert.rejects(refresh(),AggregateError);assert.equal(attempts,2);
  } finally {console.warn=originalWarn;}
}));

test('removal immediately revokes registrations but joins late activation and its real cleanup',async()=>fixture(async f=>{
  const activation=gate(),cleanup=gate();let entered=false,cleanupEntered=false,closed=false;
  f.activate=async(_id,_rev,api)=>{command(api,'early');entered=true;await activation.promise;command(api,'late');return async()=>{cleanupEntered=true;await cleanup.promise;};};
  f.catalog=[descriptor('a')];await refresh({initialization:'background'});await until(()=>entered);
  const closing=dispose().then(()=>{closed=true;});assert.deepEqual(keys(),[]);
  try {assert.equal(closed,false);activation.release();await until(()=>cleanupEntered);assert.deepEqual(keys(),[]);assert.equal(closed,false);}
  finally {activation.release();cleanup.release();await closing;}
}));

test('slow retirement waits only for its own id; independent catalog modules remain available',async()=>fixture(async f=>{
  const cleanup=gate();let cleanupEntered=false,newA=0;
  f.activate=(id,rev,api)=>{command(api,id);if(id==='a'&&rev.startsWith('a'))return async()=>{cleanupEntered=true;await cleanup.promise;};if(id==='a')newA++;return ()=>{};};
  f.catalog=[descriptor('a'),descriptor('b')];await refresh();
  f.catalog=[descriptor('a','b'),descriptor('b'),descriptor('c')];await refresh({initialization:'background'});
  try {await until(()=>cleanupEntered&&keys().includes('lifecycle.c'));assert.equal(newA,0);assert.equal(pending(),true);assert.deepEqual(keys(),['lifecycle.b','lifecycle.c']);}
  finally {cleanup.release();await refresh();}assert.equal(newA,1);assert.equal(pending(),false);
}));

test('failed update restores previous confirmed code while retaining the current instance membership',async()=>fixture(async f=>{
  const memberships:string[][]=[];const originalWarn=console.warn;console.warn=()=>{};
  f.activate=(id,rev,api)=>{if(rev.startsWith('b'))throw new Error('controlled update failure');memberships.push([...api.instanceIds]);const releases=api.instanceIds.map(instance=>command({instanceIds:[instance],forInstance:api.forInstance},instance));return ()=>releases.forEach(release=>release());};
  try {f.catalog=[{...descriptor('a'),instances:[{instanceId:'a'},{instanceId:'revoked'}]}];await refresh();f.catalog=[descriptor('a','b')];await assert.rejects(refresh(),AggregateError);assert.deepEqual(memberships,[['a','revoked'],['a']]);assert.deepEqual(keys(),['lifecycle.a']);assert.equal(pending(),false);}
  finally {console.warn=originalWarn;}
}));

test('snapshot disposal does not own a later healthy authenticated catalog while another old owner stops',async()=>fixture(async f=>{
  const cleanupA=gate();let aClosing=false,bActivations=0,oldClosed=false;
  f.activate=(id,_rev,api)=>{command(api,id);if(id==='a')return async()=>{aClosing=true;await cleanupA.promise;};bActivations++;return ()=>{};};
  f.catalog=[descriptor('a'),descriptor('b')];await refresh();
  const old=dispose().then(()=>{oldClosed=true;});assert.deepEqual(keys(),[]);
  try {await until(()=>aClosing);f.catalog=[descriptor('b')];await refresh({initialization:'background'});await until(()=>bActivations===2&&keys().includes('lifecycle.b'));
    assert.equal(oldClosed,false);assert.equal(pending(),false);cleanupA.release();await old;assert.deepEqual(keys(),['lifecycle.b']);
  } finally {cleanupA.release();await old;}
}));

test('snapshot disposal aborts an old catalog read and cannot publish its late descriptors',async()=>fixture(async f=>{
  const response=gate();let reading=false,aborted=false;
  globalThis.fetch=async(_input,options)=>{reading=true;options?.signal?.addEventListener('abort',()=>{aborted=true;});await response.promise;return new Response(JSON.stringify({code:0,data:{modules:[descriptor('a')]}}));};
  let activated=0;f.activate=()=>{activated++;};
  const stale=refresh();await until(()=>reading);const closing=dispose();assert.equal(aborted,true);
  response.release();await assert.rejects(stale,/revoked/);await closing;assert.equal(activated,0);
}));


test('failed retirement remains owned and does not block an unrelated module or silently retry',async()=>fixture(async f=>{
  let stops=0;const originalWarn=console.warn;console.warn=()=>{};
  f.activate=(id,_rev,api)=>{const release=command(api,id);if(id==='a')return ()=>{stops++;if(stops===1)throw new Error('controlled retirement failure');release();};return release;};
  try {f.catalog=[descriptor('a')];await refresh();f.catalog=[descriptor('b')];await assert.rejects(refresh(),AggregateError);assert.deepEqual(keys(),['lifecycle.b']);assert.equal(stops,1);await turn();assert.equal(stops,1);await refresh();assert.equal(stops,2);}
  finally {console.warn=originalWarn;}
}));


test('a mounted page cannot retain an already revoked owner across a later catalog intent',async()=>fixture(async f=>{
  const cleanup=gate();let replacements=0;let releaseMount=()=>{};
  f.activate=(id,rev,api)=>{command(api,id);api.forInstance(id).registerPage({routeId:'lifecycle.page',rendererId:'lifecycle.renderer',paths:[{path:'/lifecycle-page',title:'Fixture'}],loader:async()=>({})});
    if(rev.startsWith('a'))return ()=>cleanup.promise;replacements++;return ()=>{};};
  f.catalog=[descriptor('a')];await refresh();releaseMount=retainMountedTrustedWebPage('lifecycle.page');const old=dispose();
  try {f.catalog=[descriptor('a','b')];await refresh({initialization:'background'});assert.equal(pending(),true);cleanup.release();await old;await until(()=>replacements===1);assert.deepEqual(keys(),['lifecycle.a']);}
  finally {cleanup.release();releaseMount();await old;}
}));


test('a replacement requiring a missing shared export retains the original owner and unrelated pages', async()=>fixture(async f=>{
  f.activate=(id,_rev,api)=>command(api,id); f.catalog=[descriptor('a'),descriptor('b')]; await refresh();
  installWebRuntime({vue:{ref:()=>1}});
  const originalFetch=globalThis.fetch;
  globalThis.fetch=async(input,options)=>String(input).endsWith('/web/module.json')?Response.json({schemaVersion:1,pluginId:'fixture.a',version:'1',entry:'client.mjs',backend:{pluginId:'fixture.a',version:'1'},styles:[],runtime:{abi:'rabi-web-runtime/1',imports:[{id:'vue',exports:['missingNewExport']}]}}):originalFetch(input,options);
  f.catalog=[Object.assign(descriptor('a','b'),{resourceMode:'package' as const,entryPath:'web/client.mjs'}),descriptor('b'),descriptor('c')];
  await assert.rejects(refresh(),AggregateError);
  assert.deepEqual(keys(),['lifecycle.a','lifecycle.b','lifecycle.c']); assert.equal(pending(),false);
}));

test('retiring a package during CSS loading releases its pending stylesheet without activation', async()=>fixture(async f=>{
  let activated=0;f.activate=()=>{activated++;}; installWebRuntime({vue:{ref:()=>1}});
  const originalFetch=globalThis.fetch, originalDocument=globalThis.document;
  const links:Array<{remove():void;removed:boolean;onload:unknown;onerror:unknown}>=[];
  const head={appendChild(link:typeof links[number]){links.push(link);}};
  globalThis.document={head,createElement:()=>({removed:false,onload:null,onerror:null,remove(){this.removed=true;}})} as unknown as Document;
  globalThis.fetch=async(input,options)=>String(input).endsWith('/web/module.json')?Response.json({schemaVersion:1,pluginId:'fixture.a',version:'1',entry:'client.mjs',backend:{pluginId:'fixture.a',version:'1'},styles:['assets/style.css'],runtime:{abi:'rabi-web-runtime/1',imports:[]}}):originalFetch(input,options);
  f.catalog=[Object.assign(descriptor('a'),{resourceMode:'package' as const,entryPath:'web/client.mjs'})];
  try {await refresh({initialization:'background'});await until(()=>links.length===1);await dispose();assert.equal(activated,0);assert.equal(links[0]!.removed,true);assert.equal(pending(),false);}
  finally {globalThis.document=originalDocument;}
}));


test('a semantic-version successor keeps the mounted original page/draft until its lease exits', async()=>fixture(async f=>{
  const draft={text:'unsaved original'};let oldDisposals=0,newActivations=0,release=()=>{};
  f.activate=(id,_rev,api)=>{
    command(api,id);
    api.forInstance(api.instanceIds[0]!).registerPage({routeId:'lifecycle.version-page',rendererId:'lifecycle.version-renderer',paths:[{path:'/lifecycle-version',title:'Fixture'}],loader:async()=>({draft})});
    if(id==='old')return ()=>{oldDisposals++;};newActivations++;return ()=>{};
  };
  const old=Object.assign(descriptor('old'),{pluginId:'fixture.versioned',version:'1.0.0',instances:[{instanceId:'instance'}]});
  const next=Object.assign(descriptor('next','b'),{pluginId:'fixture.versioned',version:'2.0.0',instances:[{instanceId:'instance'}]});
  f.catalog=[old];await refresh();release=retainMountedTrustedWebPage('lifecycle.version-page');
  try{
    f.catalog=[next];await refresh();assert.equal(oldDisposals,0);assert.equal(newActivations,0);assert.equal(draft.text,'unsaved original');
    assert.deepEqual(keys(),['lifecycle.old']);assert.equal(pending(),false);
    release();await until(()=>newActivations===1);assert.equal(oldDisposals,1);assert.deepEqual(keys(),['lifecycle.next']);
    assert.equal(next.rev,'b'.repeat(64));assert.equal(old.rev,'a'.repeat(64),'old retained resource descriptor was not rebound to the successor');
  }finally{release();}
}));

test('merging two previous versions starts one successor after their captured owners retire', async()=>fixture(async f=>{
  let merged=0,old=0;
  f.activate=(id,_rev,api)=>{command(api,id);if(id==='merged')merged++;return ()=>{if(id!=='merged')old++;};};
  f.catalog=[Object.assign(descriptor('one'),{pluginId:'fixture.merge',version:'1.0.0',instances:[{instanceId:'one'}]}),Object.assign(descriptor('two'),{pluginId:'fixture.merge',version:'2.0.0',instances:[{instanceId:'two'}]})];
  await refresh();
  f.catalog=[Object.assign(descriptor('merged','b'),{pluginId:'fixture.merge',version:'3.0.0',instances:[{instanceId:'one'},{instanceId:'two'}]})];
  await refresh();assert.equal(old,2);assert.equal(merged,1);assert.deepEqual(keys(),['lifecycle.merged']);
}));


test('a page mounted while successor metadata is pending still owns its original draft lease', async()=>fixture(async f=>{
  const metadata=gate();let asked=false,started=0,stopped=0,release=()=>{};
  const old=Object.assign(descriptor('late-old'),{pluginId:'fixture.late-version',version:'1.0.0',instances:[{instanceId:'same'}]});
  const next=Object.assign(descriptor('late-next','b'),{pluginId:'fixture.late-version',version:'2.0.0',instances:[{instanceId:'same'}],entryPath:'web/client.mjs',resourceMode:'package' as const});
  f.activate=(id,_rev,api)=>{command(api,id);api.forInstance('same').registerPage({routeId:'lifecycle.late-page',rendererId:'lifecycle.late-renderer',paths:[{path:'/late-page',title:'Fixture'}],loader:async()=>({})});if(id==='late-next')started++;return ()=>{if(id==='late-old')stopped++;};};
  f.catalog=[old];await refresh();installWebRuntime({});const originalFetch=globalThis.fetch;
  globalThis.fetch=async(input,options)=>{if(!String(input).endsWith('/web/module.json'))return originalFetch(input,options);asked=true;await metadata.promise;return Response.json({schemaVersion:1,pluginId:next.pluginId,version:next.version,entry:'client.mjs',backend:{pluginId:next.pluginId,version:next.version},styles:[],runtime:{abi:'rabi-web-runtime/1',imports:[]}});};
  try {f.catalog=[next];await refresh({initialization:'background'});await until(()=>asked);release=retainMountedTrustedWebPage('lifecycle.late-page');metadata.release();await until(()=>!pending());assert.equal(started,0);assert.equal(stopped,0);release();await until(()=>started===1);assert.equal(stopped,1);}
  finally{metadata.release();release();}
}));

test("an overdue page activation exposes recovery while retaining the original owner", async t => fixture(async f => {
  const activation = gate(), deadlines: AbortController[] = [];
  t.mock.method(AbortSignal, "timeout", () => {
    const controller = new AbortController();
    deadlines.push(controller);
    return controller.signal;
  });
  const snapshot = { generation: "active", revision: { plugins: 2, contributions: 2 } };
  const presentation = {
    ...snapshot, schemaVersion: 2 as const, host: "web" as const,
    plugins: [{ instanceId: "main", pluginId: "fixture.main", status: "active" as const,
      manifest: { id: "fixture.main", version: "1", hosts: ["web"] as const, capabilities: [] } }],
    contributions: [{ instanceId: "main", pluginId: "fixture.main", kind: "page", surface: "web.pages", hosts: ["web"] }]
  };
  globalThis.fetch = async () => Response.json({ code: 0, data: { modules: [descriptor("main")], catalogSnapshot: snapshot } });
  let starts = 0, stops = 0;
  f.activate = async () => { starts++; await activation.promise; return () => { stops++; }; };
  const read = () => refresh({ initialization: "background", presentation });
  try {
    await read();
    await until(() => starts === 1);
    assert.equal(pending(presentation), true);
    deadlines.at(-1)!.abort(new DOMException("read deadline", "TimeoutError"));
    assert.equal(pending(presentation), false);
    assert.equal(pending(), true);
    await read();
    assert.equal(starts, 1);
    assert.equal(stops, 0);
  } finally {
    activation.release();
    await dispose();
  }
  assert.equal(stops, 1);
}));
