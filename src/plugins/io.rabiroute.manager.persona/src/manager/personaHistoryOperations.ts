import { apiDigest, type ApiOperationContract, type ApiOperationDefinition, type ApiOperationInput, type ApiOperationResult, type ApiResponseContract } from '@rabiroute/host-api/manager/apiOperationContract';
import { createPersonaChatHistoryOwner, type PersonaChatHistoryContext } from './personaChatHistoryRoutes.js';
import { createPersonaVoiceTranscriptOwner, type PersonaVoiceTranscriptRouteContext } from './personaVoiceTranscriptRoutes.js';
import { createMessageEndpointHistoryOwner, type MessageEndpointHistoryContext } from './messageEndpointHistoryRoutes.js';
import { createPersonaConversationSituationOwner } from './personaConversationSituationOwner.js';
import { chatHistoryCategory, type ChatHistoryCategory } from '@rabiroute/host-api/shared/personaHistoryChannels';
import { ManagerReadWorkerError } from '@rabiroute/host-api/manager/managerReadWorkerPool';
import { errorResponsePresentation } from '@rabiroute/host-api/shared/errorPresentation';
import { recordMessageHistoryResponseTrace } from '@rabiroute/host-api/manager/messageHistorySearchTelemetry';

export type PersonaHistoryContext = PersonaChatHistoryContext & PersonaVoiceTranscriptRouteContext & {queryHistory:MessageEndpointHistoryContext['queryHistory']};
const object={type:'object'},none={kind:'none' as const,allowIgnoredBody:true},str={type:'string'},array=(items:unknown=true)=>({type:'array',items});
const json=(data:unknown):ApiResponseContract=>({mediaType:'application/json; charset=utf-8',schema:{type:'object',required:['code','data'],properties:{code:{const:0},data}}});
const failure:ApiResponseContract={mediaType:'application/json; charset=utf-8',schema:{type:'object',required:['code'],properties:{code:{const:-1},message:str,errorCode:str,error:str,requestId:str,repair:str,retryable:{type:'boolean'},uncertain:{const:true}}}};
const failures=Object.fromEntries([400,403,404,409,413,503,504].map(status=>[String(status),failure]));
const taskOwner={type:'object',required:['kind','provider','agentId'],additionalProperties:false,properties:{kind:{enum:['local','instance','device','service']},provider:str,agentId:str,nodeId:str,nodeName:str}};
const reply={type:'object',required:['id','receivedAt','sessionId','text'],properties:{historyCursor:{type:'number'},historyEndCursor:{type:'number'},textTruncated:{type:'boolean'},id:str,receivedAt:str,sessionId:str,text:str,kind:str,turnId:str,deliveryId:str,deliveryStatus:str,targetSessionId:str,targetSessionTitle:str,targetTaskUrl:str,sessionTitle:str,taskUrl:str,sourceTaskOwner:taskOwner,targetTaskOwner:taskOwner}};
const chat=json({type:'object',required:['entries','nextCursor'],properties:{entries:array(reply),nextCursor:{type:['number','null']},newerCursor:{type:['number','null']},invalidRecords:{type:'number'}}});
const aiui=json({type:'object',required:['receipt'],properties:{receipt:{type:'object',required:['state','turnId','recordIds','deduplicated'],properties:{state:{const:'committed'},turnId:str,recordIds:array(str),deduplicated:{type:'boolean'}}}}});
const voice=json({type:'object',required:['identityPath','conversationPath','matchedCount','items','summary'],properties:{identityPath:{const:'voice/voice-identities.jsonl'},conversationPath:{const:'conversation/current.jsonl'},matchedCount:{type:'number'},items:array({type:'object',required:['record','personaClassification','evidence','segmentViews'],properties:{record:object,personaClassification:str,evidence:array(),segmentViews:array()}}),summary:{type:'object',required:['recordCount','mixedRecordCount','segmentCount','recordingDurationSeconds','speakerDurationSeconds','classifiedSpeakerDurationSeconds','coverageRate','byClassification','unresolvedVoiceprints'],properties:{recordCount:{type:'number'},mixedRecordCount:{type:'number'},segmentCount:{type:'number'},recordingDurationSeconds:{type:'number'},speakerDurationSeconds:{type:'number'},classifiedSpeakerDurationSeconds:{type:'number'},coverageRate:{type:'number'},byClassification:object,unresolvedVoiceprints:array()}}}});
const situation={type:'object',required:['schemaVersion','id','createdAt','routeId','routeKind','messageIds','speaker','addressing','topic','evidence','decisions'],properties:{schemaVersion:{const:1},id:str,createdAt:str,routeId:str,routeKind:str,messageIds:array(str),speaker:object,addressing:object,topic:object,evidence:object,decisions:object}};
const history:ApiResponseContract={mediaType:'application/json; charset=utf-8',schema:{type:'object',required:['code','requestId','data'],properties:{code:{const:0},requestId:str,data:{type:'object',required:['entries','count','coverage'],properties:{entries:array(object),count:{type:'number'},coverage:{type:'object',required:['roleId','recordScope','resultMode','completenessUnknown','paginationSupported','limit','maxChars','limitReducesArchiveScan'],properties:{roleId:str,recordScope:{const:'saved_role_messages'},resultMode:{const:'latest_matches'},completenessUnknown:{const:true},paginationSupported:{const:false},limit:{type:'number'},maxChars:{type:'number'},limitReducesArchiveScan:{const:false}}}}}}}};

function fail(error:unknown,kind:string):ApiOperationResult {
  const cause=error as {statusCode?:number;publicDetails?:Record<string,unknown>;uncertain?:boolean};
  const worker=error instanceof ManagerReadWorkerError;
  const status=cause?.statusCode??(kind==='voice'&&worker?error.code==='busy'?503:error.code==='timeout'?504:400:400);
  const message=error instanceof Error?error.message:String(error);
  const body=kind==='aiui'?{code:-1,errorCode:'AIUI_HISTORY_UNCONFIRMED',...(cause?.uncertain?{uncertain:true}:{})}:errorResponsePresentation({code:-1,message,...cause?.publicDetails,...(cause?.uncertain?{uncertain:true}:{})},status);
  return {status,headers:{'cache-control':'no-store'},body};
}
function trace(input:ApiOperationInput,result:ApiOperationResult):ApiOperationResult {
  const body=result.body as {requestId?:string};if(!body?.requestId)return result;
  const started=performance.now(),bytes=Buffer.byteLength(JSON.stringify(body));
  const cleanup=()=>{input.response.off('finish',done);input.response.off('close',cleanup);};
  const done=()=>{cleanup();recordMessageHistoryResponseTrace(body.requestId!,performance.now()-started,bytes,input.response.statusCode);};
  input.response.once('finish',done);input.response.once('close',cleanup);return result;
}
function define<T>(contract:ApiOperationContract,prepare:(input:Omit<ApiOperationInput,'body'>)=>T,execute:(owner:T,input:ApiOperationInput)=>unknown|Promise<unknown>,kind:string):ApiOperationDefinition {
  const bind=(input:Omit<ApiOperationInput,'body'>)=>{try{const owner=prepare(input);return async(parsed:ApiOperationInput)=>{
    let result:ApiOperationResult;
    try {const data=await execute(owner,parsed);result={status:200,headers:{'cache-control':'no-store'},body:kind==='history'?{code:0,...data as object}:{code:0,data}};}
    catch(error){parsed.signal?.throwIfAborted();result=fail(error,kind);}
    return kind==='history'?trace(parsed,result):result;
  };}catch(error){input.signal?.throwIfAborted();return fail(error,kind);}};
  const taskDirectory = contract.pathTemplate.endsWith('/chat-history/tasks');
  const endpointDirectory = contract.pathTemplate.endsWith('/message-history-conversations');
  const title = taskDirectory ? '角色 Agent 会话与往来任务' : endpointDirectory ? '消息端会话目录'
    : kind === 'chat' ? '角色聊天记录与全文' : kind === 'voice' ? '语音记录' : '角色消息历史';
  return {contract, discovery: { title, summary: title,
    category: {id:'messages.history',title:'消息与聊天记录',parentId:'messages'},
    tags:['会话','聊天记录','消息','全文','任务','往来任务'],
    keywords:['Agent','角色面板','任务回复','系统消息','NapCat','语音'],
    inputSources: [{field:'path.roleId',operationId:'manager.personas.list',resultPath:'/personas',valuePath:'/personaId'}]
  },prepare:bind,handler:async input=>{const handler=bind(input);return typeof handler==='function'?handler(input):handler;}};
}

const historyLabels: Record<ChatHistoryCategory, string> = {
  agent: 'Agent 间投递', panel: '角色面板', replies: '任务回复', aiui: 'AIUI'
};
const chatSearchKinds = ['agent_delivery', 'user_delivery', 'final_reply', 'aiui_user', 'aiui_assistant'];

/** Original ledgers/read workers; exact API and static aliases share the same functional owners. */
export function createPersonaHistoryOperations(context:PersonaHistoryContext):readonly ApiOperationDefinition[] {
  const chats=createPersonaChatHistoryOwner(context),voices=createPersonaVoiceTranscriptOwner(context),situations=createPersonaConversationSituationOwner(context);
  const messages=createMessageEndpointHistoryOwner({roleDirectory:context.roleDir,identity:context.identity,queryHistory:context.queryHistory});
  const base=(id:string,method:ApiOperationContract['method'],prefix:string,suffix:string,body:ApiOperationContract['request']['body'],response:ApiResponseContract,kind:string):ApiOperationContract=>({
    operationId:'manager.personas.history.'+id+(prefix==='/roles' ? '.alias':''),
    ...(id === 'messages.timeline' && prefix === '/api/roles' ? { searchable: { scope: 'messages', legend: '消息端与角色会话消息 / saved endpoint and role history messages', kinds: ['*'] } } : {}),
    ...(id === 'situations.list' && prefix === '/api/roles' ? { searchable: { scope: 'scenarios', legend: '会话情景 / saved conversation situations', kinds: ['situation'] } } : {}),
    ...(kind==='aiui'?{}:{aliases:[(kind==='history'?'persona':prefix==='/roles'?'knowledge-alias':'knowledge')+':'+method+':'+prefix+'/:roleId/'+suffix]}),
    contractVersion:'1.0.0',method,pathTemplate:prefix+'/:roleId/'+suffix,exposure:'public',transport:'http',description:'Read the original selected persona history, transcripts, bounded message excerpt or conversation situation; explicit AIUI ingestion appends only its native stable-turn ledger.',
    request:{path:{type:'object',required:suffix.includes(':situationId')?['roleId','situationId']:['roleId'],additionalProperties:false,properties:{roleId:{type:'string',minLength:1},...(suffix.includes(':situationId')?{situationId:{type:'string',minLength:1}}:{})}},query:object,headers:object,body},
    responses:{'200':response,...failures},effects:{mode:kind==='aiui'?'native-ledger-append':'read',description:kind==='aiui'?'Append original AIUI user/assistant rows with stable session+turn IDs and conflicting replay detection; never invoke an Agent.':'Read existing native sources; Desktop metadata enriches full IDs/titles and cannot hide recorded messages when unavailable.'},
    recovery:{strategy:'original-history-identity',description:'Keep the original persona directory and Manager generation. AIUI repeats the same session/turn/text and reconciles its receipt. Chat cursors remain exclusive byte offsets. Message history stays a bounded latest-matches excerpt, rejects pagination, carries original requestId and Unix-second/sequence filters, and retains the native worker’s deadline/termination ownership.'},
    validators:[{id:'original-history-owner',description:'Capture the current persona directory and authenticated connection/Manager identity before consuming the body; recheck before disclosure and native AIUI append. No persona, context or feature grant is added.'},{id:'native-history-rules',description:'Keep chat limit/cursor validation, AIUI 128 KiB and original field limits, voice classification filters, situation read window, message excerpt bounds and client budget. Cancellation aborts original worker work; the native pool retains quarantined slots until termination is confirmed.'}]
  });
  const operations:ApiOperationDefinition[]=[];
  for(const prefix of ['/api/roles','/roles']) {
    operations.push(define(base('chat.read','GET',prefix,'chat-history',none,chat,'chat'),input=>chats.prepare(input.request,input.path.roleId,input.signal),(owner,input)=>owner.read(input.url.searchParams.has('cursor')?Number(input.url.searchParams.get('cursor')):undefined,Number(input.url.searchParams.get('limit')??50), {summary:input.url.searchParams.get('summary')==='true',direction:input.url.searchParams.get('direction')==='newer'?'newer':'older',id:input.url.searchParams.get('id')??undefined,category:input.url.searchParams.get('category') as ChatHistoryCategory || undefined,taskKey:input.url.searchParams.get('taskKey')||undefined,recordedMetadata:input.url.searchParams.get('metadata')==='recorded'}),'chat'));
    operations.push(define(base('chat.tasks','GET',prefix,'chat-history/tasks',none,json({type:'object',required:['items','nextCursor','invalidRecords'],properties:{items:array(object),nextCursor:{type:['string','null']},invalidRecords:{type:'number'},partial:{type:'boolean'},projectionIssues:array({type:'object',required:['taskKey','message'],properties:{taskKey:str,message:str}})}}),'chat'),input=>chats.prepare(input.request,input.path.roleId,input.signal),(owner,input)=>owner.tasks({category:input.url.searchParams.get('category') as ChatHistoryCategory||undefined,cursor:input.url.searchParams.get('cursor')||undefined,query:input.url.searchParams.get('query')||undefined,peerOf:input.url.searchParams.get('peerOf')||undefined,recordedMetadata:input.url.searchParams.get('metadata')==='recorded',limit:Number(input.url.searchParams.get('limit')??50)}),'chat'));
    operations.push(define(base('chat.aiui.append','POST',prefix,'chat-history/aiui',{kind:'json',schema:true,maxBytes:131072,allowAnyContentType:true,emptyValue:null},aiui,'aiui'),input=>chats.prepare(input.request,input.path.roleId,input.signal),async(owner,input)=>({receipt:await owner.append(input.body)}),'aiui'));
    operations.push(define(base('voice.read','GET',prefix,'voice-transcripts',none,voice,'voice'),input=>voices.prepare(input.request,input.path.roleId,input.signal),(owner,input)=>owner.read(input.url.searchParams),'voice'));
    for (const detail of [false, true]) {
      const contract = base(detail ? 'situations.detail' : 'situations.list', 'GET', prefix, 'conversation-situations' + (detail ? '/:situationId' : ''), none, json(detail ? situation : array(situation)), 'situation');
      const operation = define(contract, input => situations.prepare(input.request, input.path.roleId, input.signal),
        (owner, input) => owner.read(input.url.searchParams.get('limit'), input.path.situationId), 'situation');
      const searchLanes: NonNullable<ApiOperationDefinition['searchLanes']> = ({ request, roles }) => roles.map(({ roleId }) => ({
        key: roleId, source: 'scenarios', agent: roleId,
        async read({ signal }) {
          const records = await situations.prepare(request, roleId, signal).read('1000');
          if (!Array.isArray(records)) throw new Error('CONVERSATION_SITUATIONS_UNAVAILABLE');
          const gaps: { code: string; message: string }[] = [];
          const items = records.flatMap(record => {
            if (!Number.isFinite(Date.parse(record.createdAt)) || !Array.isArray(record.topic.projectCandidates)
                || typeof record.decisions.reason !== 'string') {
              gaps.push({ code: 'SITUATION_HISTORY_INVALID_RECORD', message: 'A saved situation lacks searchable metadata.' });
              return [];
            }
            const projects = record.topic.projectCandidates.map(project => project?.projectId).filter(Boolean);
            const label = ['会话情景', ...projects].join(' · ');
            const excerpt = record.decisions.reason;
            const detailUrl = '/api/roles/' + encodeURIComponent(roleId) + '/conversation-situations/' + encodeURIComponent(record.id) + '?limit=1000';
            return [{ source: 'scenarios', kind: 'situation', agent: roleId, label, excerpt, detailUrl,
              origin: { agent: roleId, recordId: record.id }, handle: { detailUrl, operationId: 'manager.personas.history.situations.detail' },
              searchText: [label, excerpt, record.id, record.conversationId, record.routeId, record.routeKind, ...record.messageIds, JSON.stringify(record.speaker), JSON.stringify(record.topic)].join(' '),
              evidence: { observedAt: record.createdAt } }];
          });
          if (records.length === 1000) gaps.push({ code: 'SITUATION_HISTORY_BOUNDED', message: 'Only the retained situation read window was searched.' });
          return { items, version: apiDigest(items), complete: gaps.length === 0, gaps };
        }
      }));
      operations.push(contract.searchable ? { ...operation, searchLanes } : operation);
    }
  }
  operations.push(define(base('messages.search','GET','/api/roles','message-endpoint-history',none,history,'history'),input=>messages.prepare(input.request,input.path.roleId,input.signal),(owner,input)=>owner.read(input.url.searchParams),'history'));
  const timeline: ApiResponseContract = { mediaType: 'application/json; charset=utf-8', schema: {
    type: 'object', required: ['code','requestId','data'], properties: { code: {const:0}, requestId: str,
      data: { type:'object', required:['entries','count','coverage','nextCursor'], properties: {
        entries:array(object), count:{type:'number'}, nextCursor:{type:['string','null']}, adapters:array(str),conversations:array(object),nextConversationCursor:{type:['string','null']},
        coverage:{type:'object',properties:{resultMode:{const:'channel_timeline'},paginationSupported:{const:true},indexCoverage:{enum:['complete','partial']}}}
      }
    }
  }}};
  const messageTimeline = define(base('messages.timeline','GET','/api/roles','message-endpoint-timeline',none,timeline,'history'),input=>messages.prepare(input.request,input.path.roleId,input.signal),(owner,input)=>owner.read(input.url.searchParams,true),'history');
  const searchChat: NonNullable<ApiOperationDefinition['searchLanes']> = ({ request, roles }) => roles.map(({ roleId }) => ({
    key: roleId, source: 'messages', agent: roleId,
    async read({ query, signal }) {
      if (query.adapter || (query.kinds.length && !query.kinds.some(kind => chatSearchKinds.includes(kind)))) {
        return { items: [], version: 'filtered', complete: true };
      }
      const owner = chats.prepare(request, roleId, signal);
      const identifier = /^[a-z0-9][a-z0-9:._-]{7,299}$/i.test(query.q) ? query.q : undefined;
      const page = await owner.read(undefined, 100, { recordedMetadata: true, includeOffsets: true });
      const exact = identifier ? await owner.read(undefined, 100, { recordedMetadata: true, lookupId: identifier }) : undefined;
      const entries = [...new Map([...(exact?.entries ?? []), ...page.entries].map(entry => [entry.id, entry])).values()];
      const gaps: { code: string; message: string }[] = [];
      const items = entries.flatMap(entry => {
        if (!Number.isSafeInteger(entry.historyCursor) || !Number.isFinite(Date.parse(entry.receivedAt))) {
          gaps.push({ code: 'ROLE_MESSAGE_HISTORY_INVALID_RECORD', message: 'A role message lacks a valid time or original read cursor.' });
          return [];
        }
        const category = chatHistoryCategory(entry);
        const label = [historyLabels[category], entry.sessionTitle || entry.targetSessionTitle || entry.sourceLabel].filter(Boolean).join(' · ');
        const parameters = new URLSearchParams({ id: entry.id, metadata: 'recorded', direction: 'newer', cursor: String(entry.historyCursor), limit: '1' });
        const detailUrl = '/api/roles/' + encodeURIComponent(roleId) + '/chat-history?' + parameters;
        return [{ source: 'messages', kind: entry.kind ?? 'final_reply', agent: roleId, label, excerpt: entry.text.slice(0, 500),
          origin: { agent: roleId, ledger: 'persona-chat-history', recordId: entry.id, sessionId: entry.sessionId },
          detailUrl, handle: { detailUrl, operationId: 'manager.personas.history.chat.read' },
          searchText: [label, entry.text, entry.id, entry.sourceLabel, entry.sessionId, entry.targetSessionId, entry.sessionTitle,
            entry.targetSessionTitle, entry.deliveryId, ...(entry.deliveryAliases ?? []), entry.turnId, entry.feedbackId, entry.planTitle, entry.planId].join(' '),
          evidence: { observedAt: entry.receivedAt } }];
      });
      if (page.nextCursor !== null || page.entries.some(entry => entry.textTruncated)) {
        gaps.push({ code: 'ROLE_MESSAGE_HISTORY_BOUNDED', message: 'Only the recent role message window was searched.' });
      }
      if (page.invalidRecords || exact?.invalidRecords) gaps.push({ code: 'ROLE_MESSAGE_HISTORY_INVALID_RECORDS', message: 'Some role messages could not be read.' });
      return { items, version: apiDigest(items), complete: gaps.length === 0, gaps };
    }
  }));
  operations.push({ ...messageTimeline, searchLanes: searchChat });
  operations.push(define(base('messages.channels','GET','/api/roles','message-history-channels',none,json({type:'object',required:['adapters','chatCategories','warnings'],properties:{adapters:array(str),chatCategories:array(str),warnings:array(str)}}),'catalog'),input=>chats.prepare(input.request,input.path.roleId,input.signal),owner=>owner.catalog(),'catalog'));
  operations.push(define(base('messages.conversations','GET','/api/roles','message-history-conversations',none,timeline,'history'),input=>messages.prepare(input.request,input.path.roleId,input.signal),(owner,input)=>{
    const query = new URLSearchParams({adapter:input.url.searchParams.get('adapter')||'napcat',includeArchives:'1',includeConversations:'1',catalog:'1'});
    const cursor = input.url.searchParams.get('cursor'); if(cursor) query.set('conversationCursor',cursor);
    return owner.read(query,true);
  },'history'));
  return operations;
}
