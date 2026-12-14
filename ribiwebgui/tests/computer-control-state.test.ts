import assert from "node:assert/strict";
import test from "node:test";
import { createComputerControlState } from "../../src/plugins/io.rabiroute.manager.core/web/computer/computerControlState";
import { filterComputers, stableComputerRows, computerDeepLink, withRegisteredComputerHosts, writeField, type ComputerTarget } from "../../src/plugins/io.rabiroute.manager.core/web/computer/computerControlPresentation";
const row = (id: string, status: ComputerTarget["status"] = "online"): ComputerTarget => ({id,instanceId:id,name:id,kind:"host",local:false,status});
const snapshot = (enabled: boolean, etag = "v1") => ({settings:{enabled,features:{input:true}},etag,schema:{}});
function deferred<T>() { let resolve!: (value:T)=>void; let reject!: (reason:unknown)=>void; const promise = new Promise<T>((yes,no)=>{resolve=yes;reject=no;}); return {promise,resolve,reject}; }
test("flat computer refresh preserves stable order and reliable identity",()=>{
 assert.deepEqual(stableComputerRows([row("a"),row("b")],[row("b","offline"),row("c"),row("a")]).map(v=>v.id),["a","b","c"]);
 assert.equal(filterComputers([row("a"),row("b","unknown")],"", "all","unknown")[0]?.id,"b");
 assert.equal(computerDeepLink({instanceId:"a"},[row("a")]),"a");
 assert.equal(computerDeepLink({deviceId:"wrong",instanceId:"a"},[row("a")]),undefined);
});
test("registered hosts remain visible and acquire control only from their instance directory", () => {
 const local = { ...row("local"), local: true };
 const hosts = [
  { id: "local", guid: "local", name: "Local", online: true, isLocal: true, capabilities: [] },
  { id: "remote", guid: "registration", name: "Remote", online: true, capabilities: [], labels: { alias: "Desk", tags: [] } },
  { id: "offline", guid: "other", name: "Offline", online: false, capabilities: [] }
 ];
 const aliased = withRegisteredComputerHosts([local], [{ ...hosts[0], labels: { alias: "This desk" } }]);
 assert.equal(aliased[0].name, "This desk");
 assert.equal(aliased[0].ownerName, "Local");
 assert.equal(aliased[0].local, true);
 assert.equal(aliased[0].ownerDeviceId, undefined);
 const preview = withRegisteredComputerHosts([local], hosts);
 assert.deepEqual(preview.map(({ id, instanceId, status }) => [id, instanceId, status]), [
  ["local", "local", "online"], ["peer:remote", "", "unknown"], ["peer:offline", "", "offline"]
 ]);
 const fromDisk = withRegisteredComputerHosts([local], [{ id: "cached", name: "Cached name" }]);
 assert.equal(fromDisk[1]?.status, "unknown");
 assert.equal(fromDisk[1]?.instanceId, "");
 const remote = { ...row("peer:remote"), instanceId: "actual-instance", ownerDeviceId: "remote", capabilities: ["capture"] };
 const firstAvailable = withRegisteredComputerHosts(preview, hosts, new Map([["remote", remote]]));
 assert.equal(firstAvailable[1]?.instanceId, "actual-instance");
 assert.equal(firstAvailable[1]?.status, "online");
 assert.equal(firstAvailable[2]?.status, "offline");
 const settled = withRegisteredComputerHosts([local, remote], hosts);
 assert.equal(settled[1]?.instanceId, "actual-instance");
 assert.equal(settled[1]?.name, "Desk");
 assert.deepEqual(settled[1]?.capabilities, ["capture"]);
 assert.equal(filterComputers(settled, "Remote", "all", "all").length, 1);
 assert.equal(computerDeepLink({ deviceId: "remote" }, settled), "peer:remote");
});
test("device cards expand the exact local or remote host", () => {
 const rows: ComputerTarget[] = [
  {...row("local-node"),kind:"node",local:true},
  {...row("local-host"),local:true},
  {...row("remote-node"),kind:"node",ownerDeviceId:"remote"},
  {...row("remote-host","offline"),ownerDeviceId:"remote"}
 ];
 assert.equal(computerDeepLink({deviceId:""},rows),"local-host");
 assert.equal(computerDeepLink({deviceId:"remote"},rows),"remote-host");
 assert.equal(computerDeepLink({deviceId:"remote",instanceId:"remote-node"},rows),"remote-node");
 assert.equal(computerDeepLink({},rows),undefined);
});
test("old directory success or error never replaces a later refresh",async()=>{
 const editor=createComputerControlState(); const old=deferred<ComputerTarget[]>(); const latest=deferred<ComputerTarget[]>();
 const first=editor.refresh(()=>old.promise); const second=editor.refresh(()=>latest.promise); latest.resolve([row("new")]);await second;old.reject(new Error("old"));await first;
 assert.equal(editor.state.rows[0]?.id,"new"); assert.equal(editor.state.error,"");
});
test("refresh failure retains previous device information",async()=>{
 const editor=createComputerControlState();await editor.refresh(async()=>[row("a")]);
 await editor.refresh(async()=>{throw new Error("source failed");});assert.equal(editor.state.rows[0]?.status,"unknown");assert.equal(editor.state.error,"source failed");
});
test("first refresh shows local computers while the full directory is still pending", async () => {
 const editor = createComputerControlState();
 const full = deferred<ComputerTarget[]>();
 const local = deferred<ComputerTarget[]>();
 const loading = editor.refresh(() => full.promise, () => local.promise);
 local.resolve([row("local")]);
 await local.promise;
 assert.equal(editor.state.loading, true);
 assert.deepEqual(editor.state.rows.map(item => item.id), ["local"]);
 full.resolve([row("local"), row("remote")]);
 await loading;
 assert.deepEqual(editor.state.rows.map(item => item.id), ["local", "remote"]);
 assert.equal(editor.state.loading, false);
});
test("late local previews cannot replace a completed directory or a newer refresh", async () => {
 const editor = createComputerControlState();
 const local = deferred<ComputerTarget[]>();
 await editor.refresh(async () => [], () => local.promise);
 local.resolve([row("late")]);
 await local.promise;
 assert.deepEqual(editor.state.rows, []);
 const old = deferred<ComputerTarget[]>();
 const oldLocal = deferred<ComputerTarget[]>();
 const first = editor.refresh(() => old.promise, () => oldLocal.promise);
 await editor.refresh(async () => [row("fresh")]);
 oldLocal.resolve([row("obsolete")]);
 old.resolve([row("obsolete")]);
 await first;
 assert.deepEqual(editor.state.rows.map(item => item.id), ["fresh"]);
});
test("a failed remote read retains freshly confirmed local rows", async () => {
 const editor = createComputerControlState();
 const full = deferred<ComputerTarget[]>();
 const loading = editor.refresh(() => full.promise, async () => [row("local")]);
 await Promise.resolve();
 full.reject(new Error("directory unavailable"));
 await loading;
 assert.equal(editor.state.rows[0]?.status, "online");
 assert.equal(editor.state.error, "directory unavailable");
});
test("settings readback retains dirty fields, CAS conflict retains draft and confirmed revision",async()=>{
 const editor=createComputerControlState();editor.acceptSettings("a",snapshot(true));const draft=editor.state.drafts.get("a")!;draft.value.enabled=false;draft.changes.set("enabled",false);draft.revision++;
 editor.acceptSettings("a",snapshot(true,"v2"));assert.equal(draft.value.enabled,false);
 await editor.save("a",{enabled:false},async(body,etag)=>{assert.deepEqual(body,{enabled:false});assert.equal(etag,"v2");throw Object.assign(new Error("conflict"),{status:409});});
 assert.equal(draft.conflict,true);assert.equal(draft.value.enabled,false);assert.equal(draft.changes.size,1);
});
test("new editing while saving stays dirty after original save confirmation",async()=>{
 const editor=createComputerControlState();editor.acceptSettings("a",snapshot(true));const draft=editor.state.drafts.get("a")!;draft.value.enabled=false;draft.changes.set("enabled",false);draft.revision++;
 const result=deferred<ReturnType<typeof snapshot>>();const saving=editor.save("a",{enabled:false},()=>result.promise);draft.value.enabled=true;draft.changes.set("enabled",true);draft.revision++;result.resolve(snapshot(false,"v2"));await saving;
 assert.equal(draft.value.enabled,true);assert.equal(draft.changes.get("enabled"),true);assert.equal(draft.saved.etag,"v2");
});
test("dispose ignores late list and settings responses without creating work",async()=>{
 const editor=createComputerControlState();const result=deferred<ComputerTarget[]>();const reading=editor.refresh(()=>result.promise);editor.dispose();result.resolve([row("late")]);await reading;editor.acceptSettings("a",snapshot(true));assert.deepEqual(editor.state.rows,[]);assert.equal(editor.state.drafts.size,0);
});
test("partial setting patch only includes submitted nested field",()=>{assert.deepEqual(writeField({},["features","input"],false),{features:{input:false}});});

test("failed owner retains cached node as unknown while healthy source refreshes",async()=>{const editor=createComputerControlState();await editor.refresh(async()=>[{...row("a"),ownerDeviceId:"failed"},row("b")]);await editor.refresh(async()=>({computers:[row("b","offline")],sourceErrors:[{ownerDeviceId:"failed",message:"not reachable"}]}));assert.equal(editor.state.rows[0]?.id,"a");assert.equal(editor.state.rows[0]?.status,"unknown");assert.equal(editor.state.rows[1]?.status,"offline");});

test("ordinary stored-settings refresh never erases an unconfirmed application receipt",async()=>{const editor=createComputerControlState();editor.acceptSettings("a",snapshot(true));const draft=editor.state.drafts.get("a")!;draft.changes.set("enabled",false);await editor.save("a",{enabled:false},async()=>({...snapshot(false,"v2"),execution:"unconfirmed",executionIssue:"cleanup pending"}));editor.acceptSettings("a",snapshot(false,"v2"));assert.equal(draft.application?.state,"unconfirmed");assert.equal(draft.application?.issue,"cleanup pending");assert.equal(draft.changes.size,0);});
