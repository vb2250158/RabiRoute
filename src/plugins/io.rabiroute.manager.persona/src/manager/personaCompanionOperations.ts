import type { ApiOperationContract,ApiOperationDefinition,ApiOperationInput,ApiOperationResult,ApiResponseContract } from '@rabiroute/host-api/manager/apiOperationContract';
import { errorResponsePresentation } from '@rabiroute/host-api/shared/errorPresentation';
import { companionRecordingFormats,createPersonaCompanionOwner,discoverDesktopCompanionRoles,type PersonaCompanionContext,type PersonaCompanionAction } from './companionActivityRoutes.js';
const str={type:'string'},num={type:'number'},bool={type:'boolean'},nullableNum={type:['number','null']};
const object=(properties:Record<string,unknown>,required:string[]=[])=>({type:'object',properties,required});
const array=(items:unknown)=>({type:'array',items});
const preset=object({id:str,label:str,labelEn:str,reviewSeconds:num,replyAgeSeconds:num,reactionAgeSeconds:num,silenceReviewSeconds:num,guidance:str,activityKind:str,allowAutomaticReplies:bool},['id','label','labelEn','reviewSeconds','replyAgeSeconds','guidance']);
const session=object({id:str,roleId:str,gatewayId:str,presetId:str,title:str,status:{enum:['active','paused','ended']},revision:num,startedAt:num,endedAt:num,lastInteractionAt:num,pauseReason:str,lastObservationAt:nullableNum,positionSeconds:nullableNum,subtitle:str,autoReview:bool,voice:bool,voiceLinked:bool,saveSummary:bool,notes:array(object({at:num,speaker:{enum:['user','assistant']},text:str},['at','speaker','text'])),review:{anyOf:[{type:'null'},object({id:str,status:str,error:str,outcome:str,deliveredAt:num,reactionExpiresAt:num,observation:{type:'object'}},['id','status'])]},error:str,observationOwner:{enum:['desktop','browser']},window:{anyOf:[{type:'null'},object({id:str,title:str,processName:str},['id','title','processName'])]},activityKind:{enum:['play','watch','work','other','uncertain']},version:num},['id','roleId','gatewayId','presetId','title','status','revision','startedAt','lastObservationAt','positionSeconds','subtitle','autoReview','voice','saveSummary','notes','review','error','observationOwner','window','activityKind','version']);
const snapshot=object({presets:array(preset),session:{anyOf:[{type:'null'},session]},resumeIntent:{anyOf:[{type:'null'},object({gatewayId:str,presetId:str,title:str,autoReview:bool,voice:bool,voiceLinked:bool,saveSummary:bool,observationOwner:{const:'desktop'}},['gatewayId','presetId','title','autoReview','voice','saveSummary','observationOwner'])]},observationPolicy:{type:'object'},voiceLinkAvailable:bool,deliveryMode:{enum:['system','voice']},recording:{type:'object'}},['presets','session']);
const json=(data:unknown):ApiResponseContract=>({mediaType:'application/json; charset=utf-8',schema:object({code:{const:0},data},['code','data'])});
const failure:ApiResponseContract={mediaType:'application/json; charset=utf-8',schema:object({code:{const:-1},message:str,uncertain:{const:true}},['code','message'])};
function failed(error:unknown,outcome:'not_started'|'unknown'):ApiOperationResult{const status=(error as {statusCode?:number}).statusCode??400;return {status,mutationOutcome:outcome,headers:{'cache-control':'no-store'},body:errorResponsePresentation({code:-1,message:error instanceof Error?error.message:String(error),...(outcome==='unknown'?{uncertain:true}:{})},status)};}
const inputs:Record<string,Record<string,unknown>>={delivery:{mode:str,gatewayId:str,presetId:str},start:{requestId:str,gatewayId:str,presetId:str,title:str,autoReview:bool,voice:bool,voiceLinked:bool,saveSummary:bool,observationOwner:str},command:{sessionId:str,revision:num,action:str,positionSeconds:num,pauseReason:str,presetId:str,voiceLinked:bool},observation:{sessionId:str,revision:num,observation:{type:'object'}},review:{sessionId:str,revision:num,text:str},reply:{sessionId:str,revision:num,reviewId:str,text:str,state:str,activityKind:str}};
/** Native activity execution remains in CompanionActivity. */

const companionPurposes: Record<string, string> = {
  "snapshot": "查询主动陪伴状态",
  "last": "读取最近陪伴活动",
  "frame": "读取陪伴画面",
  "clip": "下载陪伴录屏片段",
  "recording-review": "回看陪伴连续录制",
  "recording-part": "读取陪伴录制原片",
  "start": "启动陪伴活动",
  "command": "控制陪伴活动",
  "delivery": "设置陪伴投递方式",
  "observation": "提交陪伴观察",
  "review": "提交陪伴评审",
  "reply": "回复陪伴活动"
};

export function createPersonaCompanionOperations(context:PersonaCompanionContext):readonly ApiOperationDefinition[]{
  const owner=createPersonaCompanionOwner(context);
  const desktopDiscovery: ApiOperationDefinition = {
    contract: {
      operationId: "manager.personas.companion.desktop-discovery", contractVersion: "1.0.0",
      method: "GET", pathTemplate: "/api/companion/desktop", exposure: "internal", transport: "http",
      description: "Discover active or recoverable companion capture roles for the local desktop host.",
      request: { path: object({}), query: object({}), headers: object({}), body: { kind: "none" } },
      responses: { 200: json(object({ roleIds: array(str), playbackRoleId: {type:["string","null"]} }, ["roleIds","playbackRoleId"])), 403: failure, 409: failure, 500: failure },
      effects: { mode: "read", description: "Read role IDs only. The role-specific activity remains authoritative." },
      recovery: { strategy: "read-again", description: "Reconcile again when the desktop event stream reconnects." },
      validators: [{ id: "local-desktop", description: "Require the original local Manager connection." }]
    },
    async handler({request,signal}) {
      try {
        const data = await discoverDesktopCompanionRoles(context, request, signal);
        return { status: 200, headers: { "cache-control": "no-store" }, body: { code: 0, data } };
      } catch (error) {
        signal?.throwIfAborted();
        return failed(Object.assign(error as object, { statusCode: (error as {statusCode?:number}).statusCode ?? 500 }), "not_started");
      }
    }
  };
  return [desktopDiscovery, ...(['snapshot','last','frame','clip','recording-review','recording-part','start','command','delivery','observation','review','reply'] as const).map(action=>{
    const recording=action==='recording-review'||action==='recording-part';
    const method=['snapshot','last','frame','clip'].includes(action)||recording?'GET':'POST',
      path='/api/roles/:roleId/companion'+(action==='snapshot'?'':recording?'/recording/'+action.slice('recording-'.length):'/'+action);
    const binary = action==='frame'||action==='clip'||action==='recording-part';
    const recordingQuery = {sessionId:str,startSeconds:str,endSeconds:str};
    const partQuery = {...recordingQuery,sequence:str,offsetSeconds:str,kind:{enum:['video','audio','storyboard']}};
    const contract:ApiOperationContract={operationId:'manager.personas.companion.'+action,contractVersion:'1.0.0',method,pathTemplate:path,exposure:'public',transport:'http',description:'Use the original role companion activity, revisioned observations, bounded frames, reviews, replies and desktop continuation checkpoint.',
      request:{path:object({roleId:str},['roleId']),query:action==='recording-review'
        ? object({sessionId:str,startSeconds:str,endSeconds:str},['sessionId','startSeconds','endSeconds'])
        : action==='recording-part'?object(partQuery,Object.keys(partQuery)):object({reviewId:str}),headers:object({}),body:method==='GET'?{kind:'none',allowIgnoredBody:true}:{kind:'json',maxBytes:3*1024*1024,allowAnyContentType:true,schema:object(Object.fromEntries(Object.keys(inputs[action]??{}).map(key=>[key,true])))}},
      responses:{200:action==='recording-part'?{...companionRecordingFormats.video,alternatives:[companionRecordingFormats.audio,companionRecordingFormats.storyboard]}
        :binary?{mediaType:action==='frame'?'image/jpeg':'video/x-msvideo',binary:{maxBytes:Number.MAX_SAFE_INTEGER}}
        :json(action==='last'?{anyOf:[{type:'null'},{type:'object'}]}:action==='recording-review'
          ?object({activityId:str,requested:object({start_s:num,end_s:num},['start_s','end_s']),spans:array(object({offset_s:num,data:{type:'object'}},['offset_s','data'])),expired:object({start_s:num,end_s:num}),gaps:array(object({start_s:num,end_s:num,reason:str}))},['activityId','requested','spans'])
          :snapshot),...Object.fromEntries([400,403,404,409,413,415].map(status=>[status,failure]))},
      effects:{mode:method==='GET'?'read':'native-companion-activity',description:action==='recording-review'
        ?'Read a time range in the exact companion recording without advancing its normal consumption cursor.'
        :'Keep the original activity session, requestId fingerprint, revision, 20 second producer lease, continuation checkpoint and original Agent/TTS/summary execution ports. Starting and reviewing can invoke those native effects.'},
      recovery:{strategy:'original-session-readback',description:'Read the current session and revision. Replay start only with the same requestId and input; reply keeps native review deduplication. An attempted review/delivery or summary failure is uncertain and must be reconciled against the original session.'},
      validators:[{id:'original-owner',description:'Capture the original authenticated connection, role directory, Manager identity and service before body parsing. Public remote access needs no extra functional grant; original local-origin and readOnly checks remain.'},{id:'native-activity',description:'Native service validates settings, session IDs/revisions, frame bounds and expiry. Keep 3 MiB JSON object controls. Await original accepted execution; caller cancellation never releases native work early.'}]};
    const prepare=(input:Omit<ApiOperationInput,'body'>)=>{
      try{
        const bound=owner.prepare(input.request,input.path.roleId,action as PersonaCompanionAction,input.signal);
        return async(parsed:ApiOperationInput):Promise<ApiOperationResult>=>{
          try{
            const data=await bound.execute(parsed.body,parsed.url.searchParams);bound.assertCurrent();
            const headers:Record<string,string>={'cache-control':binary?'private, no-store':'no-store'};
            if(action==='recording-part'){
              const part=data as {bytes:Buffer;mediaType:string};
              headers['content-type']=part.mediaType;
              headers['x-content-type-options']='nosniff';
              return {status:200,headers,body:part.bytes};
            }
            return {status:200,mutationOutcome:bound.mutationOutcome(),headers,body:binary?data:{code:0,data}};
          }catch(error){parsed.signal?.throwIfAborted();return failed(error,bound.mutationOutcome());}
        };
      }catch(error){input.signal?.throwIfAborted();return failed(error,'not_started');}
    };
    return {contract,discovery:{title:companionPurposes[action],summary:companionPurposes[action]+"。",category:{id:"knowledge.companion",title:"主动陪伴",parentId:"knowledge"},keywords:[companionPurposes[action],action.replace(/[.-]/g," "),"persona"],inputSources:[{field:"path.roleId",operationId:"manager.roles.list",resultPath:"/data/roles",valuePath:"/roleId"}]},prepare,handler:async (input:ApiOperationInput)=>{const handler=prepare(input);return typeof handler==='function'?handler(input):handler;}};
  })];
}
