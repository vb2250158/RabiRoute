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


const { pluginCatalogStore } = await import('../src/pluginCatalogStore');
await import('../src/pluginModuleBootstrap');

test('releasing a draft honors denial from the deferred module list but retains a healthy owner on a transient error',async t=>{
 t.mock.method(console,'warn',()=>{});
 for(const code of [503,403,401])await fixture(async f=>{
  const read=globalThis.fetch;
  globalThis.fetch=async input=>String(input).includes('/catalog?')
   ? Response.json({code:0,data:{host:'web',generation:'g',schemaVersion:2,revision:{plugins:1,contributions:1},contributions:[],plugins:[]}})
   : read(input);
  await pluginCatalogStore.refresh();assert.equal(pluginCatalogStore.status.value,'ready');
  f.activate=(id,_rev,api)=>{
   command(api,id);
   api.forInstance(api.instanceIds[0]!).registerPage({routeId:'lifecycle.held-access',rendererId:'lifecycle.held-access-renderer',paths:[{path:'/lifecycle-held',title:'Fixture'}],loader:async()=>({})});
  };
  const old=Object.assign(descriptor('previous'),{pluginId:'fixture.access',version:'1.0.0',instances:[{instanceId:'one'}]});
  const next=Object.assign(descriptor('successor','b'),{pluginId:'fixture.access',version:'1.0.1',instances:[{instanceId:'one'}]});
  f.catalog=[old];await refresh();const release=retainMountedTrustedWebPage('lifecycle.held-access');
  try{
    f.catalog=[next];await refresh();assert.deepEqual(keys(),['lifecycle.previous']);let retry=0;
    globalThis.fetch=async input=>{assert.ok(String(input).startsWith('/api/plugins/modules'));retry++;return Response.json({},{status:code})};
    release();await until(()=>retry===1);await turn();await turn();
    assert.equal(pluginCatalogStore.status.value,code===503?'ready':'unavailable','deferred list '+code);
    assert.deepEqual(keys(),code===503?['lifecycle.previous']:[]);
    if(code!==503)assert.equal(pluginCatalogStore.lastReadFailure()?.status,code);
  }finally{release()}
 });
});
