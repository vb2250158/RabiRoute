import {randomUUID} from 'node:crypto';

const base = '/api/model-services/transfer/';
const deadlineMs = 120_000;
const deviceId = {type:'string', pattern:'^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$'};
const kind = {enum:['llm','tts','asr','speaker','image','video','search']};
const listKind = {enum:[...kind.enum,'all']};
const id = {type:'string', pattern:'^[a-zA-Z0-9_-]{1,96}$'};
const transfer = {kind, id, ticket:{type:'string', pattern:'^[a-f0-9-]{36}$', writeOnly:true}};
const empty = {type:'object', additionalProperties:false};
const generationHeader = 'x-rabiroute-expected-application-generation-id';
const managerHeader = 'x-rabiroute-expected-manager-instance-id';
const requiredIdentity = {type:'object',required:[generationHeader,managerHeader],
  properties:{[generationHeader]:{type:'string',minLength:1},[managerHeader]:{type:'string',minLength:1}}};
const json = {mediaType:'application/json', schema:{type:'object'}};
const headers = {'cache-control':'no-store'};
const denied = 'MODEL_SERVICE_ACCESS_DENIED';
const unavailable = 'MODEL_SERVICE_TRANSFER_UNAVAILABLE';
const failed = 'MODEL_SERVICE_TRANSFER_FAILED';
const statuses = new Map([
  [denied,403], ['MODEL_SERVICE_SHARING_DISABLED',403], [unavailable,503],
  ['MODEL_SERVICE_TRANSFER_UPGRADE_REQUIRED',409], ['MODEL_SERVICE_MANAGER_CHANGED',409],
  ['MODEL_SERVICE_TRANSFER_CHANGED',409], ['MODEL_SERVICE_TRANSFER_UNCERTAIN',409],
  ['MODEL_SERVICE_SUBSCRIPTION_MANAGEMENT_UNAVAILABLE',503], ['MODEL_SERVICE_LIMIT',409], [failed,409],
]);

// A peer response must never supply credentials, an endpoint or a saved-account object to the browser.
function catalog(rows) {
  if (!Array.isArray(rows)) throw Error(failed);
  return {services:rows.flatMap(row => {
    if (!row || ![row.id,row.name,row.model,row.provider].every(value => typeof value === 'string')) return [];
    const {id,name,model,provider} = row;
    return [{id,name,model,provider,...(kind.enum.includes(row.kind) ? {kind:row.kind} : {})}];
  })};
}

export function modelTransferConnection(identity, ports, settingsAllowed, route = base, errors = statuses) {
  const currentTunnel = () => ports.activePeerRuntime?.accountTunnel?.runtime();

  return function connection(input, local) {
    const {request,signal} = input;
    if (!settingsAllowed(request)) throw Error(denied);
    if (local) {
      const h = request.headers;
      if (h['x-rabilink-internal-hop'] || h['x-rabiroute-peer-proxy'] || h['x-rabiroute-relay-proxy']) throw Error(denied);
      if (!identity.applicationGenerationId || !identity.managerInstanceId ||
          h[generationHeader] !== identity.applicationGenerationId ||
          h[managerHeader] !== identity.managerInstanceId) throw Error('MODEL_SERVICE_MANAGER_CHANGED');
    }
    const tunnel = currentTunnel();
    if (!tunnel || ports.managerReadOnly) throw Error(unavailable);
    const peer = () => {
      const account = ports.rabiLinkHostAccount.relay();
      const principal = account && ports.rabiLinkAgentDevicePrincipal(request,account,identity.applicationGenerationId);
      if (!principal?.deviceOwner || request.headers['x-rabiroute-peer-proxy'] !== '1') throw Error(denied);
      return principal.sourceDeviceId;
    };
    const device = local ? input.body.deviceId : peer();
    const guard = () => {
      signal?.throwIfAborted();
      if (currentTunnel() !== tunnel || ports.managerReadOnly || !settingsAllowed(request) ||
          device === tunnel.identity.deviceId || device.startsWith('glasses-')) throw Error(denied);
      if (!local && peer() !== device) throw Error(denied);
    };
    guard();
    async function post(action, body) {
      guard();
      // Only the native account tunnel. The generic peer proxy also permits HTTP relay fallback.
      const response = await tunnel.fetch(device,'manager',route+action,{
        method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(body), signal,
      }).catch(() => { throw Error(unavailable); });
      const reply = await response.json().catch(() => null);
      guard();
      if (response.status === 404) throw Error('MODEL_SERVICE_TRANSFER_UPGRADE_REQUIRED');
      if (!response.ok || reply?.code !== 0) throw Error(errors.has(reply?.message) ? reply.message : failed);
      return reply.data;
    }
    return {device,tunnel,guard,post};
  };
}

export function modelServiceTransferOperations(owner, run, identity, ports, modelSharingForRequest, settingsAllowed) {
  const pending = new Map();
  const connection = modelTransferConnection(identity, ports, settingsAllowed);
  async function execute(action, input, local) {
    const {kind,id,ticket} = input.body;
    const {device,tunnel,guard,post} = connection(input,local);
    if (action === 'list') return catalog((await post('catalog',{kind}))?.services);
    if (action === 'import') {
      const key = randomUUID();
      const entry = {device,tunnel,kind,id,guard,expires:Date.now()+deadlineMs,phase:'pending'};
      pending.set(key,entry);
      try {
        await post('send',{kind,id,ticket:key});
      } catch (error) {
        // The destination owns the receipt even if the source lost its acknowledgement.
        if (!entry.receipt) throw entry.phase === 'saving' ? Error('MODEL_SERVICE_TRANSFER_UNCERTAIN') : error;
      } finally {
        pending.delete(key);
      }
      guard();
      if (!entry.receipt) throw Error(failed);
      return entry.receipt;
    }
    if (action === 'catalog' || action === 'send') {
      const allowed = modelSharingForRequest?.(input.request);
      if (!allowed) throw Error(denied);
      if (action === 'catalog') {
        const rows = await owner.transferableServices(kind,allowed);
        guard();
        return catalog(rows);
      }
      // Verify a live import at the authenticated origin before opening any credential.
      const selection = {kind,id,ticket};
      if (!(await post('claim',selection))?.accepted) throw Error(denied);
      const payload = await owner.prepareModelTransfer(kind,id,allowed);
      await post('receive',{...selection,payload});
      return {};
    }
    const entry = pending.get(ticket);
    const check = () => {
      guard();
      if (!entry || pending.get(ticket) !== entry || Date.now() >= entry.expires ||
          entry.device !== device || entry.tunnel !== tunnel || entry.kind !== kind || entry.id !== id) throw Error(denied);
      entry.guard();
    };
    check();
    if (action === 'claim' && entry.phase === 'pending') {
      entry.phase = 'claimed';
      return {accepted:true};
    }
    if (action !== 'receive' || entry.phase !== 'claimed') throw Error(denied);
    entry.phase = 'saving';
    try {
      const {imported} = await owner.receiveModelTransfer(kind,id,input.body.payload,check);
      if (!Number.isSafeInteger(imported) || imported < 0) throw Error(failed);
      entry.receipt = {imported};
      return {};
    } catch (error) {
      entry.phase = 'failed';
      throw error;
    }
  }

  return [
    ['list','查看其他电脑可导入的 API 模型',{deviceId,kind:listKind},true],
    ['import','从其他电脑导入 API 模型',{deviceId,kind,id},true],
    ['catalog','列出可转移的模型连接',{kind:listKind}],
    ['send','向发起导入的电脑发送模型连接',transfer],
    ['claim','核对一次性模型导入请求',transfer],
    ['receive','接收已确认的模型连接',{...transfer,payload:{type:'object',writeOnly:true}}],
  ].map(([action,title,properties,local]) => ({
    discovery:{title,summary:title,keywords:['API','模型导入'],category:{id:'model-services',title:'模型服务'},provider:'voice-assistant'},
    contract:{
      operationId:'manager.model-services.transfer.'+action, contractVersion:'1.0.0', method:'POST',
      pathTemplate:base+action, exposure:local?'public':'internal', transport:'http', description:title,
      request:{path:empty,query:empty,headers:local?requiredIdentity:{type:'object'},deadlineMs,
        body:{kind:'json',maxBytes:action==='receive'?2_097_152:1024,
          schema:{...empty,required:Object.keys(properties),properties}}},
      responses:{200:json,400:json,403:json,409:json,503:json},
      effects:{mode:['list','catalog'].includes(action)?'read':'native-model-service-transfer',description:title},
      validators:[{id:'model-transfer-origin',description:'Verify the original Manager and same-account encrypted PC connection.'}],
      recovery:{strategy:'read-back',description:'Check local model settings before retrying any unconfirmed import.'},
    },
    async handler(input) {
      try {
        const data = await run(() => execute(action,input,local));
        return {status:200,headers,body:{code:0,data}};
      } catch (error) {
        const message = statuses.has(error?.message) ? error.message : failed;
        return {status:statuses.get(message),headers,body:{code:-1,message}};
      }
    },
  }));
}
