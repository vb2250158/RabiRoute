import { randomUUID } from 'node:crypto';
import { requireLocalBatch } from './codex-batch.mjs';
import { modelTransferConnection } from './model-service-transfer-operations.mjs';

const denied = 'MODEL_SERVICE_ACCESS_DENIED';
const consent = 'MODEL_SERVICE_SYNC_CONSENT_REQUIRED';
const unavailable = 'MODEL_SERVICE_SYNC_UNAVAILABLE';
const uncertain = 'MODEL_SERVICE_SYNC_UNCERTAIN';
const invalid = 'MODEL_SERVICE_LLM_INPUT_INVALID';
const upgrade = 'MODEL_SERVICE_TRANSFER_UPGRADE_REQUIRED';
const statuses = new Map([[denied,403],[consent,409],[unavailable,503],[uncertain,409],[invalid,400]]);
statuses.set('MODEL_SERVICE_MANAGER_CHANGED',409);
statuses.set(upgrade,409);
const base = '/api/model-services/codex-sync/';
const empty = {type:'object',additionalProperties:false};
const text = {type:'string',minLength:1};
const generation = 'x-rabiroute-expected-application-generation-id';
const manager = 'x-rabiroute-expected-manager-instance-id';
const expected = {type:'object',required:[generation,manager],properties:{[generation]:text,[manager]:text}};
const json = {mediaType:'application/json',schema:{type:'object'}};
const headers = {'cache-control':'no-store'};
const list = {type:'array',maxItems:128,items:{type:'object'}};
const deviceId = {type:'string',pattern:'^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$'};
const ticket = {type:'string',pattern:'^[a-f0-9-]{36}$',writeOnly:true};
const packet = {type:'object',writeOnly:true};
const route = (id, title, path, method, schema, exposure, invoke) => ({
  discovery:{title,category:{id:'model-services',title:'模型服务'},provider:'voice-assistant'},
  contract:{
    operationId:'manager.model-services.'+id, contractVersion:'1.0.0',method,pathTemplate:path,
    exposure,transport:'http',description:title,
    request:{
      path:empty,query:empty,deadlineMs:120_000,headers:schema && exposure==='public' ? expected : {type:'object'},
      body:schema ? {kind:'json',maxBytes:8_388_608,schema} : {kind:'none'},
    },
    responses:{200:json,400:json,403:json,409:json,503:json},
    effects:{mode:schema?'native-model-service-transfer':'read',description:title},
    recovery:{strategy:'read-back',description:'Read back the account list and last results before starting a new exchange.'},
    validators:[{id:'codex-sync-access',description:'Check the local Manager or the authenticated device and its single-use consent.'}],
  },
  async handler(input) {
    try { return {status:200,headers,body:{code:0,data:await invoke(input)}}; }
    catch (error) {
      const message = statuses.has(error?.message) ? error.message : unavailable;
      return {status:statuses.get(message),headers,body:{code:-1,message}};
    }
  },
});

export function codexHistoryOperations(owner, run, identity, allowed) {
  const properties = {mode:{enum:['merge','clear']}, rows:list,
    ids:{type:'array',maxItems:128,items:{type:'string',pattern:'^[a-f0-9]{64}$'}}};
  return [false,true].map(write => route(
    'codex-pelican-history.'+(write?'save':'read'), write?'合并或清除本机鹈鹕结果':'读取本机鹈鹕结果',
    '/api/model-services/codex-pelican-history', write?'POST':'GET',
    write && {...empty,properties,required:['mode','rows']}, 'public',
    input => run(async () => {
      const authorize = () => {
        input.signal?.throwIfAborted();
        if (!allowed(input.request)) throw Error(denied);
        if (!write) return;
        requireLocalBatch(input.request);
        const h = input.request.headers;
        if (!identity?.applicationGenerationId || !identity.managerInstanceId ||
            h[generation] !== identity.applicationGenerationId || h[manager] !== identity.managerInstanceId) throw Error(denied);
      };
      authorize();
      if (write && input.body.mode === 'clear' && (input.body.rows.length || !input.body.ids?.length)) throw Error(invalid);
      const data = await owner.codexPelicanHistory(write ? input.body : undefined, authorize);
      authorize();
      return {...data,identity:{applicationGenerationId:identity.applicationGenerationId,managerInstanceId:identity.managerInstanceId}};
    })));
}

// Never forward a peer object to the browser. Access grants and private notes
// travel only in request bodies over the native same-owner account tunnel.
function summary(input, includeDesktop, { receipt = false } = {}) {
  const keys = ['live','unavailable','invalid','empty','added','updated','skipped','notes','results','confirmed','conflicts'];
  if (includeDesktop) keys.push('desktop');
  return Object.fromEntries(keys.map(key => {
    const count = input?.[key];
    if (Number.isSafeInteger(count) && count >= 0) return [key,count];
    // Local owners contribute partial counts. The peer sends the entire summary
    // after both merges, so a missing count cannot be reported as a known zero.
    if (receipt) throw Error(uncertain);
    return [key,0];
  }));
}

export function codexSyncOperations(owner, run, identity, ports, allowed) {
  const connection = modelTransferConnection(identity, ports, allowed, base, statuses);
  let permit, current;
  async function exchange(action, input, local) {
    if (local) requireLocalBatch(input.request);
    const {device,tunnel,guard,post} = connection(input,local);
    const includeDesktop = input.body.includeDesktop === true;
    const scope = includeDesktop ? {includeDesktop:true} : {};
    const now = Date.now();
    if (current?.until <= now) current = undefined;
    if (permit?.until <= now) permit = undefined;
    if (action === 'cancel') {
      if (permit?.device !== device) throw Error(consent);
      permit = undefined;
      return {cancelled:true};
    }
    if (action === 'allow') {
      if (current) throw Error(unavailable);
      permit = {device,tunnel,includeDesktop,until:now+300_000};
      return {expiresAt:permit.until,...scope};
    }
    const id = action === 'run' ? randomUUID() : input.body.ticket;
    const session = {id,device,tunnel,includeDesktop,until:now+120_000};
    const enter = phase => {
      if (current) throw Error(unavailable);
      current = {...session,phase};
      permit = undefined;
    };
    function check(phase) {
      guard();
      if (!current || current.id !== id || current.tunnel !== tunnel || current.device !== device ||
          current.until <= Date.now() || (phase && current.phase !== phase)) throw Error(consent);
    }
    const verify = () => check();
    const close = () => { if (current?.id === id && current.device === device) current = undefined; };
    // Validate the scope in both directions before preparing either snapshot.
    // Older peers can keep the original exchange but cannot grant a new scope.
    async function agree(step) {
      const reply = await post(step,{ticket:id,...scope}).catch(error => {
        if (includeDesktop && [invalid,'MODEL_SERVICE_TRANSFER_FAILED'].includes(error.message)) throw Error(upgrade);
        throw error;
      });
      if (reply?.accepted !== true) throw Error(denied);
      if (includeDesktop && reply.includeDesktop !== true) throw Error(upgrade);
      if (!includeDesktop && reply.includeDesktop === true) throw Error(consent);
    }
    if (action === 'run') {
      enter('claim');
      const task = current;
      task.origin = guard;
      try {
        await agree('begin');
        check('offered');
        const snapshot = await owner.codexSyncSnapshot(verify,task.includeDesktop);
        check('offered');
        task.phase = 'merging';
        const accepted = await owner.codexSyncAccept(task.incoming,verify,snapshot,task.includeDesktop);
        task.allowed = accepted.allowed;
        task.counts = {...snapshot.stats,...accepted.counts};
        const {rows} = await owner.codexSyncRecords(task.allowed,undefined,verify);
        task.phase = 'finish';
        const remote = await post('apply',{ticket:id,packet:{
          grants:snapshot.grants,depleted:snapshot.depleted,profiles:snapshot.profiles,keys:accepted.keys ?? snapshot.keys,rows,
        }});
        check('done');
        const here = summary(task.counts,task.includeDesktop);
        const there = summary(remote,task.includeDesktop,{receipt:true});
        return {local:here, remote:there, unverified:here.unavailable+there.unavailable,...scope};
      } catch (error) {
        if (['merging','finish','saving','done'].includes(task.phase)) throw Error(uncertain);
        throw error;
      } finally { close(); }
    }
    if (action === 'begin') {
      if (permit?.device !== device || permit.tunnel !== tunnel || permit.includeDesktop !== includeDesktop) throw Error(consent);
      enter('preparing');
      const task = current;
      try {
        // A peer request alone cannot authorize a transfer. Both PCs must
        // have started a matching local operation, bound to this tunnel.
        await agree('claim');
        check('preparing');
        const snapshot = await owner.codexSyncSnapshot(verify,task.includeDesktop);
        task.stats = snapshot.stats;
        await post('offer',{ticket:id,packet:{
          grants:snapshot.grants,depleted:snapshot.depleted,profiles:snapshot.profiles,keys:snapshot.keys,
        }});
        check('preparing');
        task.phase = 'apply';
        return {accepted:true,...scope};
      } catch (error) { close(); throw error; }
    }
    check(action);
    const task = current;
    task.origin?.();
    if (action === 'claim') {
      if (task.includeDesktop !== includeDesktop) throw Error(consent);
      task.phase = 'offer';
      return {accepted:true,...scope};
    }
    if (action === 'offer') {
      task.incoming = input.body.packet;
      task.phase = 'offered';
      return {accepted:true};
    }
    task.phase = 'saving';
    const {packet} = input.body;
    if (!Array.isArray(packet?.rows)) throw Error(invalid);
    if (action === 'apply') {
      try {
        const accepted = await owner.codexSyncAccept(packet,verify,undefined,task.includeDesktop);
        const {rows,counts} = await owner.codexSyncRecords(accepted.allowed,packet.rows,verify);
        if (!(await post('finish',{ticket:id,packet:{rows}}))?.accepted) throw Error(uncertain);
        return summary({...task.stats,...accepted.counts,...counts},task.includeDesktop);
      } finally { close(); }
    }
    const guardOrigin = () => { task.origin(); verify(); };
    const {counts} = await owner.codexSyncRecords(task.allowed,packet.rows,guardOrigin);
    guardOrigin();
    task.counts = {...task.counts,...counts};
    task.phase = 'done';
    return {accepted:true};
  }

  const includeDesktop = {type:'boolean'};
  return [
    ['allow','允许本次 Codex 同步',{deviceId,includeDesktop},true],
    ['cancel','取消本次 Codex 同步授权',{deviceId},true],
    ['run','双向同步 Codex 账号清单、可用授权和测试记录',{deviceId,includeDesktop},true],
    ['begin','核对同步设备',{ticket,includeDesktop}],
    ['claim','核对本次同步请求',{ticket,includeDesktop}],
    ['offer','接收账号清单和已验证的授权',{ticket,packet}],
    ['apply','合并账号和测试记录',{ticket,packet}],
    ['finish','接收合并后的测试记录',{ticket,packet}],
  ].map(([action,title,properties,local]) => route('codex-sync.'+action,title,base+action,'POST',
    {...empty,properties,required:Object.keys(properties).filter(key => key !== 'includeDesktop')},local?'public':'internal',
    input => run(() => exchange(action,input,local))));
}
