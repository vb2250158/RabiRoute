import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {compileApiContract} from '../../manager/apiOperationContract.ts';
import {markAuthenticatedConnectionRequest} from '../../manager/connectionRequestAccess.ts';
import {ManagerPluginRouteRegistry} from '../../manager/managerPluginRouteRegistry.ts';
import {RabiLinkAccountTunnel} from '../../manager/rabiLinkAccountTunnel.ts';
import {rabiLinkAgentDevicePrincipal,rabiLinkConnectionScope} from '../../manager/rabiLinkAgentDeviceConnection.ts';
import {issueInternalManagerHopHeaders} from '../../shared/internalManagerHop.ts';
import {createVoiceAssistantOperations} from './src/operations.mjs';
import {createDshSubscriptionAccountSource} from './src/dsh-subscription-import.mjs';
import {createCodexSyncOwner} from './src/codex-sync-owner.mjs';
import {createCodexSyncRecords} from './src/codex-sync-records.mjs';
import {createModelServiceTransfer} from './src/model-service-transfer.mjs';
import {openSettingsStore} from '../../../apps/desktop-assistant/src/settings-store.mjs';
import {createChatModel} from '../../../packages/desktop-voice-service/src/chat-model.mjs';

const base = '/api/model-services/transfer/';
const selection = {deviceId:'source',kind:'llm',id:'saved-llm'};
const secret = 'fake-sensitive-value';
const request = headers => ({socket:{remoteAddress:'127.0.0.1'},headers:{host:'127.0.0.1:8000',...headers}});

// In-memory wire, real Manager hop authentication, separate account sessions and operation owners.
function fixture(base = '/api/model-services/transfer/', extend = () => ({})) {
  const computers = new Map();
  const state = {prepared:0,saved:[],wire:[],shared:true};
  function pc(deviceId) {
    const identity = {applicationGenerationId:'app-'+deviceId,managerInstanceId:'manager-'+deviceId};
    const account = {enabled:true,url:'https://relay.example.test',deviceId,token:'fixture-'+deviceId};
    const localHeaders = {'x-rabiroute-expected-application-generation-id':identity.applicationGenerationId,
      'x-rabiroute-expected-manager-instance-id':identity.managerInstanceId};
    const tunnel = {
      identity:{deviceId},
      async fetch(to,service,path,init) {
        assert.equal(service,'manager');
        assert.equal(init.method,'POST');
        const destination = computers.get(to);
        const action = path.slice(base.length);
        const body = JSON.parse(init.body);
        state.wire.push({from:deviceId,to,action,body});
        const deliver = (...args) => destination.receive(deviceId,action,...args);
        const reply = await (state.intercept?.(action,body,deliver) ?? deliver(body));
        assert.doesNotMatch(JSON.stringify(reply),/fake-sensitive-value|apiKey|refreshToken|ticket/);
        return Response.json(reply.body,{status:reply.status});
      },
    };
    const ports = {
      activePeerRuntime:{accountTunnel:{runtime:()=>computer.tunnel}},
      rabiLinkHostAccount:{relay:()=>account},rabiLinkAgentDevicePrincipal,
    };
    const owner = {
      ...extend(deviceId),
      async transferableServices(kind,allowed) {
        return allowed(kind,'api:saved-llm')?[{id:selection.id,name:'Example',model:'example',provider:'compatible',apiKey:secret}]:[];
      },
      async prepareModelTransfer(kind,id,allowed) {
        if (!allowed(kind,'api:'+id)) throw Error('MODEL_SERVICE_SHARING_DISABLED');
        state.prepared++;
        return {apiKey:secret};
      },
      async receiveModelTransfer(kind,id,payload,guard) {
        await state.beforeSave?.();
        guard();
        state.saved.push({deviceId,kind,id,payload});
        return {imported:1,refreshToken:secret};
      },
    };
    const ops = createVoiceAssistantOperations(owner,fn=>fn(),identity,
      () => (kind,id) => state.shared && kind==='llm' && id==='api:saved-llm',ports)
      .filter(op=>op.contract.pathTemplate.startsWith(base));
    const operations = Object.fromEntries(ops.map(op=>[op.contract.pathTemplate.slice(base.length),op]));
    const computer = {
      operations,owner,tunnel,
      local(action,body=selection,headers={},signal) {
        return operations[action].handler({request:request({...localHeaders,...headers}),body,signal});
      },
      receive(from,action,body,kind='peer') {
        const target = base+action;
        const incoming = request(issueInternalManagerHopHeaders({
          kind,generation:identity.applicationGenerationId,scope:rabiLinkConnectionScope(account),deviceId:from,method:'POST',target,
        }));
        incoming.method = 'POST';
        incoming.url = target;
        markAuthenticatedConnectionRequest(incoming);
        return operations[action].handler({request:incoming,body});
      },
    };
    computers.set(deviceId,computer);
    return computer;
  }
  return {state,source:pc('source'),target:pc('target')};
}

const syncPath = '/api/model-services/codex-sync/';
const allow = {deviceId:'target'}, run = {deviceId:'source'};
function pair() {
  return fixture(syncPath, device => ({
    async codexSyncSnapshot(guard) {
      guard();
      return {grants:[{secret,from:device}],keys:[],stats:{live:1,secret}};
    },
    async codexSyncAccept(packet,guard) {
      guard();
      assert.equal(packet.grants[0].from,device === 'source'?'target':'source');
      return {allowed:['ok'],counts:{updated:1,secret}};
    },
    async codexSyncRecords(ids,rows,guard) {
      guard();
      assert.deepEqual(ids,['ok']);
      if (rows) assert.equal(rows[0].note,secret);
      return {rows:[{note:secret}],counts:{notes:1,results:1,secret}};
    },
  }));
}

test('Codex sync requires consent on both PCs and only exposes counts to the caller',async()=>{
  const {state,source,target} = pair();
  const compiled = Object.values(target.operations).map(compileApiContract);
  assert.deepEqual(compiled.filter(op=>op.contract.exposure==='public').map(op=>op.contract.pathTemplate),
    ['allow','cancel','run'].map(action=>syncPath+action));
  assert.equal((await source.receive('target','allow',allow)).status,403);
  assert.equal((await target.local('run',run)).status,409);
  assert.equal((await source.local('allow',allow)).status,200);
  assert.equal((await source.local('cancel',allow)).status,200);
  assert.equal((await target.local('run',run)).status,409);
  assert.equal((await source.local('allow',allow)).status,200);
  state.wire.length = 0;
  const reply = await target.local('run',run);
  assert.equal(reply.status,200);
  assert.doesNotMatch(JSON.stringify(reply),/fake-sensitive-value|ticket|secret/);
  for (const side of [reply.body.data.local,reply.body.data.remote]) {
    assert.equal(side.live,1);
    assert.equal(side.updated,1);
    assert.equal(side.notes,1);
    assert.equal(side.results,1);
  }
  assert.deepEqual(state.wire.map(o=>o.action),['begin','claim','offer','apply','finish']);
  assert.equal((await target.receive('source','finish',state.wire.at(-1).body)).status,409);
  assert.equal((await target.local('run',run)).status,409);
});

test('one Codex exchange merges both rosters and their records but sends only verified access',async t=>{
  const permit = () => {};
  const expected = [];
  const now = Math.floor(Date.now()/1000);
  async function pc() {
    const home = await mkdtemp(join(tmpdir(),'codex-roster-'));
    t.after(()=>rm(home,{recursive:true,force:true}));
    const vault = new Map();
    const open = () => createDshSubscriptionAccountSource({
      provider:'codex',manage:true,dshHome:home,codexHome:home,snapshotFile:join(home,'accounts'),
      assertWritable:()=>true,
      protect(value) { const key = 'sealed-'+vault.size; vault.set(key,value); return key; },
      unprotect:key=>vault.get(key),
      async syncQuota(account) {
        if (account.username === 'ok@example.test') return [{id:'codex',windows:[{remainingPercent:70}]}];
        if (account.username === 'offline@example.test') throw Error('MODEL_SERVICE_CODEX_PROXY_UNAVAILABLE');
        throw Object.assign(Error('denied'),{status:401});
      },
    });
    const accounts = open(), records = createCodexSyncRecords(home);
    async function seed(name) {
      const accountId = 'workspace-'+name, username = name+'@example.test';
      const claims = {iat:now-60,exp:now+3600,
        'https://api.openai.com/auth':{chatgpt_account_id:accountId,chatgpt_user_id:name}};
      const accessToken = 'fixture.'+Buffer.from(JSON.stringify(claims)).toString('base64url')+'.fixture';
      const {id} = await accounts.saveLogin({accountId,username,accessToken,expiresAt:claims.exp*1000,
        refreshToken:'local-refresh-'+name,idToken:'local-identity-'+name},permit);
      const model = 'test-'+name;
      const service = 'codex-sub-'+createHash('sha256').update(id+'\0'+model).digest('hex').slice(0,40);
      const row = {id,note:{markdown:secret+'-'+name,updatedAt:now*1000},confirmed:{[model]:now*1000},
        pelican:{account:id,service,model,start:10,end:20,effort:'low',phase:'ready',tools:[],
          prompt:'创建一个HTML，内容是SVG绘制一个鹈鹕骑自行车的 2D 动画，不要看本地任何文件',text:'<svg>'+name+'</svg>'}};
      records.merge([row],[id],permit);
      expected.push(row);
      return {id,accessToken};
    }
    return {seed,open,records,owner:createCodexSyncOwner(accounts,records,permit,permit,permit)};
  }
  const left = await pc(), right = await pc();
  const denied = await left.seed('denied'), valid = await left.seed('ok'), offline = await right.seed('offline');
  const {state,source,target} = fixture(syncPath,device=>(device==='source'?left:right).owner);
  assert.equal((await source.local('allow',allow)).status,200);
  const reply = await target.local('run',run);
  assert.equal(reply.status,200);
  assert.deepEqual(state.wire.map(o=>o.action),['begin','claim','offer','apply','finish']);
  const wire = JSON.stringify(state.wire);
  assert.ok(wire.includes(valid.accessToken));
  for (const account of [denied,offline]) assert.ok(!wire.includes(account.accessToken));
  assert.doesNotMatch(wire,/local-refresh-|local-identity-|refreshToken|idToken/);
  const browser = JSON.stringify(reply);
  assert.doesNotMatch(browser,/fake-sensitive-value|example\.test|workspace-|fixture\.|<svg>|ticket|Token/);
  const ids = expected.map(row=>row.id);
  for (const id of ids) assert.ok(!browser.includes(id));
  for (const [side,missing] of [[left,offline],[right,denied]]) {
    const reopened = side.open();
    const rows = (await reopened.roster()).accounts;
    assert.deepEqual(rows.map(row=>row.id).sort(),[...ids].sort());
    assert.equal(rows.find(row=>row.id===missing.id).authorizationRequired,true);
    assert.equal(rows.find(row=>row.id===valid.id).authorizationRequired,false);
    const usable = await reopened();
    assert.ok(!usable.some(row=>row.id===missing.id));
    assert.equal(usable.find(row=>row.id===valid.id).accessToken,valid.accessToken);
    assert.deepEqual(side.records.read(ids),expected);
  }
});

test('Codex sync binds a pending permit to the authenticated tunnel and generation',async()=>{
  const {source,target,state} = pair();
  assert.equal((await source.local('allow',allow,{'x-rabiroute-expected-manager-instance-id':'old'})).status,409);
  assert.equal((await source.local('allow',allow)).status,200);
  source.tunnel = {...source.tunnel};
  assert.equal((await target.local('run',run)).status,409);
  assert.deepEqual(state.wire.map(o=>o.action),['begin']);
});

test('only list/import are public, and secrets travel on a reverse POST to the initiating PC',async()=>{
  const {state,target} = fixture();
  const compiled = Object.values(target.operations).map(compileApiContract);
  assert.deepEqual(compiled.filter(op=>op.contract.exposure==='public').map(op=>op.contract.pathTemplate),[base+'list',base+'import']);
  const list = await target.local('list',{deviceId:'source',kind:'llm'});
  assert.deepEqual(list.body,{code:0,data:{services:[{id:'saved-llm',name:'Example',model:'example',provider:'compatible'}]}});
  assert.equal(state.prepared,0);
  const reply = await target.local('import');
  assert.deepEqual(reply.body,{code:0,data:{imported:1}});
  assert.deepEqual(state.saved,[{deviceId:'target',kind:'llm',id:selection.id,payload:{apiKey:secret}}]);
  assert.deepEqual(state.wire.map(({action})=>action),['catalog','send','claim','receive']);
  assert.deepEqual(state.wire.filter(row=>JSON.stringify(row).includes(secret)).map(row=>[row.from,row.to]),[['source','target']]);
  const replay = await target.receive('source','receive',state.wire.at(-1).body);
  assert.equal(replay.status,403);
  assert.equal(state.saved.length,1);
});

test('reject unrelated origins, relay/peer re-entry, stale Manager, and unsolicited transfers',async()=>{
  const {state,target,source} = fixture();
  for (const headers of [{origin:'https://other.example.test'},{'x-rabiroute-peer-proxy':'1'},{'x-rabiroute-relay-proxy':'1'}]) {
    assert.equal((await target.local('import',selection,headers)).status,403);
  }
  assert.equal((await target.local('list',selection,{'x-rabiroute-expected-manager-instance-id':'old'})).status,409);
  assert.equal((await source.local('send',selection,{'x-rabiroute-peer-proxy':'1','x-rabilink-tunnel-device-id':'target'})).status,403);
  assert.equal((await source.receive('target','send',selection,'relay')).status,403);
  assert.equal((await source.receive('target','send',{...selection,ticket:'not-pending'})).status,403);
  assert.equal(state.prepared,0);
  assert.equal(state.saved.length,0);
});

test('a live ticket is single-use and bound to its peer and selection',async()=>{
  const {target,state} = fixture();
  state.intercept = async (action,body,deliver)=>{
    if (action === 'claim') {
      assert.equal((await target.receive('other','claim',body)).status,403);
      assert.equal((await deliver({...body,id:'other'})).status,403);
    }
    const first = deliver(body);
    if (action === 'receive') assert.equal((await deliver(body)).status,403);
    return first;
  };
  assert.equal((await target.local('import')).status,200);
  assert.equal(state.saved.length,1);
});

test('disabled sharing, cancellation and account replacement prevent saving',async()=>{
  for (const reason of ['sharing','cancel','account']) {
    const {state,target} = fixture();
    const controller = new AbortController();
    state.shared = reason !== 'sharing';
    state.beforeSave = () => reason==='cancel' ? controller.abort() : target.tunnel=undefined;
    const result = await target.local('import',selection,{},controller.signal);
    assert.notEqual(result.status,200);
    if (reason==='sharing') assert.equal(result.body.message,'MODEL_SERVICE_SHARING_DISABLED');
    assert.equal(state.saved.length,0);
  }
});

test('expired and unsolicited transfers fail before credentials are opened',async t=>{
  const {state,target} = fixture();
  const now = Date.now();
  state.intercept = async (action,body,deliver)=>{
    if (action === 'claim') t.mock.method(Date,'now',()=>now+130_000);
    return deliver(body);
  };
  assert.equal((await target.local('import')).status,403);
  assert.equal(state.prepared,0);
  assert.equal(state.saved.length,0);
});

test('only the local save receipt proves success, including a lost peer response',async()=>{
  for (const saved of [true,false]) {
    const {state,target} = fixture();
    state.intercept = async (action,body,deliver)=>{
      if (action === 'send' && !saved) return {status:200,body:{code:0,data:{imported:1}}};
      const result = await deliver(body);
      if (action === 'receive') throw Error('lost reply '+secret);
      return result;
    };
    const result = await target.local('import');
    assert.equal(result.status,saved?200:409);
    assert.doesNotMatch(JSON.stringify(result),/fake-sensitive-value/);
  }
});

test('unexpected owner errors and credentials are never returned',async()=>{
  const {source,target} = fixture();
  source.owner.prepareModelTransfer = async()=>{ throw Error('private provider error '+secret); };
  const result = await target.local('import');
  assert.deepEqual(result.body,{code:-1,message:'MODEL_SERVICE_TRANSFER_FAILED'});
});

test('MiniMax transfer over encrypted account sockets survives source shutdown and destination reopen',async t=>{
  const root = await mkdtemp(join(tmpdir(),'model-transfer-fixture-'));
  const pcs = new Map(), servers = [], registrations = [];
  const stores = new Map();
  function openStore(device) {
    if (process.platform==='win32' && process.arch==='x64') return openSettingsStore(join(root,device,'settings'));
    // Use separate fixture vaults on hosts without Windows DPAPI.
    if (!stores.has(device)) stores.set(device,new Map());
    const vault = stores.get(device);
    return openSettingsStore(join(root,device,'settings'),{
      protect(value){const ref = device+'-secret-'+vault.size;vault.set(ref,value);return ref;},
      unprotect(ref){return vault.get(ref);},
    });
  }
  async function listen(server) {
    servers.push(server);
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    return 'http://127.0.0.1:'+server.address().port;
  }
  t.after(async()=>{
    await Promise.all([...pcs.values()].map(pc=>pc.tunnel.stop()));
    await Promise.all(servers.map(server=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);})));
    await Promise.all(registrations.map(reg=>reg.dispose()));
    await rm(root,{recursive:true,force:true});
  });
  // The relay fixture handles only signed connection offers, never model operations.
  const url = await listen(createServer(async (req,res)=>{
    try {
      if (req.url!=='/api/rabilink/peer/account-signal') throw Error('expected account bootstrap');
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const {targetDeviceId,offer} = JSON.parse(Buffer.concat(chunks));
      if (offer.kind!=='bootstrap-application' || pcs.get(offer.source)?.account.token!==req.headers['x-rabilink-token']) throw Error('invalid offer');
      const to = pcs.get(targetDeviceId);
      const incoming = request(issueInternalManagerHopHeaders({kind:'relay',generation:to.identity.applicationGenerationId,
        scope:rabiLinkConnectionScope(to.account),deviceId:offer.source,method:'POST',target:req.url,authenticatedAt:Date.now()}));
      incoming.method = 'POST';
      incoming.url = req.url;
      res.end(JSON.stringify(await to.tunnel.receive(incoming,offer)));
    } catch { res.writeHead(403).end(); }
  }));
  for (const deviceId of ['target','source']) {
    const identity = {applicationGenerationId:'app-'+deviceId,managerInstanceId:'manager-'+deviceId};
    const account = {enabled:true,url,accountId:'fixture',deviceId,token:'fixture-'+deviceId};
    const registry = new ManagerPluginRouteRegistry();
    const server = createServer((req,res)=>{
      if (req.headers['x-rabilink-internal-hop']) markAuthenticatedConnectionRequest(req);
      if (!registry.handle(req,new URL(req.url,'http://localhost'),res)) res.writeHead(404).end();
    });
    const address = await listen(server);
    const tunnel = new RabiLinkAccountTunnel({generation:identity.applicationGenerationId,dataDir:join(root,deviceId),
      relay:()=>account,services:()=>({manager:{baseUrl:address}}),onStatus:()=>{},
      discover:async()=>[...pcs].map(([id,pc])=>({id,name:id,deviceKind:'pc',online:true,peerUrls:[pc.address],
        capabilities:['host-account-tunnel-v1','peer-tunnel-v1','rabilink-application-access-v1']}))});
    server.on('upgrade',(req,socket,head)=>{if(!tunnel.upgrade(req,socket,head))socket.destroy();});
    pcs.set(deviceId,{identity,account,tunnel,address});
    const store = await openStore(deviceId);
    if (deviceId==='source') await store.modelServices.save({kind:'llm',name:'MiniMax API',model:'MiniMax-M4',
      provider:'compatible',endpoint:'https://minimax.example.test/v1/chat/completions',apiKey:secret});
    const owner = createModelServiceTransfer({connectionSettings:async()=>store,assertWritable(){},
      withModelSelection:fn=>fn(),subscriptions:[]});
    const ports = {activePeerRuntime:{accountTunnel:tunnel},rabiLinkHostAccount:{relay:()=>account},rabiLinkAgentDevicePrincipal};
    const ops = createVoiceAssistantOperations(owner,fn=>fn(),identity,()=>()=>true,ports);
    registrations.push(registry.registerOperations('fixture-'+deviceId,ops.filter(op=>op.contract.pathTemplate.startsWith(base))));
  }
  const target = pcs.get('target');
  const post = async (action,body)=> (await fetch(target.address+base+action,{
    method:'POST',headers:{'content-type':'application/json','x-rabiroute-expected-application-generation-id':'app-target',
      'x-rabiroute-expected-manager-instance-id':'manager-target'},body:JSON.stringify(body),signal:AbortSignal.timeout(20000),
  })).json();
  const list = await post('list',{deviceId:'source',kind:'llm'});
  assert.equal(list.data?.services[0]?.name,'MiniMax API',JSON.stringify(list));
  const selected = {...selection,id:list.data.services[0].id};
  const result = await post('import',selected);
  assert.equal(result.data?.imported,1,JSON.stringify(result));
  assert.doesNotMatch(JSON.stringify([list,result]),/fake-sensitive-value|apiKey|ticket|example\.test/);
  assert.equal((await post('import',selected)).data.imported,0);
  await pcs.get('source').tunnel.stop();
  stores.delete('source');
  await rm(join(root,'source','settings'),{recursive:true,force:true});
  assert.doesNotMatch(await readFile(join(root,'target','settings','settings.json'),'utf8'),/fake-sensitive-value/);
  const {modelServices} = await openStore('target');
  const imported = modelServices.list().filter(row=>row.name==='MiniMax API');
  assert.equal(imported.length,1);
  const [row] = imported;
  const model = createChatModel({...row,resolveCredential:()=>modelServices.resolve(row.id),
    fetcher:async (url,options)=>{
      assert.equal(url,'https://minimax.example.test/v1/chat/completions');
      assert.equal(options.headers.authorization,'Bearer '+secret);
      assert.equal(JSON.parse(options.body).model,'MiniMax-M4');
      return new Response('data: {"choices":[{"delta":{"content":"offline source"}}]}\n\ndata: [DONE]\n\n');
    }});
  try {
    const reader = await model.promptStreaming([{role:'user',content:'test'}]);
    assert.deepEqual(await reader.read(),{done:false,value:'offline source'});
    assert.equal((await reader.read()).done,true);
  } finally { model.destroy(); }
});
