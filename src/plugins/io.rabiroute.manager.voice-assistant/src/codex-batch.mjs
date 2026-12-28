const object = { type: 'object', additionalProperties: true };
const headers = { 'cache-control': 'private, no-store, no-transform', 'x-accel-buffering': 'no' };

// One downstream connection for the entire batch. At most one pending snapshot per account.
export function codexBatchOperation(owner, run, authorizeModel, replyError) {
  return {
    discovery: { title: '并发测试 Codex 订阅账号', category: { id:'model-services', title:'模型服务' }, provider:'voice-assistant' },
    contract: {
      operationId:'manager.model-services.codex-batch', contractVersion:'1.0.0', method:'POST',
      pathTemplate:'/api/model-services/codex-batch', exposure:'public', transport:'sse',
      description:'Run the same prompt once on each selected Codex subscription and stream public output.',
      request:{ path:object, query:{type:'object',additionalProperties:false}, headers:object, deadlineMs:615000,
        body:{kind:'json', maxBytes:32768, schema:{type:'object',additionalProperties:false,
          required:['ids','model','input','reasoningEffort'],properties:{
            ids:{type:'array',minItems:1,maxItems:64,uniqueItems:true,items:{type:'string',pattern:'^codex-sub-[a-f0-9]{40}$'}},
            trials:{type:'array',maxItems:64,uniqueItems:true,items:{type:'string',pattern:'^codex-sub-[a-f0-9]{40}$'}},
            model:{type:'string',minLength:1,maxLength:128}, input:{type:'string',minLength:1,maxLength:4096},
            reasoningEffort:{enum:['low','medium','high','xhigh']}
          }}}},
      responses:{200:{mediaType:'text/event-stream',stream:{framing:'sse-json',maxFrameBytes:256*1024,
        frameSchema:{type:'object',required:['event','data'],properties:{event:{const:'progress'},data:object}},
        completion:'Close once each selected model returns a terminal result.',
        cancellation:'Abort every in-flight request and discard pending output.'}},
        default:{mediaType:'application/json',schema:object}},
      effects:{mode:'model-service-inference',description:'Each selected account uses subscription quota once.'},
      recovery:{strategy:'no-automatic-replay',description:'Do not replay disconnected generations.'},
      validators:[{id:'model-sharing-connection',description:'Verify each selected service and the current model sharing grant.'}]
    },
    async handler(input) {
      try {
        const batch = await prepareCodexBatch(input, owner, run, authorizeModel, replyError);
        return batchStream(batch.state, batch.grants, input.signal, batch);
      } catch (error) { return replyError(error,'MODEL_SERVICE_OPERATION_FAILED'); }
    }
  };
}

export function requireLocalBatch(request) {
  const forwarded = ['x-rabilink-internal-hop','x-rabiroute-peer-proxy','x-rabiroute-relay-proxy','x-rabilink-computer-webgui',
    'x-rabilink-tunnel-local','x-rabilink-tunnel-device-id','forwarded','x-forwarded-for'];
  if (!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(request?.socket?.remoteAddress) ||
    forwarded.some(key => request.headers[key] !== undefined)) throw Error('MODEL_SERVICE_ACCESS_DENIED');
}

// Background jobs keep just one bounded snapshot per account, never a log of chunks.
const maxResultChars = 1024 * 1024;
export async function prepareCodexBatch(input, owner, run, authorizeModel, replyError, background = false) {
  const { ids, model, input:prompt, reasoningEffort, trials=[] } = input.body;
  if (trials.length) requireLocalBatch(input.request);
  const grants = ids.map(id => authorizeModel(input,'llm','api:'+id));
  const { services } = await run(() => owner.sharedModelServices('llm', () => true));
  const matches = services.filter(s => s.provider === 'codex-subscription' && s.model === model && s.callable && s.invocation === 'generate-text');
  if (!matches.length || trials.some(id=>!ids.includes(id)) || !ids.every(id =>
    matches.some(s=>s.id===id) || (trials.includes(id) && !services.some(s=>s.id===id)))) {
    owner.checkCodexBatchProxy?.({ ids, model });
    throw Error('MODEL_SERVICE_LLM_UNAVAILABLE');
  }

  const controller = new AbortController();
  const signal = AbortSignal.any([input.signal,controller.signal].filter(Boolean));
  const state = { rows:new Map(), listeners:new Set(), running:true };
  function emit(index,data) {
    if (state.rows.get(index)?.end !== undefined) return;
    if (background && data.state !== 'output') data.end = Date.now();
    const row = {index,...data};
    state.rows.set(index,row);
    for (const listen of state.listeners) listen(row);
  }
  async function generate(id,index) {
    const authorize = grants[index];
    let timer, latest = '';
    const tools = new Map();
    const timeout = AbortSignal.timeout(600000);
    const jobSignal = AbortSignal.any([signal,timeout]);
    const snapshot = () => ({text:latest,tools:[...tools.values()]});
    try {
      const text = await run(async () => {
        authorize();
        const trialModel = trials.includes(id) ? model : undefined;
        const revision = await owner.chatModelServiceRevision(id,trialModel);
        jobSignal.throwIfAborted();
        authorize();
        return owner.generateModelServiceText({id,revision,input:prompt,reasoningEffort,generationTimeoutMs:600000,batchStream:true,trialModel,
          onTool(tool) {
            if (tools.size < 64 || tools.has(tool.index)) tools.set(tool.index,tool);
            emit(index,{state:'output',...snapshot()});
          },
          onPreview(value) {
            if (background && value.length > maxResultChars) throw Error('MODEL_SERVICE_LLM_OUTPUT_LIMIT');
            latest = value;
            if (!timer) timer = setTimeout(() => {
              timer = undefined;
              emit(index,{state:'output',...snapshot()});
            },200);
          }},jobSignal,authorize);
      });
      jobSignal.throwIfAborted();
      authorize();
      if (background && text.length > maxResultChars) throw Error('MODEL_SERVICE_LLM_OUTPUT_LIMIT');
      emit(index,{state:'complete',...snapshot(),text});
    } catch (error) {
      if (signal.aborted) return emit(index,{state:'stopped',...snapshot()});
      const code = timeout.aborted || error.name === 'TimeoutError' ? 'MODEL_SERVICE_TIMEOUT' : replyError(error,'MODEL_SERVICE_OPERATION_FAILED').body.message;
      try { authorize(); emit(index,{state:'error',code,...snapshot()}); }
      catch { emit(index,{state:'error',code:'MODEL_SERVICE_ACCESS_DENIED'}); }
    } finally { clearTimeout(timer); }
  }

  async function start() {
    try { await Promise.allSettled(ids.map(generate)); }
    finally {
      state.running = false;
      for (const listen of state.listeners) listen();
    }
  }
  return {state,grants,start,cancel:()=>controller.abort()};
}

// Only the original streaming POST owns the work. A GET owns its reader alone.
export function batchStream(state, grants, requestSignal, owned) {
  const controller = new AbortController();
  const signal = AbortSignal.any([requestSignal,controller.signal].filter(Boolean));
  const cancel = () => controller.abort();
  async function* frames() {
    const pending = new Map(state.rows);
    const sent = new Map();
    let wake;
    function notify(row) {
      if (row) pending.set(row.index,row);
      wake?.();
      wake = undefined;
    }
    const abort = () => { owned?.cancel(); notify(); };
    signal.throwIfAborted();
    signal.addEventListener('abort',abort,{once:true});
    state.listeners.add(notify);
    const work = owned?.start();
    try {
      yield {event:'progress',data:{state:'started'}};
      while (!signal.aborted && (state.running || pending.size)) {
        if (!pending.size) await new Promise(resolve => { wake = resolve; });
        for (const [index,data] of pending) {
          if (signal.aborted) return;
          pending.delete(index);
          if (data.state !== 'error' || data.text || data.tools?.length) grants[index]();
          // A final snapshot may replace an earlier partial preview.
          if (typeof data.text === 'string' && (data.text.length > 32000 || sent.has(index))) {
            const previous = sent.get(index) ?? '';
            let offset = data.text.startsWith(previous) ? previous.length : 0;
            while (data.text.length - offset > 32000) {
              signal.throwIfAborted();
              grants[index]();
              yield {event:'progress',data:{index,state:'output',offset,text:data.text.slice(offset,offset+32000)}};
              offset += 32000;
            }
            signal.throwIfAborted();
            grants[index]();
            sent.set(index,data.text);
            yield {event:'progress',data:{...data,offset,text:data.text.slice(offset)}};
          } else yield {event:'progress',data};
        }
      }
    } finally {
      signal.removeEventListener('abort',abort);
      state.listeners.delete(notify);
      if (owned) { owned.cancel(); await work; }
    }
  }
  return {status:200,headers,stream:{frames:frames(),signal,cancel}};
}
