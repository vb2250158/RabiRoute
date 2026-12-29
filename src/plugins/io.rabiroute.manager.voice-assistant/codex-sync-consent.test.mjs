import test from 'node:test';
import assert from 'node:assert/strict';
import { compileApiContract } from '../../manager/apiOperationContract.ts';
import { codexSyncOperations } from './src/codex-sync-operations.mjs';
import { createCodexSyncOwner } from './src/codex-sync-owner.mjs';

const desktop = {includeDesktop:true};
const sample = {marker:'private-fixture'};
const consent = 'MODEL_SERVICE_SYNC_CONSENT_REQUIRED';
const upgrade = 'MODEL_SERVICE_TRANSFER_UPGRADE_REQUIRED';
const noop = () => {};

// Two independent operation owners. All requests, replies and account rows are fixtures.
function pair() {
  const peers = new Map();
  const log = {wire:[],snapshots:[],imports:[],invalidations:0};
  function pc(deviceId, other) {
    const identity = {applicationGenerationId:'app-'+deviceId,managerInstanceId:'manager-'+deviceId};
    const accounts = {
      roster:async () => ({accounts:[{id:'ready'}]}),
      syncRoster:async () => [{id:'ready'}],
      async syncAccounts(ids,guard,stats,profiles,includeDesktop) {
        guard();
        log.snapshots.push(includeDesktop);
        stats.private = sample;
        profiles.push({id:'unverified',desktop:sample});
        // Exercise the owner's outbound filter even with an over-inclusive account source.
        return [{id:'ready',desktop:sample},{id:'empty',depleted:true,desktop:sample}];
      },
      async mergeAccounts(rows,guard,profiles,includeDesktop) {
        guard();
        log.imports.push({rows,profiles,includeDesktop});
        return {ids:{ready:'ready'},added:0,updated:0,skipped:1,desktop:includeDesktop ? 2 : 0};
      },
    };
    const records = {read:() => [],merge:() => ({notes:1,private:sample})};
    const owner = createCodexSyncOwner(accounts,records,() => { log.invalidations++; },noop,noop);
    const tunnel = {
      identity:{deviceId},
      async fetch(to,service,path,init) {
        const action = path.split('/').at(-1);
        const body = JSON.parse(init.body);
        log.wire.push({action,body:structuredClone(body)});
        const receive = () => peers.get(to).receive(action,body,deviceId);
        const reply = await (log.intercept?.(action,body,receive) ?? receive());
        return Response.json(reply.body,{status:reply.status});
      },
    };
    const ports = {
      activePeerRuntime:{accountTunnel:{runtime:() => endpoint.tunnel}},
      rabiLinkHostAccount:{relay:() => ({})},
      rabiLinkAgentDevicePrincipal:request => request.principal,
    };
    const ops = codexSyncOperations(owner,fn => fn(),identity,ports,() => true);
    const routes = Object.fromEntries(ops.map(op => [op.contract.pathTemplate.split('/').at(-1),op]));
    const endpoint = {
      tunnel,routes,
      local(action,options={}) {
        const headers = {'x-rabiroute-expected-application-generation-id':identity.applicationGenerationId,
          'x-rabiroute-expected-manager-instance-id':identity.managerInstanceId};
        return routes[action].handler({request:{socket:{remoteAddress:'127.0.0.1'},headers},body:{deviceId:other,...options}});
      },
      receive(action,body,sourceDeviceId,deviceOwner=true) {
        return routes[action].handler({body,request:{
          principal:{deviceOwner,sourceDeviceId},headers:{'x-rabiroute-peer-proxy':'1'},
        }});
      },
    };
    peers.set(deviceId,endpoint);
    return endpoint;
  }
  return {a:pc('a','b'),b:pc('b','a'),log};
}

test('desktop sync needs explicit consent at both local endpoints and a matching, single-use peer handshake',async () => {
  const {a,b,log} = pair();
  for (const name of ['allow','run','begin','claim']) {
    const validate = compileApiContract(a.routes[name]).bodyValidator;
    const body = ['allow','run'].includes(name) ? {deviceId:'b'} : {ticket:'a'.repeat(36)};
    assert.ok(validate(body));
    assert.ok(validate({...body,...desktop}));
    assert.ok(!validate({...body,includeDesktop:'true'}));
  }
  const allowed = await a.local('allow',desktop);
  assert.equal(allowed.body.data.includeDesktop,true);
  const result = await b.local('run',desktop);
  assert.equal(result.status,200);
  assert.equal(result.body.data.includeDesktop,true);
  assert.deepEqual(log.snapshots,[true,true]);
  assert.equal(log.imports.length,2);
  for (const item of log.imports) {
    assert.equal(item.includeDesktop,true);
    assert.deepEqual(item.rows.map(row => row.desktop),[sample,sample]);
    assert.deepEqual(item.profiles,[{id:'unverified'}]);
  }
  assert.equal(log.invalidations,2);
  assert.deepEqual(log.wire.map(({action}) => action),['begin','claim','offer','apply','finish']);
  for (const side of [result.body.data.local,result.body.data.remote]) {
    assert.equal(side.desktop,2);
    assert.ok(Object.values(side).every(Number.isSafeInteger));
  }
  assert.doesNotMatch(JSON.stringify([allowed,result]),/private-fixture|ticket|ready|accessToken/);
  assert.equal((await a.receive('apply',log.wire[3].body,'b')).status,409);
  assert.equal((await b.local('run',desktop)).status,409);
  assert.equal(log.imports.length,2);
});

test('single-sided opt-in, missing peer ownership, changed tunnels and stale permits never open the vault',async () => {
  for (const [allow,run] of [[{},desktop],[desktop,{}]]) {
    const {a,b,log} = pair();
    await a.local('allow',allow);
    assert.equal((await b.local('run',run)).body.message,consent);
    assert.deepEqual(log.snapshots,[]);
  }
  const {a,b,log} = pair();
  await a.local('allow',desktop);
  const body = {ticket:'a'.repeat(36),...desktop};
  assert.equal((await a.receive('begin',body,'b',false)).status,403);
  assert.equal((await a.receive('begin',body,'other')).status,409);
  a.tunnel = {...a.tunnel};
  assert.equal((await b.local('run',desktop)).status,409);
  assert.deepEqual(log.snapshots,[]);
});

test('a legacy or downgraded handshake cannot release a desktop snapshot',async () => {
  for (const step of ['begin','claim','stripped']) {
    const {a,b,log} = pair();
    await a.local('allow',desktop);
    log.intercept = (action,body,receive) => {
      if (action === step) return {status:200,body:{code:0,data:{accepted:true}}};
      if (action === 'claim' && step === 'stripped') delete body.includeDesktop;
      return receive();
    };
    const result = await b.local('run',desktop);
    assert.equal(result.body.message,step === 'stripped' ? consent : upgrade);
    assert.deepEqual(log.snapshots,[]);
    assert.deepEqual(log.imports,[]);
  }
});

test('ordinary sync keeps the old contract and ignores unsolicited desktop fields in either direction',async () => {
  const {a,b,log} = pair();
  const allowed = await a.local('allow');
  assert.deepEqual(Object.keys(allowed.body.data),['expiresAt']);
  log.intercept = (action,body,receive) => {
    if (action === 'offer' || action === 'apply') {
      for (const group of ['grants','depleted','profiles']) body.packet[group][0].desktop = sample;
    }
    return receive();
  };
  const result = await b.local('run');
  assert.equal(result.status,200);
  assert.deepEqual(log.snapshots,[false,false]);
  assert.doesNotMatch(JSON.stringify([log.wire,result]),/includeDesktop|private-fixture|"desktop"/);
  assert.equal(log.imports.length,2);
  for (const item of log.imports) {
    assert.equal(item.includeDesktop,false);
    assert.ok([...item.rows,...item.profiles].every(row => !('desktop' in row)));
  }
});

for (const [field,value] of [
  ['desktop',undefined], ['desktop',-1], ['desktop','2'], ['desktop',0.5],
  ['desktop',Number.MAX_SAFE_INTEGER+1], ['updated',undefined], ['unavailable',null],
]) {
  test('a damaged apply receipt is uncertain after both merges: '+field+'='+value,async () => {
    const {a,b,log} = pair();
    const scope = field === 'desktop' ? desktop : {};
    await a.local('allow',scope);
    log.intercept = async (action,body,receive) => {
      const reply = await receive();
      if (action === 'apply') reply.body.data[field] = value;
      return reply;
    };
    const result = await b.local('run',scope);
    assert.deepEqual(log.wire.map(entry => entry.action),['begin','claim','offer','apply','finish']);
    assert.equal(log.imports.length,2);
    assert.equal(result.status,409);
    assert.deepEqual(result.body,{code:-1,message:'MODEL_SERVICE_SYNC_UNCERTAIN'});
    assert.equal((await a.receive('apply',log.wire[3].body,'b')).status,409);
    assert.equal(log.imports.length,2);
  });
}

test('a real zero is preserved and private peer fields stay out of the receipt',async () => {
  const {a,b,log} = pair();
  await a.local('allow',desktop);
  log.intercept = async (action,body,receive) => {
    const reply = await receive();
    if (action === 'apply') Object.assign(reply.body.data,{desktop:0,extra:sample});
    return reply;
  };
  const result = await b.local('run',desktop);
  assert.equal(result.status,200);
  assert.equal(result.body.data.remote.desktop,0);
  assert.doesNotMatch(JSON.stringify(result),/private-fixture|extra/);
});
