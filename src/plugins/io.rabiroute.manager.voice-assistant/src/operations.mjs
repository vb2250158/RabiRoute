import { codexBatchOperation, requireLocalBatch as requireDirectModelRequest } from './codex-batch.mjs';
import { codexProxyStatuses } from './codex-authorization.mjs';
import { codexBatchJobOperations } from './codex-batch-jobs.mjs';
import {mobileAsrAudioLimit,mobileAsrDurationMs} from './mobile-asr-stream.mjs';
import {mobileTtsAudioLimit,mobileTtsTextLimit} from './mobile-tts.mjs';
import {localModelSettingsRequestAllowed} from '@rabiroute/host-api/manager/speechModelSettingsAccess';
import {subscriptionLoginOperations} from './subscription-login-operations.mjs';
import {codexSubscriptionAccountOperations} from './codex-subscription-account-operations.mjs';
import {mobileModelTransferOperations} from './mobile-model-transfer.mjs';
import {modelServiceTransferOperations} from './model-service-transfer-operations.mjs';
import {codexHistoryOperations, codexSyncOperations} from './codex-sync-operations.mjs';
import {modelServiceCatalogKinds,modelServiceCatalogLimit} from '../../../../apps/desktop-assistant/src/model-services.mjs';

const object={type:'object'},response={mediaType:'application/json',schema:{type:'object',additionalProperties:true}};
const mobileSessionId={type:'string',minLength:1,maxLength:128};
const mobileTranscribeLimit=2_100_000;
const modelId={type:'string',minLength:1,maxLength:64,pattern:'^[A-Za-z0-9_-]+$'};
const modelKinds=['llm','tts','asr','speaker','image','video','search'];
const modelDiscovery={category:{id:'model-services',title:'模型服务'},provider:'voice-assistant'};
const modelHeaders={'cache-control':'no-store'};

async function readBoundedAudio(body, signal) {
  signal?.throwIfAborted();
  if (body instanceof Uint8Array) return body.byteLength <= mobileTranscribeLimit ? body : null;
  const chunks = [];
  let length = 0;
  const abort = () => body.destroy(signal.reason);
  signal?.addEventListener('abort', abort, { once: true });
  try {
    for await (const chunk of body.iterator({ destroyOnReturn: false })) {
      signal?.throwIfAborted();
      length += chunk.byteLength;
      if (length > mobileTranscribeLimit) return null;
      chunks.push(chunk);
    }
    signal?.throwIfAborted();
    return Buffer.concat(chunks, length);
  } finally {
    signal?.removeEventListener('abort', abort);
  }
}

function modelReplyError(error, fallback) {
  const message=error?.name==='TimeoutError'?'MODEL_SERVICE_TIMEOUT'
    : /^(?:MODEL_SERVICE|ASSISTANT|SPEECH|WEB_SEARCH|ASR_SAMPLE)_[A-Z0-9_]{1,100}$/.test(error?.message) ? error.message : fallback;
  const status=['MODEL_SERVICE_ACCESS_DENIED','MODEL_SERVICE_SHARING_DISABLED'].includes(message) ? 403
    : message==='MODEL_SERVICE_SHARING_UNAVAILABLE' || Object.hasOwn(codexProxyStatuses,message) ? 503 : message==='MODEL_SERVICE_ASR_AUDIO_TOO_LARGE' ? 413 : 409;
  return {status,headers:modelHeaders,body:{code:-1,message}};
}

export function createVoiceAssistantOperations(owner,run,identity,modelSharingForRequest,peerPorts,lifecycle){
  function accessPolicy(input, requiresSharingPort) {
    input.signal?.throwIfAborted();
    if (!localModelSettingsRequestAllowed(input.request)) throw Error('MODEL_SERVICE_ACCESS_DENIED');
    if (requiresSharingPort && !modelSharingForRequest) throw Error('MODEL_SERVICE_SHARING_UNAVAILABLE');
    return modelSharingForRequest?.(input.request) ?? (()=>true);
  }
  function authorizeModel(input, kind, model, requiresSharingPort=true) {
    const allowed=accessPolicy(input, requiresSharingPort);
    let connection;
    const authorize=connectionId=>{
      input.signal?.throwIfAborted();
      // Retain the resolved parent through the final check before returning model output.
      if (kind === 'llm' && connectionId) connection = 'api:' + connectionId;
      if (!allowed(kind, model) || (connection && connection !== model && !allowed(kind, connection)))
        throw Error('MODEL_SERVICE_SHARING_DISABLED');
    };
    authorize();
    return authorize;
  }
  const operations=[['state','GET'],['messages','GET'],['command','POST'],['scan','GET']].map(([action,method])=>({
    discovery:{title:'语音助手 · '+action,category:{id:'voice-assistant',title:'语音助手'},provider:'voice-assistant'},
    contract:{operationId:'manager.voice-assistant.'+action,contractVersion:'1.0.0',method,pathTemplate:'/api/voice-assistant/'+action,exposure:'public',transport:'http',description:'Access the plugin-owned shared assistant session; stopping it never exits Rabi PC.',
      request:{path:object,query:['messages','state'].includes(action)?{...object,properties:{view:{enum:action==='state'?['mobile','voice']:['mobile']}}}:object,headers:object,body:method==='POST'?{kind:'json',schema:{type:'object',required:['action'],properties:{action:{type:'string'}},additionalProperties:true},maxBytes:131072}:{kind:'none'}},responses:{200:response,400:response,409:response,503:response},
      effects:{mode:method==='GET'?'read':'native-assistant-command',description:'The assistant lifecycle, private settings and context retain their original owner. Tools keep their own receipts.'},recovery:{strategy:'original-session-readback',description:'Read state and messages using the original session and request ID. Never replay a tool after an unknown result.'},validators:[{id:'current-assistant-owner',description:'Current plugin activation and original Manager identity must remain current.'}]},
    async handler(input){try{return await run(async()=>({status:200,headers:{'cache-control':'no-store'},body:{code:0,data:await(action==='command'?owner.command(input.body):action==='scan'?owner.agent.operations.scan():action==='messages'?owner.messages(input.query?.view):owner.state(input.query?.view))}}))}catch(error){return {status:409,body:{code:-1,message:error.message}}}}
  }));
  for (const method of ['GET','POST']) {
    const write=method==='POST';
    operations.push({
      discovery:{title:write?'保存 API 模型服务':'读取 API 模型服务',category:{id:'model-services',title:'模型服务'},provider:'voice-assistant'},
      contract:{operationId:'manager.model-services.api-models.'+(write?'save':'read'),contractVersion:'1.0.0',method,
        pathTemplate:'/api/model-services/api-models',exposure:'public',transport:'http',
        description:'Manage named API connections and their write-only credentials on this Manager.',
        request:{path:object,query:write?object:{...object,properties:{view:{enum:['configured','subscriptions','workbench']},
          refreshArk:{type:'string',minLength:1,maxLength:64}}},headers:object,body:write?{kind:'json',maxBytes:1_048_576,schema:{type:'object',required:['kind','name','provider'],properties:{
          id:{type:'string',maxLength:64},kind:{enum:['provider','llm','asr','tts','search','speaker','image','video']},name:{type:'string',minLength:1,maxLength:128},provider:{type:'string',maxLength:40},
          arkApiKey:{type:'string',maxLength:8192,writeOnly:true},useSharedArkKey:{type:'boolean'},
          models:{type:'array',maxItems:modelServiceCatalogLimit,items:{type:'object',required:['kind','model'],additionalProperties:false,properties:{
            kind:{enum:modelServiceCatalogKinds},model:{type:'string',minLength:1,maxLength:256},modelLabel:{type:'string',maxLength:256}
          }}},
          endpoint:{type:'string',maxLength:2048},model:{type:'string',maxLength:256},resourceId:{type:'string',maxLength:256},voice:{type:'string',maxLength:256},recognitionMode:{type:'string',maxLength:30},apiKey:{type:'string',maxLength:8192,writeOnly:true}
        },additionalProperties:false}}:{kind:'none'}},
        responses:{200:response,400:response,403:response,409:response},
        effects:{mode:write?'native-model-service-save':'read',description:'The local configuration owner validates the endpoint and stores credentials encrypted; responses never include keys.'},
        recovery:{strategy:'read-back',description:'Reload the API model list from the same Manager before retrying an unconfirmed save.'},
        validators:[{id:'model-service-connection',description:'Authenticated connection, current Manager identity, supported protocol and exact credential destination.'}]},
      async handler(input){
        const headers={'cache-control':'no-store'};
        const guard=()=>{
          input.signal?.throwIfAborted();
          if(!localModelSettingsRequestAllowed(input.request))throw Error('MODEL_SERVICE_ACCESS_DENIED');
          if(write&&(input.request.headers['x-rabiroute-expected-application-generation-id']!==identity?.applicationGenerationId
            ||input.request.headers['x-rabiroute-expected-manager-instance-id']!==identity?.managerInstanceId))throw Error('MODEL_SERVICE_MANAGER_CHANGED');
        };
        try { return await run(async()=>{
          guard();
          const data=write?await owner.saveModelService(input.body,guard):await owner.modelServices(input.query?.view,input.query?.refreshArk);
          return {status:200,headers,body:{code:0,data}};
        }); }
        catch(error){
          const message=/^(?:MODEL_SERVICE|ASSISTANT|SPEECH)_[A-Z0-9_]{1,100}$/.test(error?.message)?error.message:'MODEL_SERVICE_OPERATION_FAILED';
          return {status:message==='MODEL_SERVICE_ACCESS_DENIED'?403:409,headers,body:{code:-1,message}};
        }
      },
    });
  }
  operations.push(...subscriptionLoginOperations(owner,run,identity,input=>accessPolicy(input,false)));
  operations.push(...codexSubscriptionAccountOperations(owner,run,identity,input=>accessPolicy(input,false)));
  operations.push(...codexHistoryOperations(owner,run,identity,localModelSettingsRequestAllowed));
  if (peerPorts) operations.push(
    ...codexSyncOperations(owner,run,identity,peerPorts,localModelSettingsRequestAllowed),
    ...modelServiceTransferOperations(owner, run, identity, peerPorts, modelSharingForRequest, localModelSettingsRequestAllowed),
    ...mobileModelTransferOperations(owner, run, identity, peerPorts, modelSharingForRequest),
  );
  operations.push({
    discovery:{...modelDiscovery,title:'读取 Codex API 订阅额度',keywords:['Codex','额度','usage','quota']},
    contract:{operationId:'manager.model-services.codex-subscription-quota.read',contractVersion:'1.0.0',method:'GET',
      pathTemplate:'/api/model-services/codex-subscription-quota',exposure:'public',transport:'http',
      description:'Read remaining usage and reset windows for the imported Codex subscription accounts.',
      request:{path:object,query:{...object,properties:{view:{enum:['preview']}}},headers:object,body:{kind:'none'}},
      responses:{200:response,403:response,409:response,503:response},
      effects:{mode:'read',description:'Reads subscription usage without running a model or returning credentials.'},
      recovery:{strategy:'repeatable-read',description:'Retry the quota read for the current subscription accounts.'},validators:[]},
    async handler(input) {
      try {
        return await run(async()=>{
          accessPolicy(input,false);
          const data=await owner.codexSubscriptionQuota(input.signal,input.query?.view==='preview');
          accessPolicy(input,false);
          return {status:200,headers:modelHeaders,body:{code:0,data}};
        });
      } catch(error) {
        if(input.signal?.aborted)throw error;
        return modelReplyError(error,'MODEL_SERVICE_CODEX_QUOTA_UNAVAILABLE');
      }
    }
  });
  operations.push({
    discovery:{...modelDiscovery,title:'设置媒体服务额度查询凭据',keywords:['余额','额度','AutoDL','火山引擎']},
    contract:{operationId:'manager.model-services.provider-quota.credentials.save',contractVersion:'1.0.0',method:'POST',
      pathTemplate:'/api/model-services/provider-quota/credentials',exposure:'public',transport:'http',
      description:'Save or clear separate encrypted AutoDL or Volcengine quota credentials on this computer.',
      request:{path:object,query:object,headers:object,body:{kind:'json',maxBytes:32768,schema:{
        type:'object',required:['provider','connectionId'],additionalProperties:false,properties:{
          provider:{enum:['autodl-comfyui','volcengine']},connectionId:modelId,clear:{type:'boolean'},
          token:{type:'string',maxLength:8192,writeOnly:true},accessKeyId:{type:'string',maxLength:8192,writeOnly:true},
          secretAccessKey:{type:'string',maxLength:8192,writeOnly:true},project:{type:'string',maxLength:128,writeOnly:true}
        }}}},
      responses:{200:response,400:response,403:response,409:response},
      effects:{mode:'native-model-service-save',description:'Changes quota credentials only. Model invocation keys are unchanged.'},
      recovery:{strategy:'read-back',description:'Read the quota preview for the same connection before retrying.'},
      validators:[{id:'media-quota-settings',description:'Direct local request, current Manager identity and configured media service.'}]},
    async handler(input) {
      const guard=()=>{
        accessPolicy(input,false);
        requireDirectModelRequest(input.request);
        if (!identity?.applicationGenerationId || !identity?.managerInstanceId ||
            input.request.headers['x-rabiroute-expected-application-generation-id']!==identity.applicationGenerationId ||
            input.request.headers['x-rabiroute-expected-manager-instance-id']!==identity.managerInstanceId)
          throw Error('MODEL_SERVICE_MANAGER_CHANGED');
      };
      try {
        return await run(async()=>{
          guard();
          const data=await owner.saveMediaQuotaCredentials(input.body,guard);
          return {status:200,headers:modelHeaders,body:{code:0,data}};
        });
      } catch(error) {
        if(input.signal?.aborted)throw error;
        return modelReplyError(error,'MODEL_SERVICE_QUOTA_CREDENTIAL_SAVE_FAILED');
      }
    }
  });
  operations.push({
    discovery:{...modelDiscovery,title:'读取模型服务额度',keywords:['积分','额度','usage','quota']},
    contract:{operationId:'manager.model-services.provider-quota.read',contractVersion:'1.0.0',method:'GET',
      pathTemplate:'/api/model-services/provider-quota',exposure:'public',transport:'http',
      description:'Read live remaining quota for a configured model service or subscription account.',
      request:{path:object,query:{...object,required:['provider'],properties:{
        provider:{enum:['peer-proxy','opencode-go','workbuddy-http','grok-subscription','autodl-comfyui','volcengine']},connectionId:modelId,view:{enum:['preview']}
      }},headers:object,body:{kind:'none'}},
      responses:{200:response,403:response,409:response},
      effects:{mode:'read',description:'Reads upstream usage without calling a model or returning credentials.'},
      recovery:{strategy:'repeatable-read',description:'Retry the quota read for the same configured provider.'},validators:[]},
    async handler(input) {
      try {
        return await run(async()=>{
          accessPolicy(input,false);
          const authorize = (kind, id) => authorizeModel(input,kind,id);
          if(input.query?.provider==='peer-proxy') {
            requireDirectModelRequest(input.request);
            const data=input.query.view==='preview' ? {accounts:[]} : await owner.peerProxyQuota(input.query.connectionId,input.signal,peerPorts,authorize);
            accessPolicy(input,false);
            return {status:200,headers:modelHeaders,body:{code:0,data}};
          }
          const data=await owner.modelProviderQuota(input.query?.provider,input.query?.connectionId,input.signal,input.query?.view==='preview',authorize);
          accessPolicy(input,false);
          if(data.canConfigure) {
            try { requireDirectModelRequest(input.request); }
            catch { return {status:200,headers:modelHeaders,body:{code:0,data:{...data,canConfigure:false}}}; }
          }
          return {status:200,headers:modelHeaders,body:{code:0,data}};
        });
      } catch(error) {
        if(input.signal?.aborted)throw error;
        return modelReplyError(error,'MODEL_SERVICE_PROVIDER_QUOTA_UNAVAILABLE');
      }
    }
  });
  operations.push({
    discovery:{title:'列出可用模型',category:{id:'model-services',title:'模型服务'},provider:'voice-assistant'},
    contract:{operationId:'manager.model-services.models.read',contractVersion:'1.0.0',method:'GET',
      pathTemplate:'/api/model-services/models',exposure:'public',transport:'http',
      description:'List selectable model IDs from the selected group for a common model capability.',
      request:{path:object,query:{...object,required:['kind','group'],properties:{
        kind:{enum:['llm','search','asr','tts','backgroundAsr']},group:{type:'string',minLength:1,maxLength:205}
      },additionalProperties:false},headers:object,body:{kind:'none'}},
      responses:{200:response,403:response,409:response},
      effects:{mode:'read',description:'Read model labels, public references and availability without returning credentials.'},
      recovery:{strategy:'repeatable-read',description:'Read again when the selected group or computer changes.'},
      validators:[{id:'model-service-connection',description:'Verify the requesting connection and route the lookup through the current model owner.'}]},
    async handler(input) {
      const headers={'cache-control':'no-store'};
      if(!localModelSettingsRequestAllowed(input.request))return {status:403,headers,body:{code:-1,message:'MODEL_SERVICE_ACCESS_DENIED'}};
      try {
        return await run(async()=>({status:200,headers,body:{code:0,data:await owner.modelOptions(input.query.kind,input.query.group)}}));
      } catch(error) {
        const message=error?.message==='MODEL_SERVICE_NOT_FOUND'?error.message:'MODEL_SERVICE_OPERATION_FAILED';
        return {status:409,headers,body:{code:-1,message}};
      }
    }
  });
  operations.push({
    discovery:{...modelDiscovery,title:'列出此电脑共享的 API 模型'},
    contract:{operationId:'manager.model-services.shared.read',contractVersion:'1.0.0',method:'GET',pathTemplate:'/api/model-services/shared',exposure:'public',transport:'http',
      description:'List model connections permitted by this Manager sharing settings. Connection endpoints and credentials do not leave the source computer.',
      request:{path:object,query:{...object,required:['kind'],properties:{kind:{enum:modelKinds}},additionalProperties:false},headers:object,body:{kind:'none'}},
      responses:{200:response,403:response,409:response,503:response},
      effects:{mode:'read',description:'Read the shared model list and invocation support without spending inference quota.'},
      recovery:{strategy:'repeatable-read',description:'Read again when the selected model category or computer changes.'},
      validators:[{id:'model-sharing-connection',description:'Use the original authenticated connection and the source computer sharing settings.'}]},
    async handler(input) {
      try {
        const data=await run(()=>owner.sharedModelServices(input.query.kind,accessPolicy(input,true)));
        return {status:200,headers:modelHeaders,body:{code:0,data}};
      } catch(error) { return modelReplyError(error,'MODEL_SERVICE_OPERATION_FAILED'); }
    }
  });
  const noQuery={...object,additionalProperties:false};
  const modelJson=(field,maxLength,extra={})=>({kind:'json',maxBytes:262144,schema:{...object,required:['id',field],properties:{id:modelId,...extra,[field]:{type:'string',minLength:1,maxLength}},additionalProperties:false}});
  operations.push(codexBatchOperation(owner,run,authorizeModel,modelReplyError));
  operations.push(...codexBatchJobOperations(owner,run,authorizeModel,modelReplyError,input=>accessPolicy(input,false),lifecycle));
  operations.push({
    discovery:{...modelDiscovery,title:'使用火山方舟专用模型'},
    contract:{operationId:'manager.model-services.invoke-ark',contractVersion:'1.0.0',method:'POST',
      pathTemplate:'/api/model-services/invoke-ark',exposure:'public',transport:'http',
      description:'Invoke a cataloged Ark model on this Manager. Send parameters for inference or the original taskReceipt for a video or 3D status check.',
      request:{path:object,query:noQuery,headers:object,deadlineMs:155000,body:{kind:'json',maxBytes:32*1024*1024,
        schema:{...object,additionalProperties:false,required:['id'],properties:{
          id:modelId,parameters:object,operation:{enum:['translation','embedding','multimodal-embedding','audio','image','video','3d']},
          taskReceipt:{type:'string',minLength:45,maxLength:236}
        }}}},
      responses:{200:response,403:response,409:response,413:response,503:response},
      effects:{mode:'model-service-inference',description:'Use the selected provider quota for a new request. Check an existing task without resubmitting it.'},
      recovery:{strategy:'no-automatic-replay',description:'Never repeat an uncertain submission. Check video and 3D tasks by their original receipt.'},
      validators:[{id:'model-ark-connection',description:'Validate this Manager scope, provider account, model protocol and task binding.'}]},
    async handler(input) {
      const authorize=()=>{
        input.signal?.throwIfAborted();
        if(!localModelSettingsRequestAllowed(input.request))throw Error('MODEL_SERVICE_ACCESS_DENIED');
        if(!modelSharingForRequest)throw Error('MODEL_SERVICE_SHARING_UNAVAILABLE');
        // There is no remote permission for raw media tasks. Do not turn
        // permission to use a chat model into permission to create videos.
        if(modelSharingForRequest(input.request))throw Error('MODEL_SERVICE_SHARING_DISABLED');
        requireDirectModelRequest(input.request);
      };
      try {
        return await run(async()=>{
          authorize();
          const data=await owner.invokeArkModel(input.body,input.signal,authorize);
          authorize();
          return {status:200,headers:modelHeaders,body:{code:0,data}};
        });
      } catch(error) { return modelReplyError(error,'MODEL_SERVICE_OPERATION_FAILED'); }
    },
  });
  const sharedInvocations=[
    {action:'codex-image',kind:'llm',title:'通过本机 Codex 订阅生成图片',description:'Local gpt-image-2 generation or edit. Supply the saved Codex service id, prompt and optional inline reference images.',deadlineMs:310000,
      query:noQuery,id:input=>input.body.id,body:{kind:'json',maxBytes:32*1024*1024,schema:{...object,required:['id','prompt'],additionalProperties:false,properties:{
        id:modelId,prompt:{type:'string',minLength:1,maxLength:32000},size:{enum:['auto','1024x1024','1536x1024','1024x1536']},
        quality:{enum:['auto','low','medium','high']},images:{type:'array',maxItems:3,items:{type:'string',maxLength:11200000}}
      }}},
      async execute(input,authorize){
        requireDirectModelRequest(input.request);
        return owner.generateCodexImage(input.body,input.signal,authorize);
      }},
    {action:'generate-text',kind:'llm',title:'通过共享模型生成文字',description:'Generate text with a saved language model. Codex subscriptions and supported Volcengine Ark models accept reasoningEffort.',deadlineMs:155000,
      query:noQuery,body:modelJson('input',500000,{reasoningEffort:{enum:['none','minimal','low','medium','high','xhigh','max','ultra']}}),id:input=>input.body.id,
      async execute(input,authorize) {
        const {id,input:text,reasoningEffort}=input.body;
        const revision=await owner.chatModelServiceRevision(id);
        authorize();
        return {text:await owner.generateModelServiceText({id,revision,input:text,...(reasoningEffort && {reasoningEffort})},input.signal,authorize)};
      }},
    {action:'search',kind:'search',title:'通过共享搜索服务联网搜索',description:'Run one web query with the saved search service. Accepts only model id and search terms.',deadlineMs:65000,
      query:noQuery,body:modelJson('query',2000),id:input=>input.body.id,
      execute:(input,authorize)=>owner.searchModelService(input.body,input.signal,authorize)},
    {action:'transcribe',kind:'asr',title:'通过共享模型识别语音',description:'Transcribe one WAV using the selected saved speech recognition service.',deadlineMs:71000,
      query:{...noQuery,required:['id'],properties:{id:modelId}},body:{kind:'binary',mediaType:'audio/wav',maxBytes:mobileTranscribeLimit},id:input=>input.query.id,
      async execute(input,authorize) {
        const audio=await readBoundedAudio(input.body,input.signal);
        if (audio===null) throw Error('MODEL_SERVICE_ASR_AUDIO_TOO_LARGE');
        authorize();
        return owner.transcribeModelService({id:input.query.id,audio},input.signal,authorize);
      }},
  ];
  for (const model of sharedInvocations) operations.push({
    discovery:{...modelDiscovery,title:model.title},
    contract:{operationId:'manager.model-services.'+model.action,contractVersion:'1.0.0',method:'POST',pathTemplate:'/api/model-services/'+model.action,exposure:'public',transport:'http',description:model.description,
      request:{path:object,query:model.query,headers:object,deadlineMs:model.deadlineMs,body:model.body},responses:{200:response,403:response,409:response,413:response,503:response},
      effects:{mode:'model-service-inference',description:'Invoke only the saved connection through the source computer, using its configured model and quota.'},
      recovery:{strategy:'no-automatic-replay',description:'Do not repeat inference whose provider result is unknown.'},
      validators:[{id:'model-sharing-connection',description:'Verify the original connection, current saved model, and source computer sharing settings.'}]},
    async handler(input) {
      try {
        return await run(async()=>{
          const authorize=authorizeModel(input,model.kind,'api:'+model.id(input));
          const data=await model.execute(input,authorize);
          authorize();
          return {status:200,headers:modelHeaders,body:{code:0,data}};
        });
      } catch(error) { return modelReplyError(error,'MODEL_SERVICE_OPERATION_FAILED'); }
    }
  });
  operations.push({
    discovery:{title:'查看模型用量',category:{id:'model-services',title:'模型服务'},provider:'voice-assistant'},
    contract:{operationId:'manager.model-services.usage.read',contractVersion:'1.0.0',method:'GET',
      pathTemplate:'/api/model-services/usage',exposure:'public',transport:'http',
      description:'Read count and available measurements for one configured connection or provider device and model.',
      request:{path:object,query:{...object,required:['kind','id'],properties:{
        kind:{enum:['llm','search','asr','tts','speaker','image','video','audio','3d','embedding']},
        id:{type:'string',minLength:1,maxLength:256},deviceId:{type:'string',maxLength:200}
      },additionalProperties:false},headers:object,body:{kind:'none'}},
      responses:{200:response,403:response,409:response},
      effects:{mode:'read',description:'Return aggregated usage numbers without raw prompts, speech records, or account data.'},
      recovery:{strategy:'repeatable-read',description:'Read the same connection or device and model again.'},
      validators:[{id:'model-usage-connection',description:'Verify the requesting connection before reading aggregate measurements.'}]},
    async handler(input) {
      const headers={'cache-control':'no-store'};
      if(!localModelSettingsRequestAllowed(input.request))return {status:403,headers,body:{code:-1,message:'MODEL_SERVICE_ACCESS_DENIED'}};
      try { return await run(async()=>({status:200,headers,body:{code:0,data:await owner.modelUsage(input.query)}})); }
      catch(error){
        const message=error?.message==='MODEL_SERVICE_NOT_FOUND'?error.message:'MODEL_USAGE_UNAVAILABLE';
        return {status:409,headers,body:{code:-1,message}};
      }
    }
  });
  operations.push({
    discovery:{title:'设置语音助手模型',category:{id:'model-services',title:'模型服务'},provider:'voice-assistant'},
    contract:{operationId:'manager.model-services.assistant-selection.save',contractVersion:'1.0.0',method:'POST',
      pathTemplate:'/api/model-services/assistant-selection',exposure:'public',transport:'http',
      description:'Select a model for the current assistant by its model-service ID.',
      request:{path:object,query:object,headers:object,body:{kind:'json',maxBytes:4096,
        schema:{...object,required:['kind','id'],properties:{
          kind:{enum:['llm','search','asr','tts','backgroundAsr']},id:{type:'string',minLength:1,maxLength:1200}
        },additionalProperties:false}}},
      responses:{200:response,403:response,409:response},
      effects:{mode:'native-assistant-command',description:'Update the selected model in the existing assistant profile.'},
      recovery:{strategy:'read-back',description:'Read the current assistant model selection before retrying an unconfirmed update.'},
      validators:[{id:'model-service-binding',description:'Verify connection authority, current assistant ownership, and the model capability.'}]},
    async handler(input) {
      const headers={'cache-control':'no-store'};
      if(!localModelSettingsRequestAllowed(input.request))return {status:403,headers,body:{code:-1,message:'MODEL_SERVICE_ACCESS_DENIED'}};
      try {
        return await run(async()=>({status:200,headers,body:{code:0,data:await owner.command({action:'model-service-select',kind:input.body.kind,id:input.body.id})}}));
      } catch(error) {
        const message=/^(?:MODEL_SERVICE|ASSISTANT)_[A-Z0-9_]{1,100}$/.test(error?.message)?error.message:'MODEL_SERVICE_OPERATION_FAILED';
        return {status:409,headers,body:{code:-1,message}};
      }
    }
  });
  operations.push({
    discovery:{title:'移动端实时语音识别',category:{id:'voice-assistant',title:'语音助手'},provider:'voice-assistant'},
    contract:{operationId:'manager.voice-assistant.mobile-asr',contractVersion:'1.0.0',method:'POST',pathTemplate:'/api/voice-assistant/mobile-asr',exposure:'public',transport:'http',
      description:'Recognize one mobile microphone stream with the active assistant provider. Credentials stay with the Manager owner.',
      request:{path:object,query:{type:'object',required:['sessionId'],properties:{sessionId:mobileSessionId},additionalProperties:false},headers:object,
        body:{kind:'stream',mediaType:'application/octet-stream',maxBytes:mobileAsrAudioLimit,rules:['PCM16 little endian, 16000 Hz, mono']},deadlineMs:mobileAsrDurationMs},
      responses:{200:{mediaType:'application/x-ndjson',stream:{framing:'bytes',maxFrameBytes:128*1024,maxBytes:16*1024*1024,completion:'Provider final frames followed by EOF.',cancellation:'Close the original recognition round and release the provider socket.'}},409:response},
      effects:{mode:'native-assistant-recognition',description:'Send user microphone samples through the explicitly configured assistant recognition provider.'},
      recovery:{strategy:'no-automatic-replay',description:'Open a new recognition stream after a failed transport.'},
      validators:[{id:'current-assistant-owner',description:'The original session and activation must remain current.'}]},
    async handler(input){
      try {
        const stream=await run(()=>owner.openMobileAsr({request:input.body,sessionId:input.query.sessionId,signal:input.signal}));
        return {status:200,headers:{'content-type':'application/x-ndjson','cache-control':'no-store'},stream};
      } catch(error) {
        const message=/^(?:ASSISTANT|MOBILE)_[A-Z_]+$/.test(error?.message)?error.message:'MOBILE_STREAM_ASR_FAILED';
        return {status:409,body:{code:-1,message}};
      }
    },
  });
  operations.push({
    discovery:{title:'移动端整句语音识别',category:{id:'voice-assistant',title:'语音助手'},provider:'voice-assistant'},
    contract:{operationId:'manager.voice-assistant.mobile-transcribe',contractVersion:'1.0.0',method:'POST',pathTemplate:'/api/voice-assistant/mobile-transcribe',exposure:'public',transport:'http',
      description:'Transcribe one WAV with the active assistant settings, or with the host-local recognizer for passive listening and fallback.',
      request:{path:object,query:{...object,required:['sessionId','source'],properties:{sessionId:mobileSessionId,source:{enum:['active','local']}},additionalProperties:false},
        headers:object,body:{kind:'binary',mediaType:'audio/wav',maxBytes:mobileTranscribeLimit}},
      responses:{200:response,409:response,413:response},
      effects:{mode:'native-assistant-recognition',description:'Send audio to the configured recognition provider. Local requests use the current Manager-owned private transcription channel with a verified local worker.'},
      recovery:{strategy:'no-automatic-replay',description:'Start a new utterance after a failed request.'},
      validators:[{id:'current-assistant-owner',description:'The original session and activation must remain current.'}]},
    async handler(input){
      try {
        return await run(async()=>{
          const audio=await readBoundedAudio(input.body,input.signal);
          if(audio===null) return {status:413,body:{code:-1,message:'MOBILE_ASR_AUDIO_TOO_LARGE'}};
          const body=await owner.transcribeMobile({audio,...input.query,signal:input.signal});
          return {status:200,headers:{'cache-control':'no-store'},body};
        });
      } catch(error) {
        const message=/^(?:ASSISTANT|MOBILE)_[A-Z_]+$/.test(error?.message)?error.message:'MOBILE_ASR_FAILED';
        return {status:409,body:{code:-1,message}};
      }
    },
  });
  operations.push({
    discovery:{title:'非本地 IndexTTS2 语音合成',category:{id:'model-services',title:'模型服务'},provider:'voice-assistant'},
    contract:{operationId:'manager.model-services.autodl-speech',contractVersion:'1.0.0',method:'POST',pathTemplate:'/api/model-services/autodl-speech',transport:'http',exposure:'public',description:'Use the selected cloud IndexTTS2 workflow to synthesize WAV.',request:{path:object,query:object,headers:object,deadlineMs:125000,body:{kind:'json',maxBytes:131072,schema:{type:'object',required:['model','workflowId','requestId','parameters'],properties:{model:{type:'string',maxLength:68},workflowId:{enum:['indextts2-v1']},requestId:{type:'string',maxLength:36},resumeOnly:{type:'boolean'},parameters:object},additionalProperties:false}}},responses:{200:{mediaType:'audio/wav',binary:{minBytes:44,maxBytes:mobileTtsAudioLimit}},403:response,409:response},effects:{mode:'model-service-synthesis',description:'Submit explicitly provided text and public audio references to the selected paid service.'},recovery:{strategy:'original-request-id',description:'Reuse the same request and ID to query the original task without resubmitting.'},validators:[{id:'local-model-settings',description:'Requires trusted local access and a configured cloud model.'}]},
    async handler(input){
      try {
        return await run(async()=>{
          const authorize=authorizeModel(input,'tts',input.body.model,false);
          const body=await owner.synthesizeAutodlSpeech(input.body,input.signal,authorize);
          authorize();
          return {status:200,headers:{...modelHeaders,'content-type':'audio/wav'},body};
        });
      } catch(error) { return modelReplyError(error,'MODEL_SERVICE_TTS_FAILED'); }
    }
  });
  operations.push({
    discovery:{title:'使用模型服务生成语音',category:{id:'model-services',title:'模型服务'},provider:'voice-assistant'},
    contract:{operationId:'manager.model-services.synthesize',contractVersion:'1.0.0',method:'POST',pathTemplate:'/api/model-services/synthesize',exposure:'public',transport:'http',
      description:'Generate WAV from one saved speech synthesis service. The Manager owns the model configuration and credentials.',
      request:{path:object,query:{...object,additionalProperties:false},headers:object,deadlineMs:65000,
        body:{kind:'json',maxBytes:131072,schema:{type:'object',required:['id','input'],properties:{id:{type:'string',minLength:1,maxLength:64},input:{type:'string',minLength:1,maxLength:mobileTtsTextLimit}},additionalProperties:false}}},
      responses:{200:{mediaType:'audio/wav',binary:{minBytes:44,maxBytes:mobileTtsAudioLimit}},403:response,409:response},
      effects:{mode:'model-service-synthesis',description:'Invoke the selected saved speech provider, using its configured voice and account quota.'},
      recovery:{strategy:'no-automatic-replay',description:'Do not repeat a synthesis whose provider receipt is unknown.'},
      validators:[{id:'model-service-connection',description:'Local model service access and a current saved synthesis connection are required.'}]},
    async handler(input){
      try {
        return await run(async()=>{
          const authorize=authorizeModel(input,'tts','api:'+input.body.id,false);
          const body=await owner.synthesizeModelService(input.body,input.signal,authorize);
          authorize();
          return {status:200,headers:{...modelHeaders,'content-type':'audio/wav'},body};
        });
      } catch(error) { return modelReplyError(error,'MODEL_SERVICE_TTS_FAILED'); }
    },
  });
  operations.push({
    discovery:{title:'移动端助手语音播报',category:{id:'voice-assistant',title:'语音助手'},provider:'voice-assistant'},
    contract:{operationId:'manager.voice-assistant.mobile-tts',contractVersion:'1.0.0',method:'POST',pathTemplate:'/api/voice-assistant/mobile-tts',exposure:'public',transport:'http',
      description:'Synthesize one canonical segment of a current assistant reply through its saved custom TTS provider. No caller-selected text, voice, endpoint or credentials.',
      request:{path:object,query:{...object,additionalProperties:false},headers:object,deadlineMs:65000,
        body:{kind:'json',maxBytes:131072,schema:{type:'object',required:['sessionId','responseId','input'],properties:{sessionId:mobileSessionId,responseId:mobileSessionId,input:{type:'string',minLength:1,maxLength:mobileTtsTextLimit}},additionalProperties:false}}},
      responses:{200:{mediaType:'audio/wav',binary:{minBytes:44,maxBytes:mobileTtsAudioLimit}},409:response},
      effects:{mode:'native-assistant-synthesis',description:'Use the configured provider quota only for authoritative assistant reply segments; matching requests share the original receipt.'},
      recovery:{strategy:'original-session-segment-readback',description:'Repeat only the same session, assistant row and segment to retrieve the cached result or original failure. Do not re-synthesize unknown provider outcomes.'},
      validators:[{id:'current-assistant-owner',description:'The session, activation, saved configuration and authoritative reply remain current before and after synthesis.'}]},
    async handler(input){
      try{return await run(async()=>({status:200,headers:{'content-type':'audio/wav','cache-control':'no-store'},body:await owner.synthesizeMobile(input.body,input.signal)}));}
      catch(error){const message=/^(?:ASSISTANT|MOBILE|SPEECH)_[A-Z0-9_]+$/.test(error?.message)?error.message:'MOBILE_TTS_FAILED';return{status:409,body:{code:-1,message}};}
    },
  });
  return operations;
}
