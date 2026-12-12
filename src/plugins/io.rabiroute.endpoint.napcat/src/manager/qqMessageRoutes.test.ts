import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import http from "node:http";
import { listenForFixtureFetch, nativeHttpTestFetch } from "../../../../manager/nativeHttpTestClient.js";
import test from "node:test";
import os from "node:os";
import path from "node:path";
import { promises as fs } from "node:fs";
import { createQqMessageOperations, handleQqMessageRoutes, type QqMessageRoutesContext } from "./qqMessageRoutes.js";
import { ManagerPluginRouteRegistry } from "../../../../manager/managerPluginRouteRegistry.js";
import { apiCatalogOpenApi } from "../../../../manager/apiOperationCatalog.js";
import { qqMessageMedia, qqMessageMatches, qqPrivateMessageNeedsHistory, readQqMedia, QQ_MEDIA_MAX_BYTES, qqRead } from "./qqMessageMedia.js";
import type { GatewayDefinition } from "../../../../shared/gatewayConfigModel.js";
import { LanAgentAuthority } from "../../../../manager/lanAgentAuthority.js";
import { evaluateLanAgentRequest } from "../../../../manager/lanAgentRequestAccess.js";
import { markAuthenticatedConnectionRequest } from "../../../../manager/connectionRequestAccess.js";

const definition = { id: "test-route", enabled: true, messageAdapters: ["napcat"],
  napcatInstances: [{ id: "test-instance", enabled: true, httpUrl: "http://127.0.0.1:12345", accessToken: "test-secret" }] } as GatewayDefinition;
const row = { message_id: 123, message_type: "group", group_id: "456", time: 100, user_id: "789",
  message: [{ type: "text", data: { text: "hello" } }, { type: "video", data: { file: "abc.mp4", url: "https://media.qq.com/private-key", thumb: "cover.png" } }] };
const envelope = (data: unknown) => Response.json({ status: "ok", retcode: 0, data });
async function serve(transport: typeof fetch, options: { local?: boolean; route?: (routeId: string) => GatewayDefinition | undefined; authority?: LanAgentAuthority;
  connection?: (request: http.IncomingMessage) => (() => void) | undefined; typed?: boolean } = {}) {
  const context: QqMessageRoutesContext = { local: () => options.local !== false, route: options.route ?? (() => definition), transport,
    json: (reply, status, body) => { reply.writeHead(status, { "content-type": "application/json" }); reply.end(JSON.stringify(body)); } };
  const registry = options.typed ? new ManagerPluginRouteRegistry() : undefined;
  const registration = registry?.registerOperations("qq-read-test", createQqMessageOperations(context));
  const server = http.createServer((request, response) => {
    const url = new URL(request.url!, "http://127.0.0.1");
    if (options.authority) evaluateLanAgentRequest(request, options.authority, true);
    const connectionAuthority = options.connection?.(request);
    if (connectionAuthority) markAuthenticatedConnectionRequest(request, connectionAuthority);
    if (!(registry ? registry.handle(request, url, response) : handleQqMessageRoutes(request, url, response, context, operation => operation))) response.writeHead(404).end();
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  return { base: `http://127.0.0.1:${(server.address() as { port: number }).port}`, registry,
    close: async () => { server.closeAllConnections(); await registration?.dispose(); await new Promise<void>(resolve => server.close(() => resolve())); } };
}
const query = "?routeId=test-route&kind=group&target=456";

test("QQ read keeps two configured NapCat routes and their chosen accounts isolated", async () => {
  const upstreams: string[] = [];
  const second = { ...definition, id: 'second-route', napcatInstances: [
    { id: 'second-instance', enabled: true, httpUrl: 'http://127.0.0.1:12346', accessToken: 'second-fixture', gatewayPort: 0 }] };
  const app = await serve(async url => {
    upstreams.push(new URL(String(url)).port);
    return envelope({ messages: [row] });
  }, { route: id => id === second.id ? second : definition, typed: true });
  try {
    assert.equal((await nativeHttpTestFetch(`${app.base}/api/agent/qq/history${query}&instanceId=second-instance`)).status, 409);
    assert.equal((await nativeHttpTestFetch(`${app.base}/api/agent/qq/history${query}&instanceId=test-instance`)).status, 200);
    assert.equal((await nativeHttpTestFetch(`${app.base}/api/agent/qq/history?routeId=second-route&kind=group&target=456&instanceId=second-instance`)).status, 200);
    assert.deepEqual(upstreams, ['12345', '12346']);
  } finally { await app.close(); }
});

test("history carries cursor, masks upstream URLs and returns usable attachment links", async () => {
  const app = await serve(async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    assert.equal(body.message_seq, "124"); assert.equal(body.count, 20); assert.equal(body.disable_get_url, true);
    assert.equal(init?.redirect, "error");
    return envelope({ messages: [row] });
  });
  try {
    const result = await nativeHttpTestFetch(app.base + "/api/agent/qq/history" + query + "&cursor=124&limit=20");
    assert.equal(result.status, 200);
    const text = await result.text(); assert.ok(!text.includes("private-key")); assert.ok(!text.includes("test-secret"));
    const data = JSON.parse(text).data;
    assert.equal(data.nextCursor, "123"); assert.equal(data.completenessUnknown, true);
    assert.equal(data.entries[0].attachments[0].contentUrl, "/api/agent/qq/messages/123/attachments/0" + query);
    assert.equal(data.entries[0].text, "hello");
  } finally { await app.close(); }
});

test("executable QQ history/message/download share projection schemas and returned attachment indices remain callable past 99", async () => {
  const bytes = Buffer.from("image-content");
  const many = { ...row, message: Array.from({ length: 101 }, (_value, index) => ({ type: "image", data: { file: `item-${index}` } })) };
  const app = await serve(async (url, init) => {
    if (String(url).endsWith("get_group_msg_history")) return envelope({ messages: [many] });
    if (String(url).endsWith("get_msg")) return envelope(many);
    if (String(url).endsWith("get_image")) { assert.deepEqual(JSON.parse(String(init?.body)), { file: "item-100" });
      return envelope({ url: "https://media.qq.com/fixture-image.png", file_size: bytes.length }); }
    return new Response(bytes);
  }, { typed: true });
  try {
    const history = await nativeHttpTestFetch(app.base + "/api/agent/qq/history" + query); assert.equal(history.status, 200);
    const historyData = (await history.json()).data; assert.equal(historyData.entries[0].attachments.length, 101);
    const message = await nativeHttpTestFetch(app.base + "/api/agent/qq/messages/123" + query); assert.equal(message.status, 200);
    const data = (await message.json()).data;
    const link = data.attachments[100].contentUrl; assert.match(link, /\/attachments\/100\?/);
    const media = await nativeHttpTestFetch(app.base + link); assert.equal(media.status, 200);
    assert.deepEqual(Buffer.from(await media.arrayBuffer()), bytes);
    assert.equal(media.headers.get("x-rabiroute-content-sha256"), createHash("sha256").update(bytes).digest("hex"));
    const spec = (await apiCatalogOpenApi(app.registry!.catalogSnapshot())) as { paths: Record<string, any> };
    assert.deepEqual(spec.paths["/api/agent/qq/messages/{messageId}/attachments/{attachmentIndex}"].get.responses["200"]["x-rabiroute-binary"], { minBytes: 1, maxBytes: QQ_MEDIA_MAX_BYTES });
    assert.equal(JSON.stringify(app.registry!.catalogSnapshot()).includes("test-secret"), false);
    assert.equal((await nativeHttpTestFetch(app.base + "/api/agent/qq/history" + query + "&kind=private")).status, 400);
  } finally { await app.close(); }
});

test("expired get_msg falls back to a bounded page anchored on the same message", async () => {
  const actions: string[] = [];
  const app = await serve(async (url, init) => {
    actions.push(String(url));
    if (String(url).endsWith("get_msg")) return Response.json({ status: "failed", retcode: 1, message: "test-secret" });
    assert.equal(JSON.parse(String(init?.body)).message_seq, "123");
    return envelope({ messages: [row] });
  });
  try {
    const result = await nativeHttpTestFetch(app.base + "/api/agent/qq/messages/123" + query);
    assert.equal(result.status, 200); assert.equal((await result.json()).data.messageId, "123");
    assert.equal(actions.length, 2);
  } finally { await app.close(); }
});

test("cold provider IDs recover from one unanchored scoped page and still require the exact target", async () => {
  for (const kind of ["group", "private"] as const) {
    const expected = kind === "group" ? row : { ...row, message_type: "private", user_id: "456" };
    let rows = [expected];
    const calls: Array<Record<string, unknown>> = [];
    const app = await serve(async (url, init) => {
      const body = JSON.parse(String(init?.body));
      calls.push(body);
      if (String(url).endsWith("get_msg") || body.message_seq) return Response.json({ status: "failed", retcode: 200 });
      assert.ok(String(url).endsWith(kind === "group" ? "get_group_msg_history" : "get_friend_msg_history"));
      assert.equal(body[kind === "group" ? "group_id" : "user_id"], "456");
      assert.equal(body.count, 100);
      assert.equal(body.disable_get_url, true);
      return envelope({ messages: rows });
    });
    try {
      const base = app.base + "/api/agent/qq/messages/123" + query.replace("kind=group", `kind=${kind}`);
      const recovered = await nativeHttpTestFetch(base);
      assert.equal(recovered.status, 200);
      assert.equal((await recovered.json()).data.messageId, "123");
      assert.equal(calls.length, 3);
      assert.equal(calls[1].message_seq, "123");
      assert.equal(Object.hasOwn(calls[2], "message_seq"), false);
      rows = [{ ...expected, ...(kind === "group" ? { group_id: "999" } : { user_id: "999" }) }];
      assert.equal((await nativeHttpTestFetch(base)).status, 409);
      rows = [];
      assert.equal((await nativeHttpTestFetch(base)).status, 404);
      assert.equal(calls.length, 9);
    } finally { await app.close(); }
  }
});

test("cold provider recovery retains its original cancellation budget without reading another page", async () => {
  let calls = 0;
  const app = await serve(async () => {
    calls++;
    if (calls === 1) return Response.json({ status: "failed", retcode: 200 });
    throw new DOMException("Cancelled", "AbortError");
  });
  try {
    assert.equal((await nativeHttpTestFetch(app.base + "/api/agent/qq/messages/123" + query)).status, 503);
    assert.equal(calls, 2);
  } finally { await app.close(); }
});

test("download reads actual video bytes returned by get_file, never its thumbnail", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "qq-media-test-"));
  const file = path.join(dir, "video.mp4");
  const bytes = Buffer.from("actual-video-content"); await fs.writeFile(file, bytes);
  const app = await serve(async (url, init) => {
    if (String(url).endsWith("get_msg")) return envelope(row);
    assert.ok(String(url).endsWith("get_file")); assert.deepEqual(JSON.parse(String(init?.body)), { file_id: "abc.mp4" });
    return envelope({ file, file_size: String(bytes.length) });
  });
  try {
    const result = await nativeHttpTestFetch(app.base + "/api/agent/qq/messages/123/attachments/0" + query);
    assert.equal(result.status, 200); assert.deepEqual(Buffer.from(await result.arrayBuffer()), bytes);
    assert.equal(result.headers.get("x-rabiroute-content-sha256"), createHash("sha256").update(bytes).digest("hex"));
    assert.match(result.headers.get("content-disposition")!, /video-1.mp4/);
  } finally { await app.close(); await fs.rm(dir, { recursive: true, force: true }); }
});

test("foreign conversation or message IDs fail closed without downloading", async () => {
  for (const foreign of [{ ...row, group_id: "999" }, { ...row, message_id: 999 }]) {
    let calls = 0;
    const app = await serve(async () => { calls++; return envelope(foreign); });
    try {
      const result = await nativeHttpTestFetch(app.base + "/api/agent/qq/messages/123/attachments/0" + query);
      assert.equal(result.status, 409); assert.equal(calls, 1);
    } finally { await app.close(); }
  }
});

test("remote, relay, duplicate and arbitrary-url requests never reach OneBot", async () => {
  let calls = 0;
  const transport: typeof fetch = async () => { calls++; return envelope(row); };
  const remote = await serve(transport, { local: false });
  const local = await serve(transport);
  try {
    assert.equal((await nativeHttpTestFetch(remote.base + "/api/agent/qq/messages/123" + query)).status, 403);
    assert.equal((await nativeHttpTestFetch(local.base + "/api/agent/qq/messages/123" + query, { headers: { "x-rabilink-tunnel-local": "1" } })).status, 403);
    assert.equal((await nativeHttpTestFetch(local.base + "/api/agent/qq/messages/123" + query, { headers: { "x-rabiroute-peer-proxy": "1" } })).status, 403);
    for (const extra of ["&routeId=other", "&url=http://127.0.0.1/private", "&file=/private", "&limit=101"]) {
      assert.equal((await nativeHttpTestFetch(local.base + "/api/agent/qq/history" + query + extra)).status, 400);
    }
    assert.equal(calls, 0);
  } finally { await remote.close(); await local.close(); }
});

test("enabled authenticated Agent reads public QQ without a Route owner grant and revocation withholds awaited data", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "qq-agent-authority-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const authority = new LanAgentAuthority({ statePath: path.join(root, "authority.json") });
  const credential = authority.enroll(authority.issueBootstrapTicket().ticket, "fixture-node");
  const headers = { authorization: `Bearer ${credential.token}`, "x-rabiroute-agent-id": "fixture-agent" };
  let revoke = false;
  let calls = 0;
  const app = await serve(async () => {
    calls++;
    if (revoke) authority.revokeNode("fixture-node");
    return envelope(row);
  }, { local: false, authority });
  try {
    assert.equal((await nativeHttpTestFetch(app.base + "/api/agent/qq/messages/123" + query, { headers })).status, 200);
    assert.equal((await nativeHttpTestFetch(app.base + "/api/agent/qq/messages/123" + query, { headers: { "x-rabiroute-agent-id": "fixture-agent" } })).status, 403);
    assert.equal(calls, 1);
    revoke = true;
    const result = await nativeHttpTestFetch(app.base + "/api/agent/qq/messages/123" + query, { headers });
    assert.equal(result.status, 403);
    assert.equal((await result.json()).errorCode, "QQ_READ_AUTHORIZATION_REVOKED");
    assert.equal(calls, 2);
  } finally { await app.close(); }
});

test("verified Relay and Peer connections read the same QQ API; spoofed headers and revoked leases withhold results", async () => {
  for (const proxyHeader of ["x-rabiroute-relay-proxy", "x-rabiroute-peer-proxy"]) {
    let enabled = true;
    let revokeDuringRead = false;
    let calls = 0;
    const app = await serve(async () => {
      calls++;
      if (revokeDuringRead) enabled = false;
      return envelope(row);
    }, { local: false, connection: request => request.headers.authorization === "Bearer fixture-verified-connection"
      ? () => { if (!enabled) throw new Error("Connection revoked."); } : undefined });
    const headers = { authorization: "Bearer fixture-verified-connection", "x-rabilink-tunnel-local": "fixture-generation", [proxyHeader]: "1" };
    try {
      assert.equal((await nativeHttpTestFetch(app.base + "/api/agent/qq/messages/123" + query, { headers: { "x-rabilink-tunnel-local": "fixture-generation", [proxyHeader]: "1" } })).status, 403);
      assert.equal(calls, 0);
      assert.equal((await nativeHttpTestFetch(app.base + "/api/agent/qq/messages/123" + query, { headers })).status, 200);
      revokeDuringRead = true;
      const result = await nativeHttpTestFetch(app.base + "/api/agent/qq/messages/123" + query, { headers });
      assert.equal(result.status, 403);
      assert.equal((await result.json()).errorCode, "QQ_READ_AUTHORIZATION_REVOKED");
      assert.equal(calls, 2);
    } finally { await app.close(); }
  }
});

test("route changes while reading withhold the result", async () => {
  let current: GatewayDefinition | undefined = definition;
  const app = await serve(async () => { current = undefined; return envelope(row); }, { route: () => current });
  try { assert.equal((await nativeHttpTestFetch(app.base + "/api/agent/qq/messages/123" + query)).status, 409); }
  finally { await app.close(); }
});

test("empty file path, oversize and arbitrary references yield explicit failures", async () => {
  const endpoint = { httpUrl: "http://127.0.0.1:12345", accessToken: "" };
  const signal = AbortSignal.timeout(1000);
  await assert.rejects(readQqMedia(endpoint, { kind: "video", name: "test", file: "abc" }, signal,
    async () => envelope({ file: "", url: "" })), /QQ_MEDIA_REFERENCE_UNAVAILABLE/);
  await assert.rejects(readQqMedia(endpoint, { kind: "video", name: "test", file: "abc" }, signal,
    async () => envelope({ file_size: QQ_MEDIA_MAX_BYTES + 1 })), /QQ_MEDIA_TOO_LARGE/);
  await assert.rejects(readQqMedia(endpoint, { kind: "video", name: "test", file: "C:\\private" }, signal), /QQ_MEDIA_REFERENCE_UNAVAILABLE/);
  await assert.rejects(qqRead({ httpUrl: "file:///unsupported", accessToken: "" }, "get_msg", {}, signal), /QQ_ENDPOINT_UNSAFE/);
  assert.equal(qqMessageMedia("[CQ:video,file=abc.mp4,url=https://media.qq.com/a&#44;b]")[0].url, "https://media.qq.com/a,b");
});

test("a fresh QQ URL can recover an empty local path without forwarding OneBot credentials", async () => {
  let calls = 0;
  const bytes = Buffer.from("video-url-content");
  const result = await readQqMedia({ httpUrl: "http://127.0.0.1:12345", accessToken: "test-secret" },
    { kind: "video", name: "video.mp4", file: "abc.mp4", url: "https://media.qq.com/video" }, AbortSignal.timeout(1000),
    async (url, init) => {
      calls++;
      if (calls === 1) return envelope({ file: "", url: "" });
      assert.equal(String(url), "https://media.qq.com/video");
      assert.equal(init?.headers, undefined); assert.equal(init?.redirect, "follow");
      return new Response(bytes);
    });
  assert.deepEqual(result, bytes); assert.equal(calls, 2);
});

test("unsupported URL forms and oversized upstream bodies fail before download", async () => {
  for (const data of [{ file: "", url: "file:///unsupported" }, { file: "", url: "https://user:password@media.example/video" }]) {
    let calls = 0;
    await assert.rejects(readQqMedia({ httpUrl: "http://127.0.0.1:12345", accessToken: "test-secret" },
      { kind: "video", name: "video.mp4", file: "abc.mp4" }, AbortSignal.timeout(1000),
      async () => { calls++; return envelope(data); }), /QQ_MEDIA_URL_UNSUPPORTED/);
    assert.equal(calls, 1);
  }
  await assert.rejects(qqRead({ httpUrl: "http://127.0.0.1:12345", accessToken: "test-secret" }, "get_msg", {}, AbortSignal.timeout(1000),
    async () => new Response("small", { headers: { "content-length": String(Number.MAX_SAFE_INTEGER + 1) } })), /QQ_RESPONSE_TOO_LARGE/);
});

test("attachment download follows a real HTTP resource redirect without OneBot credentials", async t => {
  const bytes = Buffer.from("redirected-video");
  const mediaServer = http.createServer((request, response) => {
    assert.equal(request.headers.authorization, undefined);
    if (request.url === "/redirect") { response.writeHead(302, { location: "/video" }); response.end(); }
    else { response.writeHead(200); response.end(bytes); }
  });
  const mediaPort = await listenForFixtureFetch(mediaServer);
  t.after(async () => {
    mediaServer.closeAllConnections();
    await new Promise<void>(resolve => mediaServer.close(() => resolve()));
  });
  const mediaUrl = `http://127.0.0.1:${mediaPort}/redirect`;
  const napcat = http.createServer((request, response) => {
    assert.equal(request.url, "/get_file"); assert.equal(request.headers.authorization, "Bearer fixture");
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ status: "ok", retcode: 0, data: { url: mediaUrl } }));
  });
  const napcatPort = await listenForFixtureFetch(napcat);
  t.after(async () => {
    napcat.closeAllConnections();
    await new Promise<void>(resolve => napcat.close(() => resolve()));
  });
  const result = await readQqMedia({ httpUrl: `http://127.0.0.1:${napcatPort}`, accessToken: "fixture" },
    { kind: "video", name: "video.mp4", file: "video-id" }, AbortSignal.timeout(3000));
  assert.deepEqual(result, bytes);
});

test("configured remote NapCat and returned CDN domains or ports need no additional grant", async () => {
  for (const mediaUrl of ["https://multimedia.nt.qq.com.cn/video", "https://cdn.example:8443/video", "http://127.0.0.1:43210/video"]) {
    let calls = 0;
    const bytes = Buffer.from("video bytes");
    const result = await readQqMedia({ httpUrl: "https://napcat.example:8443", accessToken: "fixture" },
      { kind: "video", name: "video.mp4", file: "video-id" }, AbortSignal.timeout(1000), async (url, options) => {
        if (++calls === 1) { assert.equal(String(url), "https://napcat.example:8443/get_file"); return envelope({ url: mediaUrl }); }
        assert.equal(String(url), mediaUrl); assert.equal(options?.redirect, "follow");
        assert.equal(new Headers(options?.headers).get("authorization"), null);
        return new Response(bytes);
      });
    assert.deepEqual(result, bytes); assert.equal(calls, 2);
  }
});

test("private conversation reads use its exact peer without silently selecting a group", async () => {
  const app = await serve(async (url, init) => {
    assert.ok(String(url).endsWith("get_friend_msg_history"));
    assert.equal(JSON.parse(String(init?.body)).user_id, "456");
    return envelope({ messages: [{ ...row, message_type: "private", group_id: undefined, user_id: "456" }] });
  });
  try { assert.equal((await nativeHttpTestFetch(app.base + "/api/agent/qq/history" + query.replace("kind=group", "kind=private"))).status, 200); }
  finally { await app.close(); }
});


test('QQ directory reads isolate malformed contacts and keep group membership private-chat free', async t => {
  const actions: string[] = [];
  const f = await serve(async (input, init) => {
    const action = new URL(String(input)).pathname; actions.push(action);
    if(action==='/get_group_list')return envelope([{group_id:10001,group_name:'Example group',member_count:3},null,{group_id:'invalid'}]);
    if(action==='/get_friend_list')return envelope([{user_id:20002,nickname:'Example friend',remark:'Friend alias'}]);
    if(action==='/get_login_info')return envelope({user_id:30001,nickname:'Example account',access_token:'never exposed'});
    if(action==='/get_recent_contact'){
      assert.equal(JSON.parse(String(init?.body)).count,50);
      return envelope([{peerUin:'10001',chatType:2,msgTime:'123',lastestMsg:{message:[{type:'text',data:{text:'Latest'}}]}},
        {peerUin:'20003',chatType:1,msgTime:'124',peerName:'Recent contact',lastestMsg:{raw_message:'Private'}},
        {peerUin:'10001',chatType:99,msgTime:'999'},{peerUin:'invalid',chatType:1,msgTime:'999'}]);
    }
    assert.equal(action,'/get_group_member_list');assert.equal(JSON.parse(String(init?.body)).group_id,'10001');
    return envelope([{user_id:20002,nickname:'Member name',card:'Member card',role:'admin'},null,{user_id:'invalid'}]);
  },{typed:true});t.after(f.close);
  const contacts=await (await nativeHttpTestFetch(f.base+'/api/agent/qq/contacts?routeId=test-route')).json() as any;
  assert.deepEqual(contacts.data.entries,[{kind:'group',target:'10001',name:'Example group',memberCount:3,time:123,preview:'Latest'},{kind:'private',target:'20002',name:'Friend alias'},{kind:'private',target:'20003',name:'Recent contact',time:124,preview:'Private'}]);
  assert.deepEqual(contacts.data.account,{userId:'30001',name:'Example account'});
  assert.equal(JSON.stringify(contacts).includes('never exposed'),false);
  const members=await (await nativeHttpTestFetch(f.base+'/api/agent/qq/group-members?routeId=test-route&kind=group&target=10001')).json() as any;
  assert.deepEqual(members.data.entries,[{id:'20002',name:'Member card',role:'admin'}]);
  const count=actions.length;
  assert.equal((await nativeHttpTestFetch(f.base+'/api/agent/qq/group-members?routeId=test-route&kind=private&target=20002')).status,400);
  assert.equal(actions.length,count);
});

test('QQ directory partial failure retains available names and rejects an account change during a member read', async t => {
  let active = {...definition,napcatInstances:definition.napcatInstances!.map(item=>({...item}))};
  let release!:()=>void, entered!:()=>void;
  const wait=new Promise<void>(resolve=>release=resolve), started=new Promise<void>(resolve=>entered=resolve);
  const f=await serve(async input=>{
    const action=new URL(String(input)).pathname;
    if(action==='/get_group_list')return envelope([{group_id:10001,group_name:'Example group'}]);
    if(action==='/get_friend_list')throw new Error('upstream unavailable');
    if(action==='/get_login_info')throw new Error('login info unavailable');
    if(action==='/get_recent_contact')throw new Error('recent contacts unavailable');
    entered();await wait;return envelope([{user_id:20002,nickname:'Member'}]);
  },{typed:true,route:()=>active});t.after(f.close);t.after(release);
  const contacts=await (await nativeHttpTestFetch(f.base+'/api/agent/qq/contacts?routeId=test-route')).json() as any;
  assert.equal(contacts.data.entries.length,1);assert.deepEqual(contacts.data.warnings,['QQ_FRIEND_LIST_UNAVAILABLE','QQ_LOGIN_INFO_UNAVAILABLE','QQ_RECENT_CONTACT_UNAVAILABLE']);
  const pending=nativeHttpTestFetch(f.base+'/api/agent/qq/group-members?routeId=test-route&kind=group&target=10001');
  await started;active={...active};release();const result=await pending;
  assert.equal(result.status,409);assert.equal((await result.json() as any).errorCode,'QQ_READ_ROUTE_CHANGED');
});

test('private history accepts incoming and scoped self-sent messages without exposing another peer', async t => {
  const incoming={...row,message_type:'private',user_id:456,self_id:789,post_type:'message',sender:{user_id:456}};
  const outgoing={...incoming,message_id:124,user_id:789,post_type:'message_sent',sender:{user_id:789}};
  const f=await serve(async()=>envelope({messages:[incoming,outgoing]}));t.after(f.close);
  const response=await nativeHttpTestFetch(f.base+'/api/agent/qq/history?routeId=test-route&kind=private&target=456');
  assert.equal(response.status,200);const data=(await response.json()).data;
  assert.deepEqual(data.entries.map((entry:any)=>entry.sender),['456','789']);
  assert.deepEqual(data.entries.map((entry:any)=>entry.target),['456','456']);
});

test('self-sent private get_msg must prove its ID in the selected peer history before reading media', async t => {
  const outgoing={...row,message_type:'private',user_id:789,self_id:789,post_type:'message_sent',sender:{user_id:789}};
  let selectedRows=[outgoing];let downloads=0;const actions:string[]=[];
  const f=await serve(async(url,init)=>{const action=new URL(String(url)).pathname;actions.push(action);
    if(action==='/get_msg')return envelope(outgoing);
    if(action==='/get_friend_msg_history'){const payload=JSON.parse(String(init?.body));assert.equal(payload.message_seq,'123');assert.equal(payload.count,10);assert.ok(['456','789'].includes(payload.user_id));return envelope({messages:selectedRows});}
    downloads++;return envelope({});});t.after(f.close);
  for(const target of ['456','789']){const response=await nativeHttpTestFetch(f.base+'/api/agent/qq/messages/123?routeId=test-route&kind=private&target='+target);assert.equal(response.status,200);}
  assert.deepEqual(actions,['/get_msg','/get_friend_msg_history','/get_msg','/get_friend_msg_history']);
  selectedRows=[];const missing=await nativeHttpTestFetch(f.base+'/api/agent/qq/messages/123/attachments/0?routeId=test-route&kind=private&target=456');
  assert.equal(missing.status,404);assert.equal((await missing.json()).errorCode,'QQ_MESSAGE_NOT_IN_PAGE');assert.equal(downloads,0);
  selectedRows=[{...outgoing,post_type:'message',user_id:999,sender:{user_id:999}}];
  const foreign=await nativeHttpTestFetch(f.base+'/api/agent/qq/messages/123?routeId=test-route&kind=private&target=456');assert.equal(foreign.status,409);assert.equal((await foreign.json()).errorCode,'QQ_MESSAGE_TARGET_MISMATCH');
});

test('private history isolates malformed self-sent rows and foreign incoming rows while retaining healthy messages', async t=>{
  const outgoing={...row,message_type:'private',user_id:789,self_id:789,post_type:'message_sent',sender:{user_id:789}};
  let selectedRows:any[]=[];const f=await serve(async()=>envelope({messages:selectedRows}),{typed:true});t.after(f.close);
  for(const invalid of [{...outgoing,sender:{user_id:456}},{...outgoing,self_id:undefined},{...outgoing,post_type:'message'},{...outgoing,message_id:'invalid'},
    {...row,message_id:777,message_type:'private',user_id:999,message:'foreign-content'},null,true,[],{...outgoing,message_id:{toString:null}}]){
    selectedRows=[{...row,message_type:'private',user_id:456},invalid];
    const response=await nativeHttpTestFetch(f.base+'/api/agent/qq/history?routeId=test-route&kind=private&target=456');assert.equal(response.status,200);
    const body=await response.json();assert.deepEqual(body.data.entries.map((entry:any)=>entry.messageId),['123']);
    assert.equal(body.data.skippedCount,1);assert.equal(body.data.nextCursor,'123');assert.equal(body.data.cursorStalled,false);assert.equal(body.data.completenessUnknown,true);
    assert.doesNotMatch(JSON.stringify(body),/foreign-content|777/);
  }
});

test('all-invalid history reports stalled incomplete progress without leaking a foreign cursor', async t=>{
  const f=await serve(async()=>envelope({messages:[null,{...row,message_id:777,message_type:'private',user_id:999,message:'foreign-content'}]}),{typed:true});t.after(f.close);
  for(const suffix of ['', '&cursor=123']){
    const response=await nativeHttpTestFetch(f.base+'/api/agent/qq/history?routeId=test-route&kind=private&target=456'+suffix);
    assert.equal(response.status,200);const body=await response.json();assert.deepEqual(body.data.entries,[]);
    assert.equal(body.data.nextCursor,null);assert.equal(body.data.cursorStalled,true);assert.equal(body.data.completenessUnknown,true);assert.equal(body.data.skippedCount,2);
    assert.doesNotMatch(JSON.stringify(body),/foreign-content|777/);
  }
});

test('history cursor uses healthy records and preserves the existing stalled-anchor meaning', async t=>{
  const f=await serve(async()=>envelope({messages:[{...row,message_type:'private',user_id:456},
    {...row,message_id:122,message_type:'private',user_id:456,time:99},
    {...row,message_id:777,message_type:'private',user_id:999,time:1}]}),{typed:true});t.after(f.close);
  const response=await nativeHttpTestFetch(f.base+'/api/agent/qq/history?routeId=test-route&kind=private&target=456&cursor=122');
  assert.equal(response.status,200);const data=(await response.json()).data;
  assert.equal(data.nextCursor,null);assert.equal(data.cursorStalled,true);assert.equal(data.skippedCount,1);assert.equal(data.entries[0].messageId,'123');
});

test('exact history fallback ignores unrelated malformed and foreign rows but still rejects the requested mismatched row', async t=>{
  const healthy={...row,message_type:'private',user_id:456};
  let selectedRows:any[]=[null,true,{message_id:{toString:null}},{...healthy,message_id:777,user_id:999},healthy];
  const f=await serve(async url=>String(url).endsWith('get_msg')?Response.json({status:'failed',retcode:1}):envelope({messages:selectedRows}),{typed:true});t.after(f.close);
  const base=f.base+'/api/agent/qq/messages/123?routeId=test-route&kind=private&target=456';
  const response=await nativeHttpTestFetch(base);assert.equal(response.status,200);assert.equal((await response.json()).data.messageId,'123');
  selectedRows=[{...healthy,message_id:125}, {...healthy,user_id:999}];
  const foreign=await nativeHttpTestFetch(base);assert.equal(foreign.status,409);assert.equal((await foreign.json()).errorCode,'QQ_MESSAGE_TARGET_MISMATCH');
  selectedRows=[{...healthy,message_id:125}, {...healthy,user_id:789,self_id:789,post_type:'message_sent',sender:{user_id:456}}];
  const malformed=await nativeHttpTestFetch(base);assert.equal(malformed.status,409);assert.equal((await malformed.json()).errorCode,'QQ_MESSAGE_TARGET_MISMATCH');
  selectedRows=[null,{...healthy,message_id:125}];
  const absent=await nativeHttpTestFetch(base);assert.equal(absent.status,404);assert.equal((await absent.json()).errorCode,'QQ_MESSAGE_NOT_IN_PAGE');
});

test('QQ identity matchers reject malformed JSON identity values without throwing or coercing arrays', ()=>{
  for(const value of [null,true,123,'text',[],{message_type:'private',message_id:{toString:null},self_id:{toString:null}},
    {...row,message_type:'private',user_id:['456']},{...row,message_id:['123']}]){
    assert.equal(qqMessageMatches(value,'private','456','history'),false);
    assert.equal(qqPrivateMessageNeedsHistory(value),false);
  }
});

test('optional malformed QQ time does not block healthy neighbours or escape through message projection', async t=>{
  const healthy={...row,message_type:'private',user_id:456};
  const malformed={...healthy,message_id:124,time:{toString:null},message:[{type:'text',data:{text:'retain this message'}}]};
  const f=await serve(async url=>String(url).endsWith('get_msg')?envelope(malformed):envelope({messages:[healthy,malformed]}),{typed:true});t.after(f.close);
  const history=await nativeHttpTestFetch(f.base+'/api/agent/qq/history?routeId=test-route&kind=private&target=456');
  assert.equal(history.status,200);const data=(await history.json()).data;
  assert.deepEqual(data.entries.map((entry:any)=>entry.messageId),['123','124']);
  assert.equal(data.entries[0].time,100);assert.equal(Object.hasOwn(data.entries[1],'time'),false);
  assert.equal(data.entries[1].text,'retain this message');assert.equal(data.nextCursor,'123');assert.equal(data.skippedCount,undefined);
  const detail=await nativeHttpTestFetch(f.base+'/api/agent/qq/messages/124?routeId=test-route&kind=private&target=456');
  assert.equal(detail.status,200);const exact=(await detail.json()).data;
  assert.equal(exact.messageId,'124');assert.equal(exact.text,'retain this message');assert.equal(Object.hasOwn(exact,'time'),false);
});

test('QQ optional time preserves numeric and legacy string timestamps while missing or malformed time stays unknown', async t=>{
  let optionalTime:any=100;
  const f=await serve(async()=>envelope({messages:[{...row,message_type:'private',user_id:456,time:optionalTime}]}),{typed:true});t.after(f.close);
  for(const [input,expected] of [[100,100],['100',100],[0,0],['0',0],[null,undefined],[undefined,undefined],['',undefined],[' ',undefined],['unknown',undefined],[true,undefined],[[],undefined],[{toString:null},undefined]] as const){
    optionalTime=input;
    const response=await nativeHttpTestFetch(f.base+'/api/agent/qq/history?routeId=test-route&kind=private&target=456');assert.equal(response.status,200);
    const data=(await response.json()).data;assert.equal(data.entries[0].time,expected);assert.equal(data.entries[0].messageId,'123');
    assert.equal(data.nextCursor,'123');assert.equal(data.cursorStalled,false);assert.equal(data.skippedCount,undefined);
    if(expected===undefined)assert.equal(Object.hasOwn(data.entries[0],'time'),false);
  }
});

test('private self target never treats malformed self-sent records as incoming direct proof', async t=>{
  let value:any={...row,message_type:'private',user_id:789,self_id:789,sender:{user_id:789}};
  let historyReads=0;const f=await serve(async url=>{if(String(url).endsWith('get_msg'))return envelope(value);historyReads++;return envelope({messages:[value]});});t.after(f.close);
  for(const post_type of ['message',undefined,'malformed']){value.post_type=post_type;const response=await nativeHttpTestFetch(f.base+'/api/agent/qq/messages/123?routeId=test-route&kind=private&target=789');assert.equal(response.status,409);}
  value.post_type='message_sent';value.sender={user_id:456};const response=await nativeHttpTestFetch(f.base+'/api/agent/qq/messages/123?routeId=test-route&kind=private&target=789');assert.equal(response.status,409);assert.equal(historyReads,0);
});


test("contacts retain the directory when optional recent contacts fail or return an invalid shape", async t => {
  for (const malformed of [false, true]) {
    const f = await serve(async input => {
      const action = new URL(String(input)).pathname;
      if (action === "/get_group_list") return envelope([{ group_id: 10001, group_name: "Current group" }]);
      if (action === "/get_friend_list") return envelope([{ user_id: 20002, nickname: "Current friend" }]);
      if (action === "/get_login_info") return envelope({ user_id: 30003, nickname: "Current account" });
      if (malformed) return envelope({ invalidRecentShape: true });
      throw new Error("optional recent contacts unavailable");
    }, { typed: true });
    try {
      const response = await nativeHttpTestFetch(f.base + "/api/agent/qq/contacts?routeId=test-route");
      const result = await response.json() as any;
      assert.equal(response.status, 200); assert.equal(result.data.entries.length, 2);
      assert.deepEqual(result.data.warnings, ["QQ_RECENT_CONTACT_UNAVAILABLE"]);
      assert.equal(result.data.account.userId, "30003");
    } finally { await f.close(); }
  }
});

test("one unavailable contact section does not discard another valid directory section", async t => {
  const f = await serve(async input => {
    const action = new URL(String(input)).pathname;
    if (action === "/get_group_list") throw new Error("group list unavailable");
    if (action === "/get_friend_list") return envelope([{ user_id: 20002, nickname: "Available friend" }]);
    if (action === "/get_login_info") return envelope({ user_id: 30003 });
    return envelope([]);
  }, { typed: true }); t.after(f.close);
  const response = await nativeHttpTestFetch(f.base + "/api/agent/qq/contacts?routeId=test-route");
  const result = await response.json() as any;
  assert.equal(response.status, 200); assert.equal(result.data.entries.length, 1);
  assert.equal(result.data.entries[0].kind, "private");
  assert.deepEqual(result.data.warnings, ["QQ_GROUP_LIST_UNAVAILABLE"]);
});

test("contacts expose the original read timeout when every upstream request is aborted", async t => {
  const previous = process.env.RABIROUTE_QQ_READ_TIMEOUT_MS;
  process.env.RABIROUTE_QQ_READ_TIMEOUT_MS = "30";
  t.after(() => { if (previous === undefined) delete process.env.RABIROUTE_QQ_READ_TIMEOUT_MS; else process.env.RABIROUTE_QQ_READ_TIMEOUT_MS = previous; });
  const f = await serve(async (_input, init) => new Promise<Response>((_resolve, reject) => {
    const signal = init?.signal;
    if (signal?.aborted) { reject(signal.reason); return; }
    signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
  }), { typed: true }); t.after(f.close);
  const response = await nativeHttpTestFetch(f.base + "/api/agent/qq/contacts?routeId=test-route");
  const result = await response.json() as any;
  assert.equal(response.status, 503); assert.equal(result.errorCode, "QQ_READ_TIMEOUT");
});

test("an optional recent-contact timeout retains completed group/friend/account sections", async t => {
  const previous = process.env.RABIROUTE_QQ_READ_TIMEOUT_MS;
  process.env.RABIROUTE_QQ_READ_TIMEOUT_MS = "30";
  t.after(() => { if (previous === undefined) delete process.env.RABIROUTE_QQ_READ_TIMEOUT_MS; else process.env.RABIROUTE_QQ_READ_TIMEOUT_MS = previous; });
  const f = await serve(async (input, init) => {
    const action = new URL(String(input)).pathname;
    if (action === "/get_group_list") return envelope([{ group_id: 10001, group_name: "Available group" }]);
    if (action === "/get_friend_list") return envelope([{ user_id: 20002, nickname: "Available friend" }]);
    if (action === "/get_login_info") return envelope({ user_id: 30003 });
    return new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (signal?.aborted) { reject(signal.reason); return; }
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  }, { typed: true }); t.after(f.close);
  const response = await nativeHttpTestFetch(f.base + "/api/agent/qq/contacts?routeId=test-route");
  const result = await response.json() as any;
  assert.equal(response.status, 200); assert.equal(result.data.entries.length, 2);
  assert.deepEqual(result.data.warnings, ["QQ_RECENT_CONTACT_UNAVAILABLE"]);
  assert.equal(result.data.account.userId, "30003");
});
