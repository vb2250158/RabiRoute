import assert from "node:assert/strict";
import fs from "node:fs";
import {createRequire} from "node:module";
import test from "node:test";
import vm from "node:vm";
import {compileScript,parse} from "@vue/compiler-sfc";
import {transformSync} from "esbuild";

function fixture(state="ready", guidedSetup=false, autoStart=true, hostname="127.0.0.1") {
  const require=createRequire(import.meta.url), vue=require("vue");
  const mounted:Array<()=>Promise<void>>=[],unmounted:Array<()=>void>=[],connections:Array<{closed:boolean;close():void;addEventListener():void}>=[];
  const snapshot={state,installation:"installed",configured:true,config:{mode:"haos",containerName:"homeassistant",autoStart},canStart:true};
  const starts: Array<{state: string; interactive: boolean}>=[];
  const source=fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager.xiaomi-home/web/components/renderers/HomeAssistantDeploymentPanel.vue",import.meta.url),"utf8");
  const code=transformSync(compileScript(parse(source).descriptor,{id:"deployment-subscription-test"}).content,{loader:"ts",format:"cjs"}).code;
  const module={exports:{} as any};
  vm.runInNewContext(code,{module,exports:module.exports,window:{location:{hostname}},require:(name:string)=>
    name==="vue" ? {...vue,onMounted:(fn:()=>Promise<void>)=>mounted.push(fn),onUnmounted:(fn:()=>void)=>unmounted.push(fn)} :
    name.endsWith("homeAssistantDeploymentClient") ? {homeAssistantDeploymentClient:{read:async()=>snapshot,start:async(_revision:string,interactive:boolean)=>{starts.push({state,interactive});return {...snapshot,state:"starting"};}}} :
    name.endsWith("managerApi") ? {managerEventSource:()=>{const connection={closed:false,close(){this.closed=true;},addEventListener(){}};connections.push(connection);return connection;}} :
    name.endsWith("userFacingError") ? {userFacingError:String} : require(name)});
  const model=module.exports.default.setup({guidedSetup}, {expose:()=>{},emit:()=>{}});
  return {model,mounted,unmounted,connections,starts,nextTick:vue.nextTick};
}

test("completed deployment does not hold a progress connection; new installation opens then releases it",async()=>{
  const f=fixture();await f.mounted[0]!();assert.equal(f.connections.length,0);
  f.model.installing.value=true;await f.nextTick();assert.equal(f.connections.length,1);assert.equal(f.connections[0]?.closed,false);
  f.model.installing.value=false;await f.nextTick();assert.equal(f.connections[0]?.closed,true);
});

test("opening an ongoing installation still subscribes, and unmount closes progress",async()=>{
  const f=fixture("installing");await f.mounted[0]!();assert.equal(f.connections.length,1);
  f.unmounted[0]!();assert.equal(f.connections[0]?.closed,true);
});

test("guided setup starts an installed service with autostart enabled and observes its progress",async()=>{
  const guided=fixture("stopped",true);await guided.mounted[0]!();await guided.nextTick();
  assert.deepEqual(guided.starts,[{state:"stopped",interactive:false}]);assert.equal(guided.connections.length,1);
  guided.unmounted[0]!();assert.equal(guided.connections[0]?.closed,true);
  for (const f of [fixture("stopped"),fixture("stopped",true,false),fixture("ready",true)]) {
    await f.mounted[0]!();assert.equal(f.starts.length,0);
  }
});

test("only an explicit start from local WebGUI can request HAOS authorization", async () => {
  for (const [hostname, interactive] of [["localhost", true], ["remote.example", false]] as const) {
    const f = fixture("starting", false, true, hostname);
    await f.mounted[0]!();
    assert.deepEqual(f.starts, []);
    await f.model.start(true);
    assert.deepEqual(f.starts, [{ state: "starting", interactive }]);
    f.unmounted[0]!();
  }
});
