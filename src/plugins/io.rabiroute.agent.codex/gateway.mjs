import fs from "node:fs/promises";
import {definePlugin,ownAgentAdapter,parseAgentAdapterPackageDescriptor} from "@rabiroute/plugin-sdk";
import {createImplementation,hostModules} from "./runtime.mjs";
export const activate=definePlugin({async activate(context){
  const descriptor=parseAgentAdapterPackageDescriptor(JSON.parse(await fs.readFile(new URL("./agent-adapter.json",import.meta.url),"utf8")));
  const service=context.services.require("host.agent-adapters@1");
  const host=service.forActivation?.(context.config)??service;
  await host.prepareModules(hostModules);
  const implementation=createImplementation(host);
  const owned=implementation.createAgentOperations();
  let disposal;
  const disposeOnce=()=>disposal??=Promise.resolve().then(()=>owned.dispose?.());
  try {
    const configuration=host.module("config").config;
    ownAgentAdapter(context,{...descriptor,operations:owned.operations,serviceEndpoint:{configuredSession(){
      const {codexThreadId: sessionId, codexThreadName: sessionName, codexCwd: workspace}=configuration;
      return sessionId&&sessionName&&workspace?{agentAdapter:descriptor.type,sessionId,sessionName,workspace}:undefined;
    },configuredTurnOptions(){
      const model = configuration.agentModel?.trim() || undefined;
      return { model, reasoningEffort: model ? configuration.agentReasoningEffort : undefined };
    }},dispose:disposeOnce});
    // Manager and Gateway publish the same manifest. Only the local Manager owns Desktop.
    context.services.provide("manager.codex.desktop@1", Object.freeze({
      async restartForAccountSwitch() { throw new Error("MODEL_SERVICE_CODEX_DESKTOP_UNAVAILABLE"); }
    }));
  } catch(error) {
    try { await disposeOnce(); } catch(cleanup) { throw new AggregateError([error,cleanup],"Agent activation and cleanup failed."); }
    throw error;
  }
}}).activate;
