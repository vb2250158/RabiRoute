import type http from 'node:http';
import { sanitizeRoleId } from '@rabiroute/host-api/shared/routeIdentity';
import { CompanionActivity, CompanionError } from '@rabiroute/host-api/manager/companionActivity';
import type { CompanionContinuationStore } from '@rabiroute/host-api/manager/companionContinuation';
import { hasAuthenticatedConnectionRequest } from '@rabiroute/host-api/manager/connectionRequestAccess';
import { localModelSettingsRequestAllowed } from '@rabiroute/host-api/manager/speechModelSettingsAccess';
import { preparePersonaResourceAdmission,type PersonaResourceIdentity } from './personaResourceAdmission.js';

export type PersonaCompanionContext={
  readonly service:CompanionActivity;
  roleDirectory(roleId:string):string;
  identity?():PersonaResourceIdentity;
  local(request:http.IncomingMessage):boolean;
  readOnly():boolean;
  verifyGateway(roleId:string,gatewayId:string|undefined):string;
  voiceLinkAvailable?(): boolean;
  playbackRole?(): string | undefined;
  saveSummaryDefault(roleId:string):Promise<boolean>;
  last(roleId:string):Promise<unknown>;
  continuation?:CompanionContinuationStore;
};
export type PersonaCompanionAction='snapshot'|'last'|'frame'|'clip'|'start'|'command'|'delivery'|'observation'|'review'|'reply'|'recording-review'|'recording-part';
export const companionRecordingFormats = {
  video: { mediaType: "video/x-matroska", binary: { maxBytes: 32 * 1024 * 1024 } },
  audio: { mediaType: "audio/wav", binary: { maxBytes: 4 * 1024 * 1024 } },
  storyboard: { mediaType: "image/jpeg", binary: { maxBytes: 2 * 1024 * 1024 } },
} as const;

export async function discoverDesktopCompanionRoles(context: PersonaCompanionContext, request: http.IncomingMessage, signal?: AbortSignal) {
  const assertCurrent = preparePersonaResourceAdmission(request, signal, context.identity);
  if (!context.local(request) || !localModelSettingsRequestAllowed(request) || request.headers["x-rabilink-tunnel-local"])
    throw new CompanionError("Activity authorization denied", 403);
  const roleIds = context.service.desktopCaptureRoles() ?? await context.continuation?.roles() ?? [];
  assertCurrent();
  return { roleIds: context.service.desktopCaptureRoles() ?? roleIds, playbackRoleId: context.playbackRole?.() ?? null };
}

/** Original activity owner; preparation captures connection, role root and service before body consumption. */
export function createPersonaCompanionOwner(context:PersonaCompanionContext){
  return {prepare(request:http.IncomingMessage,roleId:string,action:PersonaCompanionAction,signal?:AbortSignal){
    let current:()=>void;try{current=preparePersonaResourceAdmission(request,signal,context.identity);}catch(error){throw Object.assign(error as object,{statusCode:(error as {statusCode?:number}).statusCode??403});}
    const originallyAuthenticated=hasAuthenticatedConnectionRequest(request);
    const readOnly=['snapshot','last','frame','clip','recording-review','recording-part'].includes(action);
    if(!sanitizeRoleId(roleId)||/[\\/]/.test(roleId)||roleId==='.'||roleId==='..')throw new CompanionError('Invalid persona');
    const directory=context.roleDirectory(roleId),service=context.service;let attempted=false;
    const assertCurrent=()=>{try{current();}catch(error){throw Object.assign(error as object,{statusCode:(error as {statusCode?:number}).statusCode??403});}if(context.roleDirectory(roleId)!==directory||context.service!==service)throw new CompanionError('Original activity owner changed',409);
      if(!originallyAuthenticated&&(!localModelSettingsRequestAllowed(request)||!context.local(request)||request.headers['x-rabilink-tunnel-local']))throw new CompanionError('Activity authorization denied',403);
      if(!readOnly&&context.readOnly())throw new CompanionError('Read only',403);
    };
    assertCurrent();
    if(!readOnly&&!String(request.headers['content-type']).toLowerCase().startsWith('application/json'))throw new CompanionError('Use application/json',415);
    return {assertCurrent,mutationOutcome:()=>attempted?'unknown' as const:'not_started' as const,
      async execute(body:unknown,query:URLSearchParams){
        assertCurrent();
        const decorate = (snapshot: ReturnType<CompanionActivity["snapshot"]>) => ({ ...snapshot, voiceLinkAvailable: context.voiceLinkAvailable?.() === true });
        if(action==='snapshot'){
          const [wakeTarget, intent] = await Promise.all([context.continuation?.wakeTarget(roleId), context.continuation?.read(roleId)]);
          assertCurrent();
          const snapshot = service.snapshot(roleId);
          const open = snapshot.session?.status === "active" || snapshot.session?.status === "paused";
          return decorate({ ...snapshot, resumeIntent: open ? null : intent ?? null,
            deliveryMode: (open ? snapshot.session?.voiceLinked : wakeTarget) ? "voice" : "system" });
        }
        if(action==='last'){const data=await context.last(roleId);assertCurrent();return data;}
        if(action==='clip'){const bytes=service.clipFor(roleId,query.get('reviewId')||'');assertCurrent();return bytes;}
        if(action==='frame'){const bytes=service.frameFor(roleId,query.get('reviewId')||'');assertCurrent();return bytes;}
        if(action==='recording-review'){
          const start=query.get('startSeconds'), end=query.get('endSeconds');
          if(!start?.trim()||!end?.trim())throw new CompanionError('Missing companion recording time range');
          return service.reviewRecording(roleId,query.get('sessionId')||'',Number(start),Number(end),
            signal??new AbortController().signal,assertCurrent);
        }
        if(action==='recording-part'){
          const kind=query.get('kind'), offset=query.get('offsetSeconds'), sequence=query.get('sequence');
          const start=query.get('startSeconds'),end=query.get('endSeconds');
          if((kind!=='video'&&kind!=='audio'&&kind!=='storyboard')||!offset?.trim()||!sequence?.trim()||!start?.trim()||!end?.trim())
            throw new CompanionError('Invalid companion recording fragment');
          const bytes=await service.recordingMedia(roleId,query.get('sessionId')||'',Number(offset),Number(sequence),Number(start),Number(end),
            kind,signal??new AbortController().signal,assertCurrent);
          return {bytes,mediaType:companionRecordingFormats[kind].mediaType};
        }
        if(!body||typeof body!=='object'||Array.isArray(body))throw new CompanionError('Expected JSON object');
        const input=body as Record<string,any>;let data:unknown;
        if(action==='delivery'){
          if(input.mode!=="system"&&input.mode!=="voice") throw new CompanionError("Invalid companion delivery mode");
          const session=service.snapshot(roleId).session;
          if(session&&session.status!=="ended") throw new CompanionError("活动已开始，请刷新后切换投递方式",409);
          if(input.mode==="voice"&&!context.voiceLinkAvailable?.()) throw new CompanionError("语音助手不可用",409);
          if(!context.continuation) throw new CompanionError("陪伴设置不可用",409);
          const target=input.mode==="voice"?{gatewayId:context.verifyGateway(roleId,input.gatewayId),presetId:input.presetId}:null;
          if(target&&!service.snapshot(roleId).presets.some(preset=>preset.id===target.presetId)) throw new CompanionError("Invalid companion mode");
          assertCurrent();attempted=true;
          await context.continuation.saveDeliveryMode(roleId,target,()=>{
            assertCurrent();
            const current=service.snapshot(roleId).session;
            if(current&&current.status!=="ended") throw new CompanionError("活动已开始，请刷新后切换投递方式",409);
          });
          return decorate({...service.snapshot(roleId),deliveryMode:input.mode});
        }
        if(action==='start'){
          const gatewayId=context.verifyGateway(roleId,input.gatewayId);
          const voiceLinked=input.voiceLinked??Boolean(await context.continuation?.wakeTarget(roleId));
          if(voiceLinked===true&&!context.voiceLinkAvailable?.()){
            const intent=await context.continuation?.read(roleId);
            if(!intent?.voiceLinked || input.observationOwner!=="desktop" || intent.gatewayId!==gatewayId)
              throw new CompanionError("语音助手不可用",409);
          }
          const saveSummary=input.saveSummary??(input.observationOwner==='desktop'?await context.saveSummaryDefault(roleId):false);
          assertCurrent();attempted=true;data=await service.start(roleId,{...input,gatewayId,saveSummary,voiceLinked} as Parameters<CompanionActivity['start']>[1],assertCurrent);
          assertCurrent();const session=service.snapshot(roleId).session!;
          if(session.status==="active"){
            if(session.observationOwner==='desktop')await context.continuation?.save(session,assertCurrent);
            else {
              await context.continuation?.clear(roleId,assertCurrent);
              await context.continuation?.saveDeliveryMode(roleId,session.voiceLinked?session:null,assertCurrent);
            }
            if(session.voiceLinked&&context.voiceLinkAvailable?.()) data=await service.startLinkedAssistant(roleId,session.id,assertCurrent);
          }
        }else if(action==='command'){
          if(input.action==='set-voice-link'&&input.voiceLinked===true&&!context.voiceLinkAvailable?.())
            throw new CompanionError("语音助手不可用",409);
          attempted=true;data=await service.command(roleId,input as Parameters<CompanionActivity['command']>[1],assertCurrent);assertCurrent();
          if(input.action==='stop'||input.action==='pause')await context.continuation?.clear(roleId,assertCurrent);
          else if(input.action==='resume'||input.action==='set-mode'||input.action==='set-voice-link'){
            const session=service.snapshot(roleId).session;
            if(session?.observationOwner==="desktop"&&(session.status==='active'||session.pauseReason==='capture_lost')){
              await context.continuation?.save(session,assertCurrent);
            } else if(session&&(input.action==='set-mode'||input.action==='set-voice-link')){
              await context.continuation?.saveDeliveryMode(roleId,session.voiceLinked?session:null,assertCurrent);
            }
          }
          if(input.action==='set-voice-link'&&input.voiceLinked) data=await service.startLinkedAssistant(roleId,input.sessionId,assertCurrent);
        }else {attempted=true;
          if(action==='observation')data=service.observe(roleId,input.sessionId,input.revision,input.observation,assertCurrent,
            context.local(request) && !request.headers['x-rabilink-tunnel-local'] &&
            !request.headers['x-forwarded-for'] && !request.headers.forwarded);
          else if(action==='review')data=await service.review(roleId,input.sessionId,input.revision,input.text||'',assertCurrent);
          else data=await service.reply(roleId,input as Parameters<CompanionActivity['reply']>[1],assertCurrent);
        }
        assertCurrent();return decorate(data as ReturnType<CompanionActivity["snapshot"]>);
      }
    };
  }};
}
