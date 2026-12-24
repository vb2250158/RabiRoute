import test from 'node:test';
import assert from 'node:assert/strict';
import { agentHistoryEvents } from '../src/agentSessionHistory';
import { createWebChatOutbox, type Outgoing } from '../../src/plugins/io.rabiroute.manager.persona/web/persona/agentWebChatOutbox';
import { webChatEnvelope, dshWebChatEvents, mergeBySequence, webChatHistory, webChatTimeline } from '../../src/plugins/io.rabiroute.manager.persona/web/persona/agentWebChatHistory';
import { renderRabiDelivery } from '../../src/shared/rabiMessage';
import { clearReadPreviews } from '../src/readPreviewCache';

test('unchanged polls only compare the visible tail and preserve the history reference', () => {
  const history = Array.from({ length: 5000 }, (_, sequence) => ({ sequence, text: 'update', attachments: [{ name: 'file' }] }));
  const tail = structuredClone(history.slice(-40));
  const untouched = new Proxy(history, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) assert.ok(Number(key) >= 4960);
      return Reflect.get(target, key, receiver);
    }
  });
  assert.equal(mergeBySequence(untouched, tail), untouched);
  assert.equal(mergeBySequence(untouched, []), untouched);
  tail[0]!.attachments[0]!.name = 'edited';
  const edited = mergeBySequence(history, tail);
  assert.equal(edited[4960]?.attachments[0]?.name, 'edited');
  assert.equal(history[4960]?.attachments[0]?.name, 'file');
  const changed = structuredClone(tail);
  changed[1]!.text = 'final';
  assert.equal(mergeBySequence(edited, changed)[4961]?.text, 'final');
});

const key = 'webchat-' + 'a'.repeat(32);
const target = { key: 'local-thread', threadId: 'original', agent: { provider: 'dsh', key: 'dsh', id: 'local:dsh', routes: [] } };
const item = (id = key, text = 'hello') => ({ role: 'user', source: { kind: 'user', rpcId: 'agent-original' },
  content: [{ type: 'text', text: '## 消息源\n- 消息源类型：消息端\n- 消息端：WebChat\n- 会话类型：agent_session\n- 消息 ID：' + id +
    '\n\n## 消息内容\n' + text + '\n\n[回传参数]\n{"deliveryId":"agent-original","responsePolicy":"none"}' }] });
const event = (seq: number, type: string, data: any) => ({ event: { type, data, seq, time: 1800000000000 + seq } });
const splice = (seq: number, target: string, inserted: unknown[] = [], removedCount = 0, start = 0) =>
  event(seq, 'agent/inbox/spliced', { target, inserted, removedCount, start });
const native = (records: ReturnType<typeof event>[], outbox: Outgoing[] = []) =>
  webChatTimeline(webChatHistory('dsh', agentHistoryEvents('dsh', { records }), mergeBySequence([], dshWebChatEvents({ records }))), outbox);
const failure = (seq: number) => event(seq, 'turn/end', { reason: { kind: 'error', error: { message: 'Rabi binding check exceeded the foreground budget' } } });
const schedule = { ...item(), source: { kind: 'schedule' } };
const retry = [splice(1, 'next-step', [item()]), event(2, 'turn/start', {}), splice(3, 'next-step', [], 1),
  splice(4, 'next-turn', [item(), schedule]), failure(5)];
const accepted = (id = 'original') => Response.json({ status: 'delivered', delivery: { targetThreadId: id } });

test('the same DSH delivery returning to the queue across failed turns keeps one original bubble', () => {
  const rows = [...retry, splice(6, 'next-turn', [schedule], 0, 2), event(7,'turn/start',{}),
    splice(8, 'next-turn', [], 1), splice(9, 'next-turn', [item()]), failure(10)];
  const result = native(rows.reverse(), [{ deliveryId:key, state:'sending', text:'hello', time:'', attachments:[] }]);
  assert.equal(result.messages.length, 1);
  assert.equal(result.messages[0].id, key);
  assert.equal(result.messages[0].text, 'hello');
  assert.equal(result.messages[0].time, new Date(1800000000001).toISOString());
  assert.equal(result.messages[0].progress?.state, 'paused');
  assert.match(result.messages[0].progress?.message ?? '', /检查超时/);
  assert.ok(result.confirmed.has(key));
});

test('unrelated schedules, tools and agent messages do not become user bubbles', () => {
  assert.equal(native([splice(2,'next-turn',[schedule, { ...item(), role:'assistant' }, { ...item(), content:'plain' }])]).messages.length,0);
  assert.equal(webChatEnvelope('hello\n'+item().content[0].text), undefined);
  assert.equal(webChatEnvelope(item().content[0].text.replace('WebChat','Email')), undefined);
  const body = webChatEnvelope(item(key,'line 1\nline 2\n\n[WebChat 附件]\n- image.jpg · 42 B · hidden-file').content[0].text);
  assert.equal(body?.text, 'line 1\nline 2');
  assert.deepEqual(body?.attachments, [{ name:'image.jpg', kind:'file', size:42 }]);
  assert.equal(JSON.stringify(body).includes('hidden-file'), false);
});

test('DSH delivery moves from queue to processing, a completed native record replaces the preview without duplicates', () => {
  assert.equal(native(retry.slice(0,1)).messages[0].progress?.state, 'queued');
  const running = [...retry, event(6,'turn/start',{turn:2}),splice(7,'next-turn',[],1),event(8,'user/message',item())];
  assert.equal(native(running).messages[0].progress?.state,'processing');
  const completed = [...running, event(9, 'assistant/message', { turn:2, message: { content:'Answer' } }),
    event(10,'turn/end',{turn:2,reason:{kind:'completed'}})];
  const result = native(completed).messages;
  assert.deepEqual(result.map(m=>m.text),['hello','Answer']);
  assert.equal(result[0].progress?.state,'finished');
});

test('queue timeouts and a later transport failure have different actions without exposing private diagnostics', () => {
  const running = [...retry, event(6, 'turn/start', {turn:2}), splice(7, 'next-turn', [], 1), event(8, 'user/message', item())];
  const result = native([...running, event(9, 'turn/end', {turn:2, reason:{kind:'error',
    error:{code:'TRANSPORT', message:'connect ECONNREFUSED private-host'}}})]);
  assert.equal(result.messages.length, 1);
  assert.equal(result.messages[0].progress?.state, 'interrupted');
  assert.match(result.messages[0].progress?.message ?? '', /连接被拒绝/);
  assert.doesNotMatch(JSON.stringify(result.messages), /private-host|已回到队列/);
});

test('same-body Codex messages have separate IDs across streams, stale pages and repeated delivery notifications', () => {
  const second = 'webchat-'+'b'.repeat(32);
  const entries = [key, key, second].map((id,i)=>({sequence:i+1,record:{type:'event_msg',payload:{type:'user_message',message:item(id).content[0].text}}}));
  const events = agentHistoryEvents('codex',{entries});
  const pending:Outgoing[] = [key,second].map(deliveryId=>({deliveryId,text:'hello',state:'accepted',attachments:[],time:''}));
  const stale = webChatTimeline(webChatHistory('codex',[],[]),pending);
  const history = webChatTimeline(webChatHistory('codex',mergeBySequence(events,events.slice(0,1)),[]),pending);
  for(const result of [stale,history]) assert.deepEqual(result.messages.map(m=>[m.id,m.text]),[[key,'hello'],[second,'hello']]);
});

test('a pending message keeps its place when a later delivery is already in history', () => {
  const newId = 'webchat-' + 'b'.repeat(32);
  const prompt = item(newId, 'later');
  const pending: Outgoing = { deliveryId:key, state:'accepted', text:'earlier', time:'', attachments:[], after:'dsh:1' };
  const result = native([event(1,'user/message',{source:{kind:'user'},content:'start'}),
    event(2,'turn/start',{turn:1}),event(3,'user/message',prompt),event(4,'turn/end',{turn:1,reason:{kind:'completed'}})],
    [pending, { ...pending, deliveryId:newId, after:key, text:'later' }]);
  assert.deepEqual(result.messages.map(row => row.text), ['start','earlier','later']);
  assert.equal(result.messages.at(-1)?.progress?.state, 'finished');
  assert.deepEqual([...result.confirmed], [newId]);
});

test('ordinary user blocks survive while attachment paths and transport context remain hidden', () => {
  const body = webChatEnvelope(item(key,'first\n\n[Notes]\nsecond\n\n[相关上下文]\n\n[WebChat 附件]\n- example.txt · 42 B · private').content[0].text);
  assert.equal(body?.text,'first\n\n[Notes]\nsecond');
  assert.deepEqual(body?.attachments,[{name:'example.txt',size:42,kind:'file'}]);
});

test('immediate echo and per-session FIFO survive slow requests without blocking other sessions', async () => {
  const box = createWebChatOutbox(), requests:any[]=[], releases:((response:Response)=>void)[]=[];
  const send = (async(_url:string, init: RequestInit) => { requests.push(JSON.parse(String(init.body)));
    return new Promise<Response>(resolve=>releases.push(resolve)); }) as typeof fetch;
  const first = box.enqueue(target,'same',[],send);
  const second = box.enqueue(target,'same',[],send);
  const other = box.enqueue({...target,key:'other',threadId:'second'},'text',[],send);
  const rows = box.rows(target.key);
  assert.deepEqual(rows.map(m=>m.text),['same','same']);
  assert.notEqual(rows[0].deliveryId, rows[1].deliveryId);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(requests.map(r=>r.threadId),['original','second']);
  assert.deepEqual(rows.map(m=>m.state),['sending','waiting']);
  releases[1](accepted('second')); await other;
  releases[0](accepted()); await first;
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(requests.length,3);
  releases[2](accepted()); await second;
  assert.deepEqual(rows.map(m=>m.state),['accepted','accepted']);
  assert.equal(requests[2].deliveryId,rows[1].deliveryId);
  assert.equal(box.rows('other')[0].state,'accepted');
});

test('uncertain results use caller lookup only, confirmed failure retries the same intent exactly once', async () => {
  const box = createWebChatOutbox(), requests:any[]=[];
  const results = [Response.json({status:'delivery_unconfirmed'},{status:202}),
    Response.json({data:{state:'prepared',canSubmitSameIntent:true}}), accepted()];
  const request = (async(url:string, init?:RequestInit)=>{requests.push({url,body:init?.body}); return results.shift()!;}) as typeof fetch;
  await box.enqueue(target,'question',[],request);
  const row = box.rows(target.key)[0];
  assert.equal(row.state,'uncertain');
  await Promise.all([box.act(target,row.deliveryId,request),box.act(target,row.deliveryId,request)]);
  assert.equal(row.state,'retry');
  assert.equal(requests[1].url,'/api/agent/deliveries/caller/'+row.deliveryId);
  assert.equal(requests[1].body,undefined);
  await Promise.all([box.act(target,row.deliveryId,request),box.act(target,row.deliveryId,request)]);
  assert.equal(requests.length,3);
  assert.equal(requests[0].body,requests[2].body);
  assert.equal(row.state,'accepted');
  assert.equal(box.rows(target.key).length,1);
});

const notSent = {
  status: 'failed', threadId: target.threadId,
  delivery: { deliveryId: 'agent-original', status: 'prepared', targetThreadId: target.threadId, retryable: true },
  error: { code: 'DELIVERY_NOT_SENT', commitState: 'not_started', retryable: true,
    message: 'Codex Desktop 未就绪。Codex Desktop IPC pipe is not present.' }
};

test('an explicit no-send proof allows a manual retry of the original Codex message without a receipt round trip', async t => {
  const { storage } = withPreviewStorage(t);
  const box = createWebChatOutbox(), calls: string[] = [];
  const codex = { ...target, agent: { ...target.agent, provider: 'codex' } };
  const request: typeof fetch = async (_, init) => {
    calls.push(String(init?.body));
    return calls.length === 1 ? Response.json(notSent, {status:503}) : accepted();
  };
  await box.enqueue(codex,'question',[],request);
  const [row] = box.rows(codex.key);
  assert.equal(row.state,'retry');
  assert.equal(row.reason,'codexDesktopUnavailable');
  assert.equal(row.message,undefined);
  assert.equal(createWebChatOutbox().rows(codex.key)[0].reason,row.reason);
  assert.doesNotMatch([...storage.values()].join(''), /IPC pipe/);
  await box.check(codex,row.deliveryId,request);
  assert.equal(calls.length,1);
  await Promise.all([box.act(codex,row.deliveryId,request),box.act(codex,row.deliveryId,request)]);
  assert.deepEqual(calls,[calls[0],calls[0]]);
  assert.equal(row.state,'accepted');
  assert.equal(row.reason,undefined);
});

test('a partial, conflicting or non-retryable 503 is never proof that the original message can be sent again', async () => {
  for (const change of [
    { uncertain:true }, { status:'delivery_unconfirmed' }, { error:undefined },
    { error:{...notSent.error,commitState:'unknown'} }, { error:{...notSent.error,code:'DELIVERY_EVIDENCE_UNAVAILABLE'} },
    { delivery:{...notSent.delivery,targetThreadId:'another'} }, {delivery:{...notSent.delivery,retryable:false}},
    { delivery:{...notSent.delivery,status:'dispatching'} }
  ]) {
    const box = createWebChatOutbox();
    await box.enqueue(target,'question',[],async () => Response.json({...notSent,...change},{status:503}));
    assert.equal(box.rows(target.key)[0].state,'uncertain');
  }
});

test('passive lookup recovers a reserved, retryable draft without posting or treating a missing reservation as proof', async () => {
  for (const reserved of [true,false]) {
    const box = createWebChatOutbox(), calls: string[] = [];
    const request: typeof fetch = async (_,init) => {
      calls.push(init?.method ?? 'GET');
      if (init?.method === 'POST') throw new TypeError('lost response');
      return reserved ? Response.json({data:{state:'prepared',deliveryId:'agent-original',canSubmitSameIntent:true}})
        : Response.json({errorCode:'DELIVERY_NOT_RESERVED',canSubmitSameIntent:true},{status:404});
    };
    await box.enqueue(target,'draft',[],request);
    const [row] = box.rows(target.key);
    await box.check(target,row.deliveryId,request);
    assert.equal(row.state,reserved ? 'retry' : 'uncertain');
    assert.deepEqual(calls,['POST','GET']);
  }
});

test('timeouts, conflicts and receipts for another session do not authorize a second POST', async () => {
  for (const status of [408,409,502]) {
    const box = createWebChatOutbox();
    const calls: string[] = [];
    const request:typeof fetch = async (_,init) => {
      calls.push(init?.method ?? 'GET');
      if (init?.method === 'POST') return Response.json({message:'late'}, {status});
      return Response.json({data:{state:'committed',receipt:{endpoint:{sessionId:'elsewhere'}}}});
    };
    await box.enqueue(target,'pending',[],request);
    const [row] = box.rows(target.key);
    await box.act(target,row.deliveryId,request);
    assert.deepEqual(calls,['POST','GET']);
    assert.equal(row.state,'uncertain');
  }
});

test('passive checks resolve late proofs once without reconciling, posting or granting an unsafe retry', async () => {
  for (const state of ['dispatching','committed']) {
    const box = createWebChatOutbox();
    const requests: string[] = [];
    const request: typeof fetch = async (url, init) => {
      requests.push((init?.method ?? 'GET') + ' ' + url);
      return init?.method === 'POST' ? Response.json({status:'delivery_unconfirmed'}, {status:202}) :
        Response.json({data:{state,deliveryId:'agent-original',receipt:{endpoint:{sessionId:'original'}}}});
    };
    await box.enqueue(target,'text',[],request);
    const [row] = box.rows(target.key);
    await Promise.all([box.check(target,row.deliveryId,request),box.check(target,row.deliveryId,request)]);
    assert.deepEqual(requests,['POST /api/agent/webchat','GET /api/agent/deliveries/caller/'+row.deliveryId]);
    assert.equal(row.state,state==='committed' ? 'accepted' : 'uncertain');
  }
});

test('a queued message survives a stale refresh and a late failure, then retires on the native entry', async () => {
  const box = createWebChatOutbox();
  let finish!: (value: Response) => void;
  const posted = box.enqueue(target,'original',[],async () => new Promise<Response>(resolve => { finish=resolve; }));
  await new Promise(resolve => setImmediate(resolve));
  const [row] = box.rows(target.key);
  const record = item(row.deliveryId,'original');
  const queued = [splice(1,'next-step',[record])];
  const page = (records: unknown[]) => webChatHistory('dsh',agentHistoryEvents('dsh',{records}),dshWebChatEvents({records}));
  box.reconcile(target.key,page(queued));
  finish(Response.json({message:'late'},{status:400}));
  await posted;
  const stale = webChatTimeline(page([]),box.rows(target.key));
  assert.deepEqual(stale.messages.map(row=>[row.text,row.progress?.state]),[['original','accepted']]);
  box.reconcile(target.key,page([...queued,event(2,'user/message',record)]));
  assert.equal(box.rows(target.key).length,0);
});

test('a removed queue item cannot borrow the completion of another message', () => {
  const result=native([splice(1,'next-turn',[item()]),event(2,'turn/start',{turn:1}),splice(3,'next-turn',[],1),
    event(4,'turn/end',{turn:1,reason:{kind:'completed'}})]);
  assert.notEqual(result.messages[0].progress?.state,'finished');
});

function withPreviewStorage(t: import('node:test').TestContext) {
  const storage = new Map<string,string>();
  const browser = {sessionStorage:{getItem:(k:string)=>storage.get(k),setItem:(k:string,v:string)=>storage.set(k,v),removeItem:(k:string)=>storage.delete(k)},
    __RABI_MANAGER_API_BASE__:'host'};
  const prior=Object.getOwnPropertyDescriptor(globalThis,'window');
  Object.defineProperty(globalThis,'window',{configurable:true,value:browser});
  t.after(()=>{if(prior)Object.defineProperty(globalThis,'window',prior);else Reflect.deleteProperty(globalThis,'window');});
  return { browser, storage };
}

test('restoring the per-tab view never retransmits an in-flight request and does not cross roles or Manager origins', async t => {
  const { browser, storage } = withPreviewStorage(t);
  let finish!:(value:Response)=>void;
  const box=createWebChatOutbox();
  const send=box.enqueue(target,'pending text',[],async()=>new Promise<Response>(r=>{finish=r;}));
  await new Promise(resolve=>setImmediate(resolve));
  const recovered=createWebChatOutbox().rows(target.key);
  assert.equal(recovered[0].state,'uncertain');
  assert.equal(recovered[0].text,'pending text');
  assert.equal(recovered[0].deliveryId,box.rows(target.key)[0].deliveryId);
  assert.equal(createWebChatOutbox().rows('different').length,0);
  browser.__RABI_MANAGER_API_BASE__='other';
  assert.equal(createWebChatOutbox().rows(target.key).length,0);
  browser.__RABI_MANAGER_API_BASE__='host';
  box.remove(target.key,new Set([recovered[0].deliveryId]));
  finish(accepted());await send;
  assert.equal(createWebChatOutbox().rows(target.key).length,0);
  const long = '大'.repeat(200_000);
  await box.enqueue(target,long,[],async () => accepted());
  assert.equal(createWebChatOutbox().rows(target.key)[0].text, long);
  box.remove(target.key, new Set(box.rows(target.key).map(item => item.deliveryId)));
  assert.equal(storage.size,0);
  clearReadPreviews();
});

test('the Manager formatter preserves pasted block headings and hides only its own control data', () => {
  const messageContent = 'first\n\n[回传参数]\nlast\n\n[WebChat 附件]\nend';
  const rendered = renderRabiDelivery({
    messageContent,
    messageSource:{type:'message_adapter',messageAdapter:'WebChat',conversationType:'agent_session',
      conversationId:'original',messageId:key,senderName:'WebChat 用户'},
    contextBlocks:['[WebChat 附件]\n- document.md · 12 B · private-file-path'],
    controlBlocks:['[回传参数]\n{"responsePolicy":"none"}']
  });
  const result = webChatEnvelope(rendered.replace(/\n/g,'\r\n'));
  assert.equal(result?.deliveryId,key);
  assert.equal(result?.text,'first\n\n> [回传参数]\nlast\n\n> [WebChat 附件]\nend');
  assert.deepEqual(result?.attachments,[{name:'document.md',size:12,kind:'file'}]);
  assert.doesNotMatch(JSON.stringify(result),/private-file-path|responsePolicy/);
});

test('a delayed prepared lookup cannot authorize retry after a newer manual check', async () => {
  const box = createWebChatOutbox();
  const results: ((value: Response) => void)[] = [];
  const request: typeof fetch = async (_,init) => init?.method === 'POST'
    ? Response.json({status:'delivery_unconfirmed'}, {status:202})
    : new Promise<Response>(resolve => results.push(resolve));
  await box.enqueue(target,'draft',[],request);
  const [row] = box.rows(target.key);
  const automatic = box.check(target,row.deliveryId,request);
  const manual = box.act(target,row.deliveryId,request);
  results[1](Response.json({data:{state:'dispatching'}}));
  await manual;
  results[0](Response.json({data:{state:'prepared',canSubmitSameIntent:true}}));
  await automatic;
  assert.equal(row.state,'uncertain');
});

test('a confirmed receipt wins over an overlapping manual check that loses its connection', async () => {
  const box = createWebChatOutbox();
  const results: ((value: Response) => void)[] = [];
  const request: typeof fetch = async (_, init) => init?.method === 'POST'
    ? Response.json({status:'delivery_unconfirmed'}, {status:202})
    : new Promise<Response>(resolve => results.push(resolve));
  await box.enqueue(target,'test',[],request);
  const [row] = box.rows(target.key);
  const automatic = box.check(target,row.deliveryId,request);
  const manual = box.act(target,row.deliveryId,request);
  assert.equal(results.length,2);
  results[0](Response.json({data:{state:'committed',receipt:{endpoint:{sessionId:target.threadId}}}}));
  await automatic;
  results[1](Response.json({},{status:502}));
  await manual;
  assert.equal(row.state,'accepted');
});

for (const order of ['before', 'after']) {
  test(`pagehide ${order} fetch settlement leaves queued items for manual retry without starting a POST`, async t => {
    const page = new EventTarget();
    const prior = Object.getOwnPropertyDescriptor(globalThis, 'window');
    Object.defineProperty(globalThis, 'window', { configurable: true, value: page });
    t.after(() => {
      if (prior) Object.defineProperty(globalThis, 'window', prior);
      else Reflect.deleteProperty(globalThis, 'window');
    });
    const box = createWebChatOutbox();
    const ids: string[] = [];
    let complete!: (response: Response) => void;
    const request: typeof fetch = async (_, init) => {
      ids.push(JSON.parse(String(init?.body)).deliveryId);
      if (ids.length === 1) return new Promise(resolve => { complete = resolve; });
      return accepted();
    };
    const first = box.enqueue(target, 'in flight', [], request);
    const second = box.enqueue(target, 'waiting', [], request);
    await new Promise(resolve => setImmediate(resolve));
    const [sent, waiting] = box.rows(target.key);
    if (order === 'before') page.dispatchEvent(new Event('pagehide'));
    complete(Response.json({ status: 'delivery_unconfirmed' }, { status: 202 }));
    if (order === 'after') {
      // Browsers can settle the active fetch between pagehide listeners.
      await first;
      await new Promise<void>(resolve => process.nextTick(resolve));
      page.dispatchEvent(new Event('pagehide'));
    }
    await Promise.all([first, second]);
    assert.deepEqual(ids, [sent.deliveryId]);
    assert.deepEqual([sent.state, waiting.state], ['uncertain', 'retry']);
    await box.act(target, waiting.deliveryId, request);
    assert.deepEqual(ids, [sent.deliveryId, waiting.deliveryId]);
    assert.equal(waiting.state, 'accepted');
  });
}
