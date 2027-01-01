import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { EventEmitter } from "node:events";
import https from "node:https";
import { createServer } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { test } from "node:test";
import { createModelCallHistory } from "../../io.rabiroute.manager.video/modelCallStore.mjs";
import { discoverDshCodexModels, generateWithDshCodex, readDshCodexQuota, searchWithDshCodex } from "./codex-dsh-http.mjs";
import { refreshSubscriptionAccount } from "./subscription-oauth.mjs";
import { createMachineQuotaProxy, readSubscriptionText, requireCodexProxy, withSubscriptionResponse } from "./subscription-responses-http.mjs";

const event = obj => "data: " + JSON.stringify(obj) + "\n\n";

test("only an interrupted stream permits recovery, never an explicit provider rejection", async () => {
  const delta = event({ type:"response.output_text.delta", delta:"<svg>" });
  for (const type of ['response.failed','response.incomplete','error']) {
    await assert.rejects(readSubscriptionText(Readable.from([delta, event({type})])),
      { message:'MODEL_SERVICE_LLM_INCOMPLETE', retryable:false });
  }
  await assert.rejects(readSubscriptionText(Readable.from([delta])),
    error => error.message === 'MODEL_SERVICE_LLM_INCOMPLETE' && error.retryable !== false);
});

test("a final message corrects the public preview in output order without duplicating text or confirming EOF", async () => {
  const done = (output_index, item) => event({ type: "response.output_item.done", output_index, item });
  const message = text => ({ type: "message", content: [{ type: "output_text", text }] });
  const previews = [];
  await assert.rejects(readSubscriptionText(Readable.from([
    done(0, { ...message("private"), role: "user" }),
    done(0, { type: "reasoning", content: [{ type: "output_text", text: "private" }] }),
    done(0, { type: "function_call", name: "lookup", arguments: "private" }),
    done(2, message("</svg>")),
    event({ type: "response.output_text.delta", output_index: 1, delta: "<sv" }),
    done(1, { ...message("<svg>"), role: "assistant" }),
    done(1, message("<svg>")),
  ]), text => previews.push(text)), /MODEL_SERVICE_LLM_INCOMPLETE/);
  assert.deepEqual(previews, ["</svg>", "<sv</svg>", "<svg></svg>"]);

  const tooLarge = Readable.from([done(0, message("four"))]);
  await assert.rejects(readSubscriptionText(tooLarge, assert.fail, undefined, undefined, 3),
    /MODEL_SERVICE_LLM_OUTPUT_LIMIT/);
});

test("subscription text retains the final usage snapshot with cached input included only once", async () => {
  const samples = [];
  const reported = {
    type: "response.completed",
    response: { usage: { input_tokens: 400, input_tokens_details: { cached_tokens: 300 }, output_tokens: 50 } }
  };
  const answer = await readSubscriptionText(Readable.from([
    event({ type: "response.output_text.delta", delta: "Hello" }),
    event(reported), event(reported)
  ]), undefined, sample => samples.push(sample));
  assert.equal(answer, "Hello");
  assert.deepEqual(samples, [{ inputTokens: 400, outputTokens: 50, cachedTokens: 300, uncachedTokens: 100, measuredCacheInput: 400 }]);
});

test("records reported usage once on a failed call without changing the error", async t => {
  const parent = await realpath(tmpdir());
  const state = await mkdtemp(join(parent, "rabi-subscription-usage-test-"));
  const history = createModelCallHistory(state, error => { throw error; });
  t.after(async () => {
    history.close();
    assert.equal(dirname(await realpath(state)), parent);
    await rm(state, { recursive: true, force: true });
  });
  const fixture = event({ type: "response.incomplete", response: { usage: { output_tokens: 17 } } });
  let usage;
  await assert.rejects(history.track({ source: "workbench", kind: "llm", model: "example" },
    () => readSubscriptionText(Readable.from([fixture, fixture]), undefined, sample => { usage = sample; }),
    { usage: () => usage }), /MODEL_SERVICE_LLM_INCOMPLETE/);
  const [row, duplicate] = history.list({ limit: 2 });
  assert.equal(row.status, "failed");
  assert.deepEqual(row.usage, { outputTokens: 17 });
  assert.equal(duplicate, undefined);
});

const quotaUrl = "https://chatgpt.com/backend-api/wham/usage";
const fixtureProxy = "http://fixture.invalid:3128";

test("quota respects destination bypass and prefers valid process settings without touching the registry", async () => {
  let registryReads = 0;
  const lookup = createMachineQuotaProxy({ readUserProxy: () => { registryReads++; } });
  assert.equal(await lookup(quotaUrl, { env: { HTTPS_PROXY: fixtureProxy } }), fixtureProxy);
  assert.equal(await lookup(quotaUrl, { env: { HTTPS_PROXY: "http://", https_proxy: fixtureProxy } }), fixtureProxy);
  assert.equal(await lookup(quotaUrl, { env: { HTTPS_PROXY: "http://", HTTP_PROXY: fixtureProxy }, strict: true }), undefined);
  assert.equal(await lookup(quotaUrl, { env: { HTTP_PROXY: fixtureProxy, NO_PROXY: "localhost,127.0.0.1,chatgpt.com:80" } }), fixtureProxy);
  assert.equal(await lookup(quotaUrl, { env: { HTTPS_PROXY: fixtureProxy, NO_PROXY: "chatgpt.com:443" } }), undefined);
  assert.equal(await lookup("https://quota.example.test/", { env: { no_proxy: ".example.test" } }), undefined);
  assert.equal(await lookup("https://[::1]:8443/", { env: { NO_PROXY: "[::1]:8443" } }), undefined);
  assert.equal(await lookup(quotaUrl, { env: { NO_PROXY: "*" } }), undefined);
  assert.equal(registryReads, 0);
});

test("quota shares an asynchronous lookup, then refreshes an expired registry result", async () => {
  let registryReads = 0;
  let now = 1_000;
  let finishFirst;
  const firstRead = new Promise(resolve => { finishFirst = resolve; });
  const updated = "https://updated.invalid:3128";
  const lookup = createMachineQuotaProxy({ now: () => now, readUserProxy: () => ++registryReads === 1 ? firstRead : updated });
  const first = lookup(quotaUrl, { env: {} });
  const second = lookup(quotaUrl, { env: {} });
  assert.equal(registryReads, 0);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(registryReads, 1);
  finishFirst(fixtureProxy);
  assert.deepEqual(await Promise.all([first, second]), [fixtureProxy, fixtureProxy]);
  assert.equal(await lookup(quotaUrl, { env: {} }), fixtureProxy);
  now += 30_001;
  assert.equal(await lookup(quotaUrl, { env: {} }), updated);
  assert.equal(registryReads, 2);
});

test("canceling one quota waiter leaves the other waiter and fallback cache intact", async () => {
  const cancellation = new AbortController();
  let finish;
  let registryReads = 0;
  let now = 1_000;
  const shared = new Promise(resolve => { finish = resolve; });
  const lookup = createMachineQuotaProxy({ now: () => now, readUserProxy: () => ++registryReads === 1 ? shared : fixtureProxy });
  const first = lookup(quotaUrl, { env: {}, signal: cancellation.signal });
  const second = lookup(quotaUrl, { env: {} });
  cancellation.abort();
  await assert.rejects(first, { name: "AbortError" });
  await assert.rejects(() => lookup(quotaUrl, { env: {}, signal: cancellation.signal }), { name: "AbortError" });
  finish("invalid");
  assert.equal(await second, undefined);
  assert.equal(await lookup(quotaUrl, { env: {} }), undefined);
  assert.equal(registryReads, 1);
  now += 5_001;
  assert.equal(await lookup(quotaUrl, { env: {} }), fixtureProxy);
  assert.equal(registryReads, 2);
});

test("an explicit user HTTPS proxy takes precedence over manual Windows settings", async () => {
  const calls = [];
  const lookup = createMachineQuotaProxy({
    async readRegistryValue(...args) { calls.push(args); return fixtureProxy; },
  });
  const result = lookup(quotaUrl, { env: {} });
  assert.deepEqual(calls, []);
  assert.equal(await result, fixtureProxy);
  assert.deepEqual(calls, [["Environment", "HTTPS_PROXY"]]);
});

test("Windows manual proxy is read once for concurrent imported accounts and respects bypass per destination", async () => {
  const calls = [];
  let enabled = 1;
  let server = '127.0.0.1:3128';
  let now = 0;
  const lookup = createMachineQuotaProxy({
    now: () => now,
    async readRegistryValue(...args) {
      calls.push(args);
      return { ProxyEnable: enabled, ProxyServer: server, ProxyOverride: "<local>;*.example.test;chatgpt.com:80" }[args[1]];
    },
  });
  const read = (url = quotaUrl) => lookup(url, { env: {} });
  const results = await Promise.all(Array.from({ length: 11 }, () => read()));
  assert.deepEqual(results, Array(11).fill("http://127.0.0.1:3128"));
  assert.equal(await read("https://quota.example.test/"), undefined);
  assert.equal(await read("https://intranet/"), undefined);
  assert.equal(await lookup(quotaUrl, { env: { NO_PROXY: "chatgpt.com" } }), undefined);
  const key = "Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings";
  assert.deepEqual(calls, [
    ["Environment", "HTTPS_PROXY"], [key, "ProxyEnable", true], [key, "ProxyServer"], [key, "ProxyOverride"],
  ]);
  now += 30_001;
  server = 'http=127.0.0.1:8123;https=127.0.0.1:8443';
  assert.equal(await read(), "http://127.0.0.1:8443");
  now += 30_001;
  enabled = 0;
  assert.equal(await read(), undefined);
  assert.deepEqual(calls.slice(-2), [["Environment", "HTTPS_PROXY"], [key, "ProxyEnable", true]]);
  now += 5_001;
  enabled = 1;
  server = 'http=127.0.0.1:8123';
  assert.equal(await read(), undefined);
});

test("concurrent registry readers share one deadline and a late result cannot replace the next lookup", async t => {
  const expired = new AbortController();
  const budgets = [];
  t.mock.method(AbortSignal, "timeout", ms => {
    budgets.push(ms);
    return budgets.length === 1 ? expired.signal : new AbortController().signal;
  });
  let now = 0, reads = 0;
  const late = Promise.withResolvers();
  const lookup = createMachineQuotaProxy({
    now: () => now,
    readRegistryValue: () => ++reads === 1 ? late.promise : fixtureProxy,
  });
  const read = () => lookup(quotaUrl, { env: {}, strict: true });
  const pending = Promise.all([read(), read()]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 1);
  assert.deepEqual(budgets, [3000]);
  expired.abort();
  assert.deepEqual(await pending, [undefined, undefined]);
  assert.equal(await read(), undefined);
  assert.equal(reads, 1);
  now += 5_001;
  assert.equal(await read(), fixtureProxy);
  late.resolve("http://late.invalid:3128");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(await read(), fixtureProxy);
  assert.deepEqual(budgets, [3000, 3000]);
  assert.equal(reads, 2);
});

test("an unreadable Windows proxy or bypass list blocks Codex instead of allowing direct traffic", async t => {
  const previous = process.env.NO_PROXY;
  process.env.NO_PROXY = "localhost";
  t.after(() => {
    if (previous === undefined) delete process.env.NO_PROXY; else process.env.NO_PROXY = previous;
  });
  for (const failAt of ["HTTPS_PROXY", "ProxyEnable", "ProxyServer", "ProxyOverride"]) {
    const calls = [];
    const lookup = createMachineQuotaProxy({
      async readRegistryValue(_, name) {
        calls.push(name);
        if (name === failAt) throw Error("registry unavailable");
        return { ProxyEnable: 1, ProxyServer: "fixture.invalid:3128" }[name];
      },
    });
    await assert.rejects(requireCodexProxy(quotaUrl, undefined, undefined, (url, options) =>
      lookup(url, { ...options, env: {} })), { message: "MODEL_SERVICE_CODEX_PROXY_REQUIRED" });
    assert.ok(calls.includes(failAt));
  }
});

test("Codex renewal follows the same TLS and network settings as model and quota reads", async t => {
  const environment = { HTTPS_PROXY: process.env.HTTPS_PROXY, NO_PROXY: process.env.NO_PROXY };
  process.env.HTTPS_PROXY = fixtureProxy;
  process.env.NO_PROXY = "unrelated.invalid";
  const calls = [], efforts = [];
  const request = t.mock.method(https, "request", (url, options, callback) => {
    const { pathname } = new URL(url);
    calls.push({ path: pathname, proxy: options.agent?.proxy?.hostname });
    if (options.agent.proxy.hostname === 'secure.invalid') {
      assert.equal(options.agent.secureProxy, true);
      assert.equal(options.agent.proxy.rejectUnauthorized, true);
      assert.equal(options.agent.proxy.servername, 'secure.invalid');
      assert.equal(options.agent.proxy.port, 443);
      assert.deepEqual(options.agent.proxy.ALPNProtocols, ['http/1.1']);
    }
    assert.equal(options.rejectUnauthorized, true);
    if (pathname.endsWith('/oauth/token')) assert.equal(options.headers.authorization, undefined);
    const pending = new EventEmitter();
    pending.end = body => {
      if (pathname.endsWith("/responses") && !JSON.parse(body).tools) efforts.push(JSON.parse(body).reasoning);
      const data = pathname.endsWith("/models") ? { models: [] }
        : pathname.endsWith("/oauth/token") ? { access_token: "fixture", expires_in: 3600 }
        : {};
      const stream = event({type: 'response.completed', response: {output: [
        { type: 'web_search_call', status: 'completed', action: {sources: [{url:'https://example.org/source'}]} },
        { type: 'message', content: [{type:'output_text',text:'completed answer'}] }
      ]}});
      const response = Readable.from([pathname.endsWith('/responses') ? stream : JSON.stringify(data)]);
      response.statusCode = 200;
      response.headers = {};
      callback(response);
    };
    return pending;
  });
  syncBuiltinESMExports();
  t.after(() => {
    request.mock.restore();
    syncBuiltinESMExports();
    for (const [key, value] of Object.entries(environment)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  await readDshCodexQuota({});
  await discoverDshCodexModels({});
  await refreshSubscriptionAccount("codex", { refreshToken: "fixture" });
  await refreshSubscriptionAccount("codex", { refreshToken: "fixture", proxyUrl: "http://account.invalid:3128" });
  await readDshCodexQuota({ proxyUrl: "http://account.invalid:3128" });
  await readDshCodexQuota({ proxyUrl: "https://secure.invalid" });
  await discoverDshCodexModels({ proxyUrl: "http://account.invalid:3128" });
  const search = account => searchWithDshCodex(account, 'model', 'query');
  assert.equal((await search({})).summary, 'completed answer');
  assert.equal(await generateWithDshCodex({}, 'model', 'request', []), 'completed answer');
  await search({proxyUrl: 'http://account.invalid:3128'});
  await generateWithDshCodex({}, 'model', 'request', [], undefined, undefined, undefined, 'high');
  assert.deepEqual(efforts, [undefined, { effort: 'high' }]);
  const blocked = { message: 'MODEL_SERVICE_CODEX_PROXY_REQUIRED' };
  await assert.rejects(search({proxyUrl:'invalid'}), blocked);
  process.env.NO_PROXY = 'chatgpt.com:443,auth.openai.com';
  await assert.rejects(refreshSubscriptionAccount("codex", { refreshToken: "fixture" }), blocked);
  await assert.rejects(readDshCodexQuota({}), blocked);
  await assert.rejects(discoverDshCodexModels({}), blocked);
  await assert.rejects(search({}), blocked);
  await assert.rejects(generateWithDshCodex({}, 'model', 'request', []), blocked);
  await assert.rejects(search({proxyUrl: 'http://account.invalid:3128'}), blocked);
  await assert.rejects(withSubscriptionResponse('CODEX', quotaUrl, {}, undefined, () => {}), blocked);
  assert.deepEqual(calls, [
    { path: "/backend-api/wham/usage", proxy: "fixture.invalid" },
    { path: "/backend-api/codex/models", proxy: "fixture.invalid" },
    { path: "/oauth/token", proxy: "fixture.invalid" },
    { path: "/oauth/token", proxy: "account.invalid" },
    { path: "/backend-api/wham/usage", proxy: "account.invalid" },
    { path: "/backend-api/wham/usage", proxy: "secure.invalid" },
    { path: "/backend-api/codex/models", proxy: "account.invalid" },
    { path: "/backend-api/codex/responses", proxy: "fixture.invalid" },
    { path: "/backend-api/codex/responses", proxy: "fixture.invalid" },
    { path: "/backend-api/codex/responses", proxy: "account.invalid" },
    { path: "/backend-api/codex/responses", proxy: "fixture.invalid" },
  ]);
});

test('Codex needs a usable proxy even when discovery fails, and honours cancellation', async () => {
  const blocked = { message: 'MODEL_SERVICE_CODEX_PROXY_REQUIRED' };
  for (const lookup of [() => undefined, () => 'socks://localhost:1', () => 'http://localhost:0',
    async () => { throw Error('unavailable settings'); }]) {
    await assert.rejects(requireCodexProxy(quotaUrl, undefined, undefined, lookup), blocked);
  }
  const signal = AbortSignal.abort();
  await assert.rejects(requireCodexProxy(quotaUrl, signal), { name: 'AbortError' });
});

test('a refused or rejected CONNECT cannot reach the origin or invalidate an account', async t => {
  const proxy = createServer();
  const tunnels = [];
  proxy.on('connect', (req, socket, head) => {
    tunnels.push([req.url, !!req.headers.authorization, head.length]);
    socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n');
  });
  await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
  const port = proxy.address().port;
  const original = https.request, bypass = process.env.NO_PROXY;
  process.env.NO_PROXY = 'localhost';
  const attempts = [];
  const guard = t.mock.method(https, 'request', (url, options, done) => {
    attempts.push(options.agent?.proxy?.port);
    if (options.agent?.proxy?.host !== '127.0.0.1' || options.agent.proxy.port !== port)
      throw Error('Only the loopback proxy is allowed in this test');
    return original(url, options, done);
  });
  syncBuiltinESMExports();
  t.after(() => {
    proxy.close();
    guard.mock.restore(); syncBuiltinESMExports();
    if (bypass === undefined) delete process.env.NO_PROXY; else process.env.NO_PROXY = bypass;
  });
  const account = { proxyUrl: 'http://127.0.0.1:' + port, accountId: 'example', accessToken: 'fixture', refreshToken: 'fixture' };
  const unavailable = { message: 'MODEL_SERVICE_CODEX_PROXY_UNAVAILABLE', quotaIssue: 'proxy_unavailable' };
  await assert.rejects(refreshSubscriptionAccount('codex', account, AbortSignal.timeout(3000)), unavailable);
  await assert.rejects(readDshCodexQuota(account, AbortSignal.timeout(3000)), { ...unavailable, retryable:false });
  await new Promise(resolve => proxy.close(resolve));
  await assert.rejects(generateWithDshCodex(account, 'model', 'test', [], AbortSignal.timeout(3000)), unavailable);
  assert.deepEqual(tunnels, [['auth.openai.com:443', false, 0], ['chatgpt.com:443', false, 0]]);
  assert.deepEqual(attempts, [port, port, port]);
});

test('quota retries a dropped CONNECT tunnel once on the same proxy, never a renewal or generation', async t => {
  const proxy = createServer();
  const targets = [];
  proxy.on('connect', (req, socket) => {
    targets.push(req.url);
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    socket.once('data', () => socket.end()); // Drop the TLS ClientHello like an upstream dial timeout.
  });
  await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
  t.after(() => proxy.close());
  const account = { proxyUrl: 'http://127.0.0.1:' + proxy.address().port, accountId: 'fixture', refreshToken: 'fixture' };
  const unavailable = { quotaIssue: 'proxy_unavailable' };
  await assert.rejects(readDshCodexQuota(account, AbortSignal.timeout(3000)), unavailable);
  await assert.rejects(refreshSubscriptionAccount('codex', account, AbortSignal.timeout(3000)), unavailable);
  await assert.rejects(generateWithDshCodex(account, 'model', 'test', [], AbortSignal.timeout(3000)), unavailable);
  assert.deepEqual(targets, ['chatgpt.com:443', 'chatgpt.com:443', 'auth.openai.com:443', 'chatgpt.com:443']);
});

test('quota recovers live data only after a transient handshake failure and respects the original deadline', async t => {
  const account = { proxyUrl: fixtureProxy, accountId: 'fixture' };
  const attempts = [];
  let mode;
  const mock = t.mock.method(https, 'request', (url, options, callback) => {
    const req = new EventEmitter();
    req.end = () => {
      attempts.push([url, options.agent.proxy.hostname, options.signal, options.rejectUnauthorized]);
      req.socket = Object.assign(new EventEmitter(), { encrypted: true });
      req.emit('socket', req.socket);
      if (mode === 'recover' && attempts.length === 2) {
        const response = Readable.from([JSON.stringify({ rate_limit: { primary_window: { used_percent: 25 } } })]);
        callback(Object.assign(response, { statusCode: 200, socket: req.socket }));
        return;
      }
      if (mode === 'connected') req.socket.emit('secureConnect');
      const code = mode === 'cert' ? 'CERT_HAS_EXPIRED' : 'ETIMEDOUT';
      req.emit('error', Object.assign(Error('transport'), { code }));
    };
    return req;
  });
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
  const signal = AbortSignal.timeout(3000);
  mode = 'recover';
  const live = await readDshCodexQuota(account, signal);
  assert.equal(live[0].windows[0].remainingPercent, 75);
  assert.deepEqual(attempts, Array(2).fill([quotaUrl, 'fixture.invalid', signal, true]));
  mode = 'cert';
  await assert.rejects(readDshCodexQuota(account, signal), { quotaIssue: 'proxy_unavailable' });
  mode = 'connected';
  await assert.rejects(readDshCodexQuota(account, signal), { code: 'ETIMEDOUT' });
  mode = 'cancel';
  await assert.rejects(readDshCodexQuota(account, AbortSignal.timeout(25)), { name: 'TimeoutError' });
  assert.equal(attempts.length, 5);
});

test('stream reports only provider tool labels and public output', async () => {
  const events = [
    {type:'response.output_item.added',output_index:0,item:{type:'reasoning',text:'private'}},
    {type:'response.output_item.added',output_index:1,item:{type:'function_call',name:'lookup',arguments:'private'}},
    {type:'response.output_item.done',output_index:1,item:{type:'function_call',name:'lookup',status:'completed'}},
    {type:'response.output_text.delta',output_index:2,delta:'visible'},
    {type:'response.completed',response:{output:[]}}
  ];
  const tools=[], output=[];
  const result=await readSubscriptionText(Readable.from(events.map(e=>'data: '+JSON.stringify(e)+'\n')),s=>output.push(s),undefined,t=>tools.push(t));
  assert.equal(result,'visible');
  assert.deepEqual(output,['visible']);
  assert.deepEqual(tools,[{index:1,name:'lookup',state:'started'},{index:1,name:'lookup',state:'completed'}]);
});

test('a real routing path with a simulated provider remembers only the exact trial account',async t=>{
  const {codexSubscriptionServices}=await import('./codex-subscription-services.mjs');
  const {createHash}=await import('node:crypto');
  const ids=['a'.repeat(64),'b'.repeat(64)];
  const receipts=[];
  const req=t.mock.method(https,'request',(url,opts,callback)=>{
    const pending=new EventEmitter();
    pending.end=body=>{
      assert.equal(opts.headers['chatgpt-account-id'],'second');
      assert.equal(JSON.parse(body).model,'trial');
      const res=Readable.from([event({type:'response.completed',response:{output:[
        {type:'message',content:[{type:'output_text',text:'OK'}]}]}})]);
      res.statusCode=200;
      res.headers={};
      callback(res);
    };
    return pending;
  });
  syncBuiltinESMExports();
  t.after(()=>{req.mock.restore();syncBuiltinESMExports();});
  const service=codexSubscriptionServices({
    confirmed:{list:id=>receipts.filter(r=>r.id===id).map(r=>r.model),record:(id,model)=>receipts.push({id,model})},
    importedAccounts:async()=>ids.map((id,i)=>({id,accountId:i?'second':'first',accessToken:'fixture',proxyUrl:fixtureProxy,models:[]})),
    discoverModels:async a=>a.id===ids[0]?[{id:'trial',name:'Trial'}]:[]
  });
  const id='codex-sub-'+createHash('sha256').update(ids[1]+'\0trial').digest('hex').slice(0,40);
  assert.equal((await service.list()).length,1);
  const value=await service.generate(id,'OK',[],new AbortController().signal,undefined,undefined,'low',undefined,5000,Infinity,'trial');
  assert.equal(value,'OK');
  assert.deepEqual(receipts,[{id:ids[1],model:'trial'}]);
  assert.equal((await service.list()).length,2);
  assert.equal(req.mock.callCount(),1);
});
