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
    // Zed is the ACP *client*: it spawns agent sub-processes and owns every Agent Panel
    // thread, so nothing outside the editor can address one. This package never
    // publishes a configured session endpoint.
    ownAgentAdapter(context,{...descriptor,operations:owned.operations,serviceEndpoint:{configuredSession:()=>undefined},dispose:disposeOnce});
  } catch(error) {
    try { await disposeOnce(); } catch(cleanup) { throw new AggregateError([error,cleanup],"Agent activation and cleanup failed."); }
    throw error;
  }
}}).activate;
