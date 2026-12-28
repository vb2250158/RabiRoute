import {definePlugin,ownAgentAdapter} from "@rabiroute/plugin-sdk";
import {createExternalInferenceModels} from './src/external-inference.mjs';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {createImplementation,hostModules} from './manager-runtime.mjs';
export const activate=definePlugin({async activate(context){
  const host=context.services.require('host.agent-adapters@1');await host.prepareModules(hostModules);
  const api=context.services.require('host.manager.operations@1');
  const speech=context.services.require('manager.speech@1');
  const managerPort=context.services.require('host.manager.voice-assistant@2');
  const peerPorts=context.services.optional('host.manager.rabilink-relay@2');
  const managerEndpoint=managerPort.endpoint;let agentSender;
  const implementation=createImplementation(host);
  const owner=await implementation.createVoiceAssistantOwner({identity:context.identity,stateRoot:host.environment.RABIROUTE_STATE_ROOT,speech,managerEndpoint,signal:context.lifecycle.signal,readOnly:host.manager.readOnly,
    codexDesktop:()=>context.services.optional('manager.codex.desktop@1'),
    publish:host.manager.publishManagerEvent,publishDesktopPresentation:managerPort.publishDesktopPresentation,
    publishCompanionPlayback:managerPort.publishCompanionPlayback,
    prepareCompanionContext:managerPort.prepareCompanionContext,
    wakeCompanion:managerPort.wakeCompanion,readWakeCompanionContext:managerPort.readWakeCompanionContext,
    wakePersonaAliases:managerPort.wakePersonaAliases,activeCompanionRole:managerPort.activeCompanionRole,
    prepareCompanionExit:managerPort.prepareCompanionExit,
    sendAgent:(request,sessionId)=>{if(!agentSender)throw Error('AGENT_SOURCE_OWNER_NOT_READY');return agentSender(request,sessionId)},runtimeEntry:fileURLToPath(new URL('./native-device/main.cjs',import.meta.url)),
    recognitionSampleUrl:new URL('./diagnostic-assets/recognition-zh-CN.wav',import.meta.url)});
  context.effects.adopt(()=>owner.dispose(),'dispose owned voice assistant audio/model client');
  if(managerPort.subscribeWakePersonas)context.effects.adopt(managerPort.subscribeWakePersonas(owner.refreshWakePersonas),'unsubscribe persona wake aliases');
  const assertCurrent=()=>context.lifecycle.signal.throwIfAborted();
  const descriptor=JSON.parse(await readFile(new URL('./agent-adapter.json',import.meta.url),'utf8'));
  owner.agent=implementation.createVoiceAssistantAgent(owner,context.identity,assertCurrent,managerPort.deliveryAuthorityId());
  const provider=ownAgentAdapter(context,{
    ...descriptor,...owner.agent,
    manifest:{...descriptor.manifest,capabilities:{...descriptor.manifest.capabilities,agentServices:descriptor.agentServices}},
    dispose:()=>owner.dispose()
  });
  agentSender=managerPort.bindAgentSender(provider);
  context.services.provide('manager.voice-assistant@1',Object.freeze({instanceId:context.identity.instanceId,state:owner.state,command:owner.command,
    ...(managerPort.prepareCompanionContext?{
      startCompanion:(roleId,guard)=>provider.runAcceptedWork(()=>owner.startCompanion(roleId,guard)),
      observeCompanion:(roleId,review,guard)=>provider.runAcceptedWork(()=>owner.observeCompanion(roleId,review,guard))
    }:{})}));
  context.services.provide('manager.model-services.video@1',owner.videoModelService);
  context.services.provide('manager.model-services.inference@1',createExternalInferenceModels(owner,speech.speechControl,operation=>provider.runAcceptedWork(operation)));
  context.services.provide('manager.model-services.text@1',Object.freeze({revision:owner.chatModelServiceRevision,generate:owner.generateModelServiceText,generateWithAttachments:owner.generateModelServiceText,
    listSearch: (allowed, options) => provider.runAcceptedWork(() => owner.listWorkbenchSearch(allowed, options)),
    selectSearch: (allowed, options) => provider.runAcceptedWork(() => owner.selectWorkbenchSearch(allowed, options)),
    search: (request, signal) => provider.runAcceptedWork(() => owner.searchWorkbench(request, signal))}));
  context.contributions.register({kind:'page',id:'voice-assistant-page',value:{surface:'web.pages',label:{fallback:'语音助手'},routeId:'global.voice-assistant',rendererId:'builtin.web-page.voice-assistant.v1',slot:'route',hosts:['web'],order:51}});
  context.contributions.register({kind:'navigation',id:'voice-assistant',value:{surface:'web.navigation',label:{fallback:'语音助手'},routeId:'global.voice-assistant',icon:'mdi-microphone-message',slot:'utility',hosts:['web'],order:51}});
  context.effects.add(async()=>{
    const operations=implementation.createVoiceAssistantOperations(owner,operation=>provider.runAcceptedWork(operation),
      context.identity,managerPort.modelSharingForRequest,peerPorts,{signal:context.lifecycle.signal,readOnly:host.manager.readOnly});
    const registration=await api.registerOperationsAsync(operations,context.lifecycle.signal);
    return()=>registration.dispose();
  },'register voice assistant operations');
  context.publication.add({
    publish(){}, rollback(){},
    async afterPublish({previousRetirement,signal}){
      await previousRetirement;
      signal.throwIfAborted();
      owner.startWake();
      owner.startCodexRenewals(operation=>provider.runAcceptedWork(operation),()=>provider.inspect().accepting);
    }
  },'restore voice assistant capture after publication');
}}).activate;
