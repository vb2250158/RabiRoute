import test from "node:test";
import assert from "node:assert/strict";
import { channel } from "node:diagnostics_channel";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { sign, createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { once } from "node:events";
import { createTunnelHandshake, loadTunnelIdentity } from "./security.js";
import { establishTunnel, type TunnelSession } from "./session.js";
import type { TunnelChannel } from "./channel.js";
import { serveTunnel, serviceEndpoint, tunnelFetch } from "./http.js";
import { PeerConnections, type TunnelCandidate } from "./connections.js";
import { TunnelRtc } from "./rtc.js";
import { APPLICATION_ACCESS_CAPABILITY, PeerTunnelRuntime, REVERSE_LAN_CAPABILITY } from "./runtime.js";
import { createCorePublicOperations, type CorePublicOperationsContext } from "../manager/corePublicOperations.js";
import { validateInternalManagerHop } from "../shared/internalManagerHop.js";
import { createPeerProxyHttpOperations } from "./apiProxyHttpOperations.js";
import { createPeerControlOperations } from "./apiControlOperations.js";
import { ManagerPluginRouteRegistry } from "../manager/managerPluginRouteRegistry.js";
import { listenForFixtureFetch } from "../manager/nativeHttpTestClient.js";

function peerHttpRoutes(t: test.TestContext, runtime: PeerTunnelRuntime) {
  const registry = new ManagerPluginRouteRegistry();
  const registration = registry.registerHttpProxies("fixture-peer", createPeerProxyHttpOperations(runtime));
  const controls = registry.registerOperations("fixture-peer-control", createPeerControlOperations(runtime));
  t.after(() => registration.dispose());
  t.after(() => controls.dispose());
  return (request: http.IncomingMessage, response: http.ServerResponse) => {
    const url = new URL(request.url!, "http://owner.fixture");
    return registry.handle(request, url, response);
  };
}

function channelPair(): [TunnelChannel, TunnelChannel] {
  const a = new EventEmitter() as TunnelChannel, b = new EventEmitter() as TunnelChannel;
  let closed = false;
  a.send = async data => { setImmediate(() => { if (!closed) b.emit("data", data); }); };
  b.send = async data => { setImmediate(() => { if (!closed) a.emit("data", data); }); };
  a.close = b.close = () => { if (!closed) { closed = true; a.emit("close"); b.emit("close"); } };
  return [a,b];
}

test("application bootstrap pins identity for all services", async t => {
  const { a, b, folder } = identities(t);
  const directory = path.join(folder,"bootstrap");
  const runtime = new PeerTunnelRuntime({ dataDir:directory,deviceId:"pc",generation:"test",allowApplicationConnection:()=>true,
    discover:async()=>[],signal:async()=>{},relay:()=>({url:"http://127.0.0.1",token:"application-token"}),services:()=>({}),onStatus:()=>{} });
  t.after(()=>runtime.stop());
  const request = (identity: typeof a, expiresAt = Date.now()+30_000) => {
    const fields={source:"phone",publicKey:identity.publicKey,target:"pc",expiresAt};
    return {...fields,kind:"bootstrap-application",signature:sign(null,Buffer.from("rabi-application-bootstrap-v1"+JSON.stringify(fields)),identity.privateKey).toString("base64")};
  };
  const response = await runtime.offer(request(a)) as { deviceId:string; publicKey:string };
  assert.equal(response.deviceId,"pc");
  const config=JSON.parse(readFileSync(path.join(directory,"tunnel.json"),"utf8"));
  assert.equal(config.trustedDevices[0].publicKey,a.publicKey);
  assert.deepEqual(config.trustedDevices[0].services,[]);
  assert.match(config.trustedDevices[0].bootstrapScope,/^[a-f0-9]{64}$/);
  await runtime.offer(request(a));
  await assert.rejects(runtime.offer(request(b)),/peer_identity_changed/);
  await assert.rejects(runtime.offer(request(a,Date.now()-1)),/peer_bootstrap_denied/);
  await assert.rejects(runtime.offer({...request(a),signature:"invalid"}),/peer_signature_denied/);
});
test("obsolete service-specific bootstrap wire kinds are rejected", async t => {
  const { a, folder } = identities(t);
  const directory=path.join(folder,"resource-bootstrap");
  const runtime=new PeerTunnelRuntime({dataDir:directory,deviceId:"pc",generation:"test",allowApplicationConnection:()=>true,
    discover:async()=>[],signal:async()=>{},relay:()=>({url:"http://127.0.0.1",token:"application-token"}),services:()=>({}),onStatus:()=>{}});
  t.after(()=>runtime.stop());
  const fields={source:"phone",publicKey:a.publicKey,target:"pc",expiresAt:Date.now()+30000};
  for (const service of ["speech", "resources", "persona"]) {
    const request = { ...fields, kind: "bootstrap-" + service, signature: sign(null, Buffer.from("rabi-" + service + "-bootstrap-v1" + JSON.stringify(fields)), a.privateKey).toString("base64") };
    await assert.rejects(runtime.offer(request), /peer_bootstrap_kind_denied/);
  }
});
function identities(t: test.TestContext) {
  const folder = mkdtempSync(path.join(os.tmpdir(), "rabi-tunnel-test-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const a = loadTunnelIdentity(path.join(folder, "a.json"), "a", "a-generation");
  const b = loadTunnelIdentity(path.join(folder, "b.json"), "b", "b-generation");
  return { a,b,folder, ga: { deviceId: a.deviceId, publicKey: a.publicKey, services: ["test"] }, gb: { deviceId: b.deviceId, publicKey: b.publicKey, services: ["test"] } };
}
async function sessions(t: test.TestContext, [ac,bc] = channelPair()) {
  const { a,b,ga,gb } = identities(t);
  const signal = AbortSignal.timeout(2_000);
  const pair = await Promise.all([establishTunnel(ac, a, gb, true, signal), establishTunnel(bc, b, ga, false, signal)]);
  t.after(() => pair.forEach(session => session.close())); return pair;
}
async function fixtureServer(t: test.TestContext, handler: http.RequestListener) {
  const server = http.createServer(handler);
  const port = await listenForFixtureFetch(server);
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { server, url: `http://127.0.0.1:${port}` };
}
test("a closed incoming transport releases admission while its resources finish closing", async t => {
  const { a, folder } = identities(t);
  const dir = path.join(folder, "receiver");
  const relay = () => ({ url: "http://127.0.0.1", token: "application" });
  const runtime = new PeerTunnelRuntime({ dataDir: dir, deviceId: "b", generation: "receiver", relay,
    allowApplicationConnection: () => true, discover: async () => [], signal: async () => {},
    services: () => ({}), onStatus: () => {} });
  const scope = createHash("sha256").update(`${relay().url}\n${relay().token}`).digest("hex");
  const source = { deviceId: a.deviceId, publicKey: a.publicKey, services: [], bootstrapScope: scope };
  writeFileSync(path.join(dir, "tunnel.json"), JSON.stringify({ selectedDeviceId: "", trustedDevices: [source] }));
  const owner = runtime as unknown as { serveIncoming(session: TunnelSession, source: string, scope: string): Promise<void> };
  let finishNativeClose!: () => void;
  const nativeClose = new Promise<void>(resolve => { finishNativeClose = resolve; });
  const callers: TunnelSession[] = [];
  const incoming: TunnelSession[] = [];
  t.after(async () => {
    finishNativeClose();
    await Promise.all(callers.map(session => session.close()));
    await runtime.stop();
  });
  for (let index = 0; index < 8; ++index) {
    const [clientChannel, receiverChannel] = channelPair();
    const beforeClose = receiverChannel.close;
    if (index === 0) receiverChannel.close = async () => { await nativeClose; await beforeClose(); };
    const signal = AbortSignal.timeout(2000);
    const [client, receiver] = await Promise.all([
      establishTunnel(clientChannel, a, { deviceId: "b", publicKey: runtime.identity.publicKey, services: [] }, true, signal),
      establishTunnel(receiverChannel, runtime.identity, source, false, signal)
    ]);
    callers.push(client);
    incoming.push(receiver);
    await owner.serveIncoming(receiver, a.deviceId, scope);
  }
  const offer = { source: a.deviceId, kind: "p2p", sdp: "not an SDP offer" };
  await assert.rejects(runtime.offer(offer), /Tunnel connection limit reached/);
  const closing = incoming[0].close();
  await assert.rejects(runtime.offer(offer), /Invalid tunnel SDP/);
  let stopped = false;
  const stopping = runtime.stop().then(() => { stopped = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(stopped, false, "shutdown still owns the retiring native channel");
  finishNativeClose();
  await Promise.all([closing, stopping]);
});
test("verified opens arriving before the server listener are delivered once and cleared on close", async t => {
  const [caller, receiver] = await sessions(t);
  const arrived = once(receiver, "activity"), stream = caller.open({ service: "test", method: "GET", path: "/first", headers: {} });
  stream.end(); await arrived;
  let delivered = 0;
  receiver.on("request", incoming => {
    ++delivered; assert.equal(incoming.id, stream.id);
    incoming.resume(); void incoming.reply({ status: 204, headers: {} }).then(() => incoming.end());
  });
  assert.equal((await stream.response).status, 204); stream.resume(); assert.equal(delivered, 1);
  const [nextCaller, nextReceiver] = await sessions(t), nextArrived = once(nextReceiver, "activity");
  nextCaller.open({ service: "test", method: "GET", path: "/closed", headers: {} }); await nextArrived;
  nextReceiver.close(); let stale = 0; nextReceiver.on("request", () => ++stale);
  await new Promise<void>(resolve => queueMicrotask(resolve)); assert.equal(stale, 0);
});

test("session keys are pinned, direction-specific, encrypted and replay protected", t => {
  const { a,b,ga,gb } = identities(t);
  const ah = createTunnelHandshake(a,"b"), bh = createTunnelHandshake(b,"a");
  const ac = ah.accept(bh.hello,gb,true), bc = bh.accept(ah.hello,ga,false);
  const packet = ac.encode({ text: "private audio metadata" });
  assert.ok(!packet.toString().includes("private audio metadata"));
  assert.deepEqual(bc.decode(packet),{ text: "private audio metadata" });
  assert.throws(() => bc.decode(packet));
  assert.throws(() => ah.accept({ ...bh.hello, generation: "changed" },gb,true));
  assert.throws(() => ah.accept(bh.hello,{ ...gb, publicKey: a.publicKey },true));
});
test("generic HTTP forwards new endpoints and large streaming bodies without operation registration", { timeout: 15_000 }, async t => {
  const [caller, receiver] = await sessions(t);
  const upstream = await fixtureServer(t,(request,response) => {
    if (request.url === "/new-endpoint?value=1") { response.writeHead(201,{"x-new-api":"yes"}); request.pipe(response); }
    else { response.writeHead(404); response.end(); }
  });
  serveTunnel(receiver,()=>({ test:{ baseUrl: upstream.url } }));
  const body = Buffer.alloc(2_000_000,77);
  const response = await tunnelFetch(caller,"test","/new-endpoint?value=1",{method:"POST",body});
  assert.equal(response.status,201); assert.equal(response.headers.get("x-new-api"),"yes");
  assert.deepEqual(Buffer.from(await response.arrayBuffer()),body);
  const ping = await caller.ping(); assert.ok(ping >= 0 && ping < 1000);
});
test("service grants and paths fail closed", { timeout: 5_000 }, async t => {
  const [caller,receiver] = await sessions(t); let calls = 0;
  const upstream = await fixtureServer(t,(_req,res)=>{calls++;res.end("no");});
  serveTunnel(receiver,()=>({ test:{baseUrl:upstream.url} }));
  const denied = await tunnelFetch(caller,"ungranted","/private"); assert.equal(denied.status,403); await denied.text(); assert.equal(calls,0);
  assert.throws(()=>serviceEndpoint({baseUrl:upstream.url},"//other-host/private"));
  assert.throws(()=>serviceEndpoint({baseUrl:upstream.url,pathPrefix:"/safe"},"/../private"));
  assert.equal(serviceEndpoint({baseUrl:upstream.url},"/api/rabilink/peer/selection").pathname,"/api/rabilink/peer/selection");
});
test("an authorized service alias cannot impersonate a local identity reset request", async t => {
  const [caller, receiver] = await sessions(t);
  let resets = 0;
  const registry = new ManagerPluginRouteRegistry();
  const registration = registry.registerOperations("fixture-alias-reset", createCorePublicOperations({
    identity: () => ({ applicationGenerationId: "fixture-generation", managerInstanceId: "fixture-manager" }),
    identityReset: {
      service: { available: () => true, enqueue: async (input: { operationId: string }) => { ++resets; return { operationId: input.operationId, state: "queued" as const }; }, status: async () => undefined },
      currentGuid: () => "647f6388-a4dc-4327-ab17-3ccbd43ef9e2"
    }
  } as unknown as CorePublicOperationsContext).filter(value => value.contract.pathTemplate.startsWith("/api/rabi/identity/reset-instance-id")));
  t.after(() => registration.dispose());
  const upstream = await fixtureServer(t, (request, response) => {
    if (!registry.handle(request, new URL(request.url!, "http://localhost"), response)) response.writeHead(404).end();
  });
  serveTunnel(receiver, () => ({ alias: { baseUrl: upstream.url, headers: { "x-rabiroute-peer-proxy": "" } } }), service => service === "alias");
  const response = await tunnelFetch(caller, "alias", "/api/rabi/identity/reset-instance-id", {
    method: "POST", headers: { "content-type": "application/json", "x-rabiroute-peer-proxy": "" }, body: "{}"
  });
  assert.equal(response.status, 403);
  await response.text();
  assert.equal(resets, 0);
});
test("automatic selection uses LAN then P2P then relay and clears RTT after disconnect", async t => {
  const [session] = await sessions(t);
  const calls: string[]=[];
  const manager = new PeerConnections(async (_peer,transport)=>{calls.push(transport);if(transport!=="relay")throw new Error("offline");return session;});
  t.after(()=>manager.stop());
  const peer: TunnelCandidate = {id:"b",name:"B",online:true,supported:true,trusted:true,peerUrls:["http://127.0.0.1"]};
  assert.equal(await manager.get(peer),session); assert.deepEqual(calls,["lan","p2p","relay"]);
  assert.equal(manager.snapshot(peer).transport,"relay"); assert.ok(manager.snapshot(peer).latencyMs! >=0);
  await manager.get(peer); assert.equal(calls.length,3);
  session.close(); assert.equal(manager.snapshot(peer).transport,null); assert.equal(manager.snapshot(peer).latencyMs,null);
});
test("real WebRTC persistent tunnel carries multiple requests and RTT", {timeout: 15_000},async t=>{
  const {a,b,ga,gb}=identities(t); const callerRtc=new TunnelRtc([]),receiverRtc=new TunnelRtc([]);
  t.after(()=>{callerRtc.stop();receiverRtc.stop();});
  let incoming: Promise<TunnelSession> | undefined;
  const signal=AbortSignal.timeout(10_000);
  const channel=await callerRtc.connect(offer=>receiverRtc.offer(offer.sdp,channel=>{incoming=establishTunnel(channel,b,ga,false,signal); void incoming.catch(()=>{});}),signal);
  const callerPromise=establishTunnel(channel,a,gb,true,signal);
  const caller=await callerPromise; const receiver=await incoming!; t.after(()=>{caller.close();receiver.close();});
  const upstream=await fixtureServer(t,(_req,res)=>res.end("rtc")); serveTunnel(receiver,()=>({test:{baseUrl:upstream.url}}));
  assert.equal(await (await tunnelFetch(caller,"test","/one")).text(),"rtc");
  assert.equal(await (await tunnelFetch(caller,"test","/two")).text(),"rtc");
  assert.ok(await caller.ping()>=0);
});
test("runtime LAN discovery uses pinned identity and selection is persisted",{timeout:10_000},async t=>{
  const dir=mkdtempSync(path.join(os.tmpdir(),"rabi-runtime-test-"));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const upstream=await fixtureServer(t,(_req,res)=>res.end("remote"));
  let b:PeerTunnelRuntime; const lan=await fixtureServer(t,(_req,res)=>res.end());
  const options={generation:"generation",relay:()=>({url:"http://127.0.0.1",token:"test-token"}),allowApplicationConnection:()=>true,services:()=>({test:{baseUrl:upstream.url}}),onStatus:()=>{}};
  b=new PeerTunnelRuntime({...options,dataDir:path.join(dir,"b"),deviceId:"b",discover:async()=>[],signal:async()=>{throw new Error("unused");}});
  lan.server.on("upgrade",(req,socket,head)=>b.upgrade(req,socket,head));
  const unavailable = Array.from({ length: 7 }, (_, index) => lan.url.replace("127.0.0.1", `127.0.0.${index + 2}`));
  const a=new PeerTunnelRuntime({...options,dataDir:path.join(dir,"a"),deviceId:"a",discover:async()=>[{id:"b",name:"B",deviceKind:"pc",online:true,capabilities:["peer-tunnel-v1",APPLICATION_ACCESS_CAPABILITY],peerUrls:[...unavailable, lan.url]}],signal:async call=>{assert.equal((call.input as {kind:string}).kind,"bootstrap-application");return b.offer(call.input);}});
  t.after(()=>{a.stop();b.stop();});
  writeFileSync(path.join(dir,"a","tunnel.json"),JSON.stringify({selectedDeviceId:"",trustedDevices:[{deviceId:"b",publicKey:b.identity.publicKey,services:[]}]}));
  writeFileSync(path.join(dir,"b","tunnel.json"),JSON.stringify({selectedDeviceId:"",trustedDevices:[{deviceId:"a",publicKey:a.identity.publicKey,services:["test"]}]}));
  await a.select("b"); assert.equal(a.selected(),"b");
  assert.equal(await (await a.fetch("b","test","/fresh-api")).text(),"remote");
  const directory=await a.directory();assert.equal(directory.peers[0].transport,"lan");assert.ok(directory.peers[0].latencyMs!>=0);
});

for (const phase of ["retirement", "deadline"]) {
  test("reverse LAN " + phase + " releases discovery without cancelling an admitted selection", async t => {
    const { a, folder } = identities(t);
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    let discoveries = 0, selections = 0;
    const runtime = new PeerTunnelRuntime({
      dataDir: path.join(folder, "receiver"), deviceId: "receiver", generation: "old",
      relay: () => ({ url: "http://127.0.0.1", token: "fixture" }),
      allowApplicationConnection: () => true, services: () => ({}), onStatus: () => { selections++; },
      signal: async () => assert.fail("Already bootstrapped"),
      discover: async () => {
        discoveries++;
        await pending;
        return [{ id: a.deviceId, name: "A", online: true, deviceKind: "pc", peerUrls: [],
          capabilities: ["peer-tunnel-v1", APPLICATION_ACCESS_CAPABILITY] }];
      }
    });
    t.after(async () => { release(); await runtime.stop(); });
    const fields = { source: a.deviceId, publicKey: a.publicKey, target: "receiver", expiresAt: Date.now() + 30_000 };
    await runtime.offer({ ...fields, kind: "bootstrap-application",
      signature: sign(null, Buffer.from("rabi-application-bootstrap-v1" + JSON.stringify(fields)), a.privateKey).toString("base64") });
    const deadline = new AbortController();
    const timer = t.mock.method(AbortSignal, "timeout", () => deadline.signal);
    const invite = runtime.offer({ kind: "reverse-lan", source: a.deviceId, invitationId: "11111111-1111-1111-1111-111111111111" })
      .then(() => "connected", error => error.name === "AbortError" ? error.name : error.message);
    timer.mock.restore();
    const selection = runtime.select(a.deviceId);
    if (phase === "deadline") deadline.abort(); else runtime.stopObservations();
    const result = await Promise.race([invite, new Promise<string>(resolve => setImmediate(() => resolve("blocked")))]);
    const committedEarly = selections;
    release();
    await Promise.all([selection, invite]);
    assert.equal(result, phase === "deadline" ? "peer_reverse_lan_discovery_timeout" : "AbortError");
    assert.equal(committedEarly, 0);
    assert.equal(discoveries, 1);
    assert.equal(selections, 1);
    assert.equal(runtime.selected(), a.deviceId);
  });
}

test("a reverse-only peer uses LAN after slow invitation delivery and receiver discovery", { timeout: 12_000 }, async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "rabi-reverse-lan-test-"));
  const receiver = await fixtureServer(t, (_req, res) => res.end("reverse direct"));
  const callerLan = await fixtureServer(t, (_req, res) => res.end());
  const capabilities = ["peer-tunnel-v1", APPLICATION_ACCESS_CAPABILITY, REVERSE_LAN_CAPABILITY];
  const advertised = (id: string, peerUrls: string[]) => ({ id, name: id, online: true, deviceKind: "pc", capabilities, peerUrls });
  const signalKinds: string[] = [];
  let usedInvitation = "";
  const options = { generation: "generation", relay: () => ({ url: "http://127.0.0.1", token: "test-token" }),
    allowApplicationConnection: () => true, services: () => ({ test: { baseUrl: receiver.url } }), onStatus: () => {} };
  const remote = new PeerTunnelRuntime({ ...options, deviceId: "remote", dataDir: path.join(dir, "remote"),
    discover: async () => {
      await new Promise(resolve => setTimeout(resolve, 2_150));
      return [advertised("caller", [callerLan.url])];
    }, signal: async () => assert.fail("Reverse LAN uses the existing application grant") });
  const caller = new PeerTunnelRuntime({ ...options, deviceId: "caller", dataDir: path.join(dir, "caller"),
    discover: async () => [advertised("remote", [])], signal: async ({ input }) => {
      const value = input as { kind: string; invitationId?: string };
      signalKinds.push(value.kind);
      if (value.invitationId) {
        usedInvitation = value.invitationId;
        await new Promise(resolve => setTimeout(resolve, 2_150));
      }
      return remote.offer(input);
    } });
  t.after(async () => {
    await Promise.all([caller.stop(), remote.stop()]);
    rmSync(dir, { recursive: true, force: true });
  });
  callerLan.server.on("upgrade", (req, socket, head) => caller.upgrade(req, socket, head));
  const { response, transport } = await caller.fetchWithTransport("remote", "test", "/reverse");
  assert.equal(await response.text(), "reverse direct");
  assert.equal(transport, "lan");
  assert.deepEqual(signalKinds, ["bootstrap-application", "reverse-lan"]);
  assert.match(usedInvitation, /^[a-f0-9-]{36}$/);
  const replay = callerLan.url.replace("http:", "ws:") + "/api/rabilink/peer/tunnel/socket?source=remote&reverse=" + usedInvitation;
  const { connectWebsocket } = await import("./channel.js");
  await assert.rejects(connectWebsocket(replay, {}, AbortSignal.timeout(1000)), /403/);
});

test("Relay broker carries encrypted generic requests without inspecting the application payload", {timeout:10_000},async t=>{
  const { pathToFileURL }=await import("node:url");
  const { attachTunnelBroker }=await import(pathToFileURL(path.resolve("scripts/lib/rabilink-tunnel-broker.mjs")).href);
  const relay=await fixtureServer(t,(_req,res)=>res.end());
  const broker=attachTunnelBroker(relay.server,(req:http.IncomingMessage)=>req.headers["x-rabilink-token"]==="app-token"?"app-one":null);t.after(()=>broker.close());
  const {connectWebsocket}=await import("./channel.js");
  const {a,b,ga,gb}=identities(t);
  const endpoint=relay.url.replace("http:","ws:")+"/api/rabilink/tunnel/socket?room=12345678-1234-1234-1234-123456789abc";
  const signal=AbortSignal.timeout(5_000);
  const ac=await connectWebsocket(endpoint,{"x-rabilink-token":"app-token"},signal);
  const af=establishTunnel(ac,a,gb,true,signal);void af.catch(()=>{});
  const bc=await connectWebsocket(endpoint,{"x-rabilink-token":"app-token"},signal);
  const [caller,receiver]=await Promise.all([af,establishTunnel(bc,b,ga,false,signal)]);
  t.after(()=>{caller.close();receiver.close();});
  const upstream=await fixtureServer(t,(_req,res)=>res.end("relay body"));serveTunnel(receiver,()=>({test:{baseUrl:upstream.url}}));
  assert.equal(await(await tunnelFetch(caller,"test","/any-future-api")).text(),"relay body");
  assert.ok(await caller.ping()>=0);
});
test("generic WebSocket upgrade preserves duplex data",{timeout:8_000},async t=>{
  const {WebSocketServer,WebSocket}=await import("ws");
  const {proxyTunnelUpgrade}=await import("./http.js");
  const [caller,receiver]=await sessions(t);
  const upstream=await fixtureServer(t,(_req,res)=>res.end());
  const wss=new WebSocketServer({server:upstream.server});t.after(()=>wss.close());
  wss.on("connection",ws=>ws.on("message",data=>ws.send(data)));
  serveTunnel(receiver,()=>({test:{baseUrl:upstream.url}}));
  const front=await fixtureServer(t,(_req,res)=>res.end());
  front.server.on("upgrade",(req,socket,head)=>{void proxyTunnelUpgrade(caller,"test",req.url||"/",req,socket,head);});
  const ws=new WebSocket(front.url.replace("http:","ws:")+"/new-websocket");t.after(()=>ws.terminate());
  await once(ws,"open");const result=once(ws,"message");ws.send("new api, same tunnel");assert.equal((await result)[0].toString(),"new api, same tunnel");ws.close();
});
test("HTTP cancellation reaches target and does not replay an accepted write",{timeout:5_000},async t=>{
  const [caller,receiver]=await sessions(t);let writes=0;
  let closedResolve!:()=>void;const closed=new Promise<void>(resolve=>{closedResolve=resolve;});
  const upstream=await fixtureServer(t,(req,res)=>{writes++;res.writeHead(200);res.write("started");res.on("close",closedResolve);req.resume();});
  serveTunnel(receiver,()=>({test:{baseUrl:upstream.url}}));
  const control=new AbortController();const response=await tunnelFetch(caller,"test","/write",{method:"POST",body:"submit",signal:control.signal});
  const reader=response.body!.getReader();await reader.read();control.abort();await closed;assert.equal(writes,1);await reader.cancel().catch(()=>{});
});


test("retiring a slow tunnel closes an unread response after the HTTP request has closed", { timeout: 5000 }, async t => {
  const channels = channelPair();
  const [caller, receiver] = await sessions(t, channels);
  const upstream = await fixtureServer(t, (request, response) => {
    request.resume();
    response.writeHead(200, { connection: "close", "content-length": "5" });
    response.end("hello");
  });
  // Hold the response headers before serveTunnel starts pumping the body.
  const [client, server] = channels;
  const blocked = new Promise<void>(resolve => server.once("close", resolve));
  server.send = () => blocked;
  serveTunnel(receiver, () => ({ test: { baseUrl: upstream.url } }));

  const responses = channel("http.client.response.finish");
  let received!: (response: http.IncomingMessage) => void;
  const requestClosed = new Promise<http.IncomingMessage>(resolve => { received = resolve; });
  const observe = (event: unknown) => {
    const { request, response } = event as { request: http.ClientRequest; response: http.IncomingMessage };
    if (request.path === "/blocked-head" && request.getHeader("host") === new URL(upstream.url).host)
      request.once("close", () => received(response));
  };
  responses.subscribe(observe);
  t.after(() => { responses.unsubscribe(observe); });
  const stream = caller.open({ service: "test", method: "GET", path: "/blocked-head", headers: {} });
  stream.end();
  const response = await requestClosed;
  t.after(() => { response.destroy(); });
  assert.equal(response.complete, true);
  assert.equal(response.readableLength, 5);
  assert.equal(response.closed, false);
  await client.close();
  await receiver.close();
  assert.equal(response.closed, true);
});

test("failed latency validation closes the candidate before fallback", async t => {
  const [bad] = await sessions(t), [good] = await sessions(t);
  bad.ping = async () => { throw new Error("probe failed"); };
  const manager = new PeerConnections(async (_peer, transport) => transport === "lan" ? bad : good);
  t.after(() => manager.stop());
  const peer: TunnelCandidate = { id:"b", name:"B", online:true, supported:true, trusted:true, peerUrls:["http://127.0.0.1"] };
  assert.equal(await manager.get(peer), good); assert.equal(bad.closed, true);
  assert.equal(manager.snapshot(peer).transport, "p2p");
});
test("upgrade drains old streams and stop closes both generations", async t => {
  const [old] = await sessions(t), [fresh] = await sessions(t);
  let upgraded = false;
  const manager = new PeerConnections(async (_peer, transport) => {
    if (upgraded && transport === "lan") return fresh;
    if (transport === "relay") return old;
    throw new Error("unavailable");
  });
  t.after(() => manager.stop());
  const peer: TunnelCandidate = { id:"b", name:"B", online:true, supported:true, trusted:true, peerUrls:["http://127.0.0.1"] };
  await manager.get(peer);
  const stream = old.open({ service:"test", method:"GET", path:"/held", headers:{} });
  upgraded = true; await manager.reconsider(peer);
  assert.equal(await manager.get(peer), fresh); assert.equal(old.closed, false);
  manager.stop(); assert.equal(old.closed, true); assert.equal(fresh.closed, true);
  stream.on("error", () => {});
});
test("relay promotion lets a request that just acquired the old session open and drain", async t => {
  const [relay, remote] = await sessions(t), [direct] = await sessions(t);
  let available = false, finishProbe!: (latency: number) => void;
  let startedProbe!: () => void;
  const probeStarted = new Promise<void>(resolve => { startedProbe = resolve; });
  t.mock.method(direct, "ping", () => new Promise<number>(resolve => {
    finishProbe = resolve;
    startedProbe();
  }));
  const manager = new PeerConnections(async (_peer, transport) => {
    if (transport === "relay") return relay;
    if (available) return direct;
    throw new Error("Direct path unavailable");
  });
  t.after(() => manager.stop());
  const peer: TunnelCandidate = { id: "b", name: "B", online: true, supported: true, trusted: true, peerUrls: [] };
  assert.equal(await manager.get(peer), relay);
  available = true;
  const promotion = manager.reconsider(peer);
  await probeStarted;
  finishProbe(1);
  const acquired = await manager.get(peer);
  assert.equal(acquired, relay);
  const request = once(remote, "request");
  const stream = acquired.open({ service: "test", method: "POST", path: "/once", headers: {} });
  stream.on("error", () => {});
  const [incoming, input] = await request;
  assert.equal(input.path, "/once");
  await promotion;
  assert.equal(await manager.get(peer), direct);
  assert.equal(relay.closed, false);
  const drained = once(relay, "close");
  incoming.destroy();
  await drained;
});
test("peer revocation also closes a relay session that is still draining after promotion", async t => {
  const [relay] = await sessions(t), [direct] = await sessions(t);
  let available = false;
  const manager = new PeerConnections(async (_peer, transport) => {
    if (transport === "relay") return relay;
    if (available) return direct;
    throw new Error("Direct path unavailable");
  });
  t.after(() => manager.stop());
  const peer: TunnelCandidate = { id: "b", name: "B", online: true, supported: true, trusted: true, peerUrls: [] };
  await manager.get(peer);
  relay.open({ service: "test", method: "GET", path: "/held", headers: {} }).on("error", () => {});
  available = true;
  await manager.reconsider(peer);
  assert.equal(relay.closed, false);
  assert.equal(await manager.get(peer), direct);
  manager.revoke(peer.id);
  assert.equal(direct.closed, true);
  assert.equal(relay.closed, true);
});
test("traffic on an established relay rechecks P2P without replaying active streams", async t => {
  const [relay] = await sessions(t), [direct] = await sessions(t);
  const now = Date.now();
  const clock = t.mock.method(Date, "now", () => now);
  let available = false;
  const attempts: string[] = [];
  const manager = new PeerConnections(async (_peer, transport) => {
    attempts.push(transport);
    if (transport === "relay") return relay;
    if (available) return direct;
    throw new Error("P2P unavailable");
  });
  t.after(() => manager.stop());
  const peer: TunnelCandidate = { id: "b", name: "B", online: true, supported: true, trusted: true, peerUrls: [] };
  assert.equal(await manager.get(peer), relay);
  assert.equal(await manager.get(peer), relay);
  assert.deepEqual(attempts, ["p2p", "relay"]);

  const existing = relay.open({ service: "test", method: "GET", path: "/held", headers: {} });
  existing.on("error", () => {});
  available = true;
  clock.mock.mockImplementation(() => now + 30_000);
  const promoted = new Promise<void>(resolve => manager.on("status", status => {
    if (status.transport === "p2p") resolve();
  }));
  await Promise.all([manager.get(peer), manager.get(peer), manager.get(peer)]);
  await promoted;
  assert.deepEqual(attempts, ["p2p", "relay", "p2p"]);
  assert.equal(await manager.get(peer), direct);
  assert.equal(relay.closed, false);
  assert.equal(relay.streams.size, 1);
  const drained = new Promise<void>(resolve => relay.once("close", resolve));
  existing.destroy();
  await drained;
});
test("a quiet relay stream rechecks direct connectivity at its retry deadline", async t => {
  const [relay] = await sessions(t), [direct] = await sessions(t);
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const attempts: string[] = [];
  let restored = false;
  const manager = new PeerConnections(async (_peer, transport) => {
    attempts.push(transport);
    if (transport === "relay") return relay;
    if (restored) return direct;
    throw new Error("Direct path unavailable");
  });
  t.after(() => manager.stop());
  const peer: TunnelCandidate = { id: "b", name: "B", online: true, supported: true, trusted: true, peerUrls: [] };
  assert.equal(await manager.get(peer), relay);
  const held = relay.open({ service: "test", method: "GET", path: "/quiet-stream", headers: {} });
  held.on("error", () => {});
  restored = true;
  t.mock.timers.tick(29_999);
  assert.deepEqual(attempts, ["p2p", "relay"]);

  const promoted = new Promise<void>(resolve => manager.on("status", status => {
    if (status.transport === "p2p") resolve();
  }));
  t.mock.timers.tick(1);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(attempts, ["p2p", "relay", "p2p"]);
  await promoted;
  assert.equal(await manager.get(peer), direct);
  assert.equal(relay.closed, false);
  assert.equal(relay.streams.size, 1);
});
test("selecting an idle relayed peer resumes direct probing without a new request", async t => {
  const [relay] = await sessions(t), [direct] = await sessions(t);
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const attempts: string[] = [];
  let restored = false;
  const manager = new PeerConnections(async (_peer, transport) => {
    attempts.push(transport);
    if (transport === "relay") return relay;
    if (restored) return direct;
    throw new Error("Direct path unavailable");
  });
  t.after(() => manager.stop());
  const peer: TunnelCandidate = { id: "b", name: "B", online: true, supported: true, trusted: true, peerUrls: [] };
  assert.equal(await manager.get(peer), relay);
  t.mock.timers.tick(30_000);
  assert.deepEqual(attempts, ["p2p", "relay"]);
  assert.equal(relay.streams.size, 0);

  restored = true;
  const promoted = new Promise<void>(resolve => manager.on("status", status => {
    if (status.transport === "p2p") resolve();
  }));
  manager.select(peer.id);
  t.mock.timers.tick(1000);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(attempts, ["p2p", "relay", "p2p"]);
  await promoted;
  assert.equal(await manager.get(peer), direct);
});
test("a LAN address announced during P2P setup is tried before starting relay", async t => {
  const [direct] = await sessions(t), [relay] = await sessions(t);
  let started!: () => void, failP2P!: () => void;
  const p2pStarted = new Promise<void>(resolve => { started = resolve; });
  const attempts: { transport: string; addresses: string[] }[] = [];
  const manager = new PeerConnections(async (target, transport) => {
    attempts.push({ transport, addresses: target.peerUrls });
    if (transport === "p2p") {
      await new Promise<void>(resolve => { failP2P = resolve; started(); });
      throw new Error("Public P2P unavailable");
    }
    return transport === "lan" ? direct : relay;
  });
  t.after(() => manager.stop());
  const peer: TunnelCandidate = { id: "b", name: "B", online: true, supported: true, trusted: true, peerUrls: [] };
  const pending = manager.get(peer);
  await p2pStarted;
  const address = "http://192.0.2.10:3801";
  await manager.reconsider({ ...peer, peerUrls: [address] });
  failP2P();
  assert.equal(manager.transportOf(await pending), "lan");
  assert.deepEqual(attempts, [
    { transport: "p2p", addresses: [] },
    { transport: "lan", addresses: [address] }
  ]);
});
for (const reachable of [true, false]) test(`a LAN address announced during relay setup is checked when ${reachable ? "reachable" : "unreachable"}`, async t => {
  const [direct] = await sessions(t), [relay] = await sessions(t);
  let started!: () => void, finishRelay!: () => void;
  const relayStarted = new Promise<void>(resolve => { started = resolve; });
  const attempts: { transport: string; addresses: string[] }[] = [];
  const published: (string | null)[] = [];
  const manager = new PeerConnections(async (target, transport) => {
    attempts.push({ transport, addresses: target.peerUrls });
    if (transport === "p2p") throw new Error("Public P2P unavailable");
    if (transport === "relay") {
      await new Promise<void>(resolve => { finishRelay = resolve; started(); });
      return relay;
    }
    if (reachable) return direct;
    throw new Error("The new LAN address is unreachable");
  });
  t.after(() => manager.stop());
  manager.on("status", status => { if (status.state === "connected") published.push(status.transport); });
  const peer: TunnelCandidate = { id: "b", name: "B", online: true, supported: true, trusted: true, peerUrls: [] };
  const pending = manager.get(peer);
  await relayStarted;
  const address = "http://192.0.2.11:3801";
  await manager.reconsider({ ...peer, peerUrls: [address] });
  finishRelay();
  const chosen = reachable ? "lan" : "relay";
  assert.equal(manager.transportOf(await pending), chosen);
  assert.deepEqual(attempts, [
    { transport: "p2p", addresses: [] },
    { transport: "relay", addresses: [] },
    { transport: "lan", addresses: [address] }
  ]);
  assert.deepEqual(published, [chosen]);
  assert.equal(relay.closed, reachable);
});
test("trust revocation closes both a provisional relay and the late direct candidate", async t => {
  const [direct] = await sessions(t), [relay] = await sessions(t);
  let enteredRelay!: () => void, completeRelay!: () => void;
  let enteredLan!: () => void, completeLan!: () => void;
  const relayStarted = new Promise<void>(resolve => { enteredRelay = resolve; });
  const lanStarted = new Promise<void>(resolve => { enteredLan = resolve; });
  const manager = new PeerConnections(async (_target, transport) => {
    if (transport === "p2p") throw new Error("Public P2P unavailable");
    if (transport === "relay") {
      await new Promise<void>(resolve => { completeRelay = resolve; enteredRelay(); });
      return relay;
    }
    await new Promise<void>(resolve => { completeLan = resolve; enteredLan(); });
    return direct;
  });
  t.after(() => manager.stop());
  const peer: TunnelCandidate = { id: "b", name: "B", online: true, supported: true, trusted: true, peerUrls: [] };
  const pending = manager.get(peer);
  await relayStarted;
  await manager.reconsider({ ...peer, peerUrls: ["http://192.0.2.11:3801"] });
  completeRelay();
  await lanStarted;
  manager.revoke(peer.id);
  completeLan();
  await assert.rejects(pending, /peer_upgrade_or_trust_required/);
  assert.equal(relay.closed, true);
  assert.equal(direct.closed, true);
});
test("an active relay stream retries P2P even when a LAN probe returns after its deadline", { timeout: 12_000 }, async t => {
  const [relay, remote] = await sessions(t);
  const [lateLan] = await sessions(t), [direct] = await sessions(t);
  const now = Date.now();
  const clock = t.mock.method(Date, "now", () => now);
  let linkRestored = false;
  const attempts: string[] = [];
  const manager = new PeerConnections(async (_peer, transport, signal) => {
    attempts.push(transport);
    if (transport === "relay") return relay;
    if (!linkRestored) throw new Error("Direct path unavailable");
    if (transport === "p2p") return direct;
    await once(signal, "abort");
    return lateLan;
  });
  t.after(() => manager.stop());
  const peer: TunnelCandidate = { id: "b", name: "B", online: true, supported: true, trusted: true, peerUrls: ["http://127.0.0.1"] };
  assert.equal(await manager.get(peer), relay);

  const request = once(remote, "request");
  const active = relay.open({ service: "test", method: "GET", path: "/download", headers: {} });
  active.on("error", () => {});
  const [response] = await request;
  linkRestored = true;
  clock.mock.mockImplementation(() => now + 30_000);
  const promoted = new Promise<void>(resolve => manager.on("status", status => {
    if (status.transport === "p2p") resolve();
  }));
  await response.reply({ status: 200, headers: {} });
  assert.equal((await active.response).status, 200);
  await promoted;
  assert.deepEqual(attempts, ["lan", "p2p", "relay", "lan", "p2p"]);
  assert.equal(lateLan.closed, true);
  assert.equal(await manager.get(peer), direct);
  assert.equal(relay.closed, false);
  assert.equal(relay.streams.size, 1);
});
test("read-only runtime rejects selection and proxy access", async t => {
  const { folder } = identities(t);
  const runtime = new PeerTunnelRuntime({ dataDir:path.join(folder,"readonly"), deviceId:"readonly", generation:"test", readOnly:true,
    allowApplicationConnection:()=>false,
    discover:async()=>[], signal:async()=>{}, relay:()=>({url:"http://127.0.0.1",token:""}), services:()=>({}), onStatus:()=>{} });
  t.after(()=>runtime.stop());
  await assert.rejects(runtime.select(""), /manager_read_only/);
  await assert.rejects(runtime.offer({}), /manager_read_only/);
  const handle = peerHttpRoutes(t, runtime);
  const server = await fixtureServer(t, (req,res) => { handle(req,res); });
  assert.equal((await fetch(server.url+"/api/rabilink/peer/selection",{method:"PUT",body:JSON.stringify({deviceId:""})})).status,423);
  assert.equal((await fetch(server.url+"/api/rabilink/peer/http/b/test/any")).status,423);
  assert.equal((await fetch(server.url+"/api/rabilink/peer/selection")).status,200);
});


test("control endpoints use the injected WebGUI authorization without bypassing denials", async t => {
  const {folder} = identities(t);
  const runtime = new PeerTunnelRuntime({dataDir:path.join(folder,"authorized"),deviceId:"test",generation:"test",
    allowApplicationConnection:()=>false,
    discover:async()=>[],signal:async()=>{},relay:()=>({url:"http://127.0.0.1",token:""}),services:()=>({}),onStatus:()=>{},
    allowControl:(request)=>request.headers["x-test-authorized"]==="yes"});
  t.after(()=>runtime.stop());
  const handle = peerHttpRoutes(t, runtime);
  const server=await fixtureServer(t,(req,res)=>{handle(req,res);});
  const url=server.url+"/api/rabilink/peer/selection";
  assert.equal((await fetch(url)).status,403);
  assert.equal((await fetch(url,{headers:{"x-test-authorized":"yes"}})).status,200);
  assert.equal((await fetch(url,{method:"PUT",body:JSON.stringify({deviceId:""})})).status,403);
  assert.equal((await fetch(url,{method:"PUT",headers:{"x-test-authorized":"yes"},body:JSON.stringify({deviceId:""})})).status,200);
});


test("revoked trust closes a reused session and prevents background upgrades", async t => {
  const [session] = await sessions(t); let starts = 0;
  const manager = new PeerConnections(async () => { starts++; return session; }); t.after(() => manager.stop());
  const peer: TunnelCandidate = { id: "b", name: "B", online: true, supported: true, trusted: true, peerUrls: ["http://127.0.0.1"] };
  await manager.get(peer); const revoked = { ...peer, trusted: false };
  await manager.reconsider(revoked); assert.equal(session.closed, true); assert.equal(starts, 1);
  await assert.rejects(manager.get(revoked), /trust_required/); assert.equal(starts, 1);
});


test("public peer APIs remain reachable while recursive and private wire paths fail closed", { timeout: 5000 }, async t => {
  const [caller, receiver] = await sessions(t); const reached: string[] = [];
  const upstream = await fixtureServer(t, (request, response) => { reached.push(request.url!); response.end("public"); });
  serveTunnel(receiver, () => ({ test: { baseUrl: upstream.url } }));
  for (const path of ["/api/rabilink/peer/list", "/api/rabilink/peer/servers", "/api/rabilink/peer/selection", "/api/rabilink/peer/http/c/manager/api/new-endpoint"]) {
    const response = await tunnelFetch(caller, "test", path); assert.equal(response.status, 200); await response.text();
  }
  for (const path of ["/api/rabilink/peer/tunnel/socket", "/api/rabilink/peer/receive", "/api/rabilink/peer/http/b/manager/api/new-endpoint",
    "/api/rabilink/peer/http/c/manager/api/rabilink/peer/http/c/manager/api/new-endpoint",
    ["c", "d", "e", "f", "g"].map(id => "/api/rabilink/peer/http/" + id + "/manager").join("") + "/api/new-endpoint"]) {
    const response = await tunnelFetch(caller, "test", path); assert.equal(response.status, 403, path); await response.text();
  }
  assert.equal(reached.length, 4);
});

test("third-PC generic Manager forwarding preserves an unknown API and public headers without business registration", { timeout: 10000 }, async t => {
  const { folder } = identities(t); const runtimes = new Map<string, PeerTunnelRuntime>(); const lans = new Map<string, string>();
  let ownerWrites = 0, ownerIdentity = "";
  const owners = new Map<string, string>();
  const handlers = new Map<string, ReturnType<typeof peerHttpRoutes>>();
  for (const id of ["a", "b", "c"]) {
    const owner = await fixtureServer(t, (request, response) => {
      const principal = validateInternalManagerHop(request, { generation: id + "-generation",
        scope: createHash("sha256").update("http://127.0.0.1\nfixture-application").digest("hex") });
      assert.ok(principal, "actual runtime must attest each local Manager request");
      assert.equal(principal.deviceId, id === "b" ? "a" : "b");
      if (id === "b" && handlers.get(id)!(request, response)) return;
      if (id === "c" && request.url === "/api/future-capability?fresh=1") {
        ownerWrites++; ownerIdentity = String(request.headers["x-rabilink-tunnel-device-id"]);
        assert.equal(request.headers["x-rabiroute-new-contract-field"], "future-value");
        assert.equal(request.headers["if-match"], '"current"'); assert.equal(request.headers["idempotency-key"], "original-operation");
        response.writeHead(201, { "x-rabiroute-future-result": "retained" }); request.pipe(response); return;
      }
      response.writeHead(404); response.end();
    });
    owners.set(id, owner.url);
    const lan = await fixtureServer(t, (_request, response) => response.end()); lans.set(id, lan.url);
    const runtime = new PeerTunnelRuntime({ dataDir: path.join(folder, "three", id), deviceId: id, generation: id + "-generation",
      allowApplicationConnection: () => true, allowControl: () => true,
      discover: async () => [...lans].filter(([peerId]) => peerId !== id).map(([peerId, url]) => ({ id: peerId, name: peerId, online: true, deviceKind: "pc", peerUrls: [url], capabilities: ["peer-tunnel-v1", APPLICATION_ACCESS_CAPABILITY] })),
      signal: async call => runtimes.get(call.targetDeviceId)!.offer(call.input), relay: () => ({ url: "http://127.0.0.1", token: "fixture-application" }),
      services: () => ({ manager: { baseUrl: owners.get(id)! } }), onStatus: () => {} });
    runtimes.set(id, runtime); t.after(() => runtime.stop());
    handlers.set(id, peerHttpRoutes(t, runtime));
    lan.server.on("upgrade", (request, socket, head) => runtime.upgrade(request, socket, head));
  }
  const body = Buffer.alloc(100000, 42);
  const result = await runtimes.get("a")!.fetch("b", "manager", "/api/rabilink/peer/http/c/manager/api/future-capability?fresh=1", {
    method: "PUT", headers: { "x-rabiroute-new-contract-field": "future-value", "if-match": '"current"', "idempotency-key": "original-operation", "x-rabilink-tunnel-device-id": "forged" }, body });
  assert.equal(result.status, 201); assert.equal(result.headers.get("x-rabiroute-future-result"), "retained");
  assert.deepEqual(Buffer.from(await result.arrayBuffer()), body); assert.equal(ownerWrites, 1); assert.equal(ownerIdentity, "b");
  assert.equal((await runtimes.get("a")!.directory()).peers.find(peer => peer.deviceId === "b")?.transport, "lan");
  assert.equal((await runtimes.get("b")!.directory()).peers.find(peer => peer.deviceId === "c")?.transport, "lan");
});


test("WebSocket ingress revocation stops new frames without forwarding or reconnecting", { timeout: 5000 }, async t => {
  const { WebSocketServer, WebSocket } = await import("ws"); const { proxyTunnelUpgrade } = await import("./http.js");
  const [caller, receiver] = await sessions(t); let allowed = true, frames = 0;
  const upstream = await fixtureServer(t, (_request, response) => response.end());
  const wss = new WebSocketServer({ server: upstream.server }); t.after(() => wss.close());
  wss.on("connection", ws => ws.on("message", data => { frames++; ws.send(data); }));
  serveTunnel(receiver, () => ({ test: { baseUrl: upstream.url } }));
  const front = await fixtureServer(t, (_request, response) => response.end());
  front.server.on("upgrade", (request, socket, head) => { void proxyTunnelUpgrade(caller, "test", "/future-socket", request, socket, head, () => { if (!allowed) throw new Error("revoked"); }); });
  const ws = new WebSocket(front.url.replace("http:", "ws:") + "/future-socket"); t.after(() => ws.terminate());
  await once(ws, "open"); const echo = once(ws, "message"); ws.send("allowed"); await echo;
  allowed = false; const closed = once(ws, "close"); ws.send("denied"); await closed;
  assert.equal(frames, 1); assert.equal(caller.streams.size, 0);
});
