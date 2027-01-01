import { batchStream, codexBatchOperation, prepareCodexBatch, requireLocalBatch } from './codex-batch.mjs';

const prompt = '创建一个HTML，内容是SVG绘制一个鹈鹕骑自行车的 2D 动画，不要看本地任何文件';
const id = { type:'string', pattern:'^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$' };
const empty = { type:'object', additionalProperties:false };
const json = { mediaType:'application/json', schema:{ type:'object', additionalProperties:true } };
const routes = [
  ['current','GET','/current','读取当前鹈鹕测试','Read the current or most recently completed local pelican test.'],
  ['start','POST','/start','开始后台鹈鹕测试','Start a local pelican test that continues after the browser closes.'],
  ['stop','DELETE','/:id','停止后台鹈鹕测试','Stop unfinished requests in the identified local test.'],
  ['events','GET','/:id/events','查看鹈鹕测试进度','Stream the latest snapshots and subsequent progress without starting new requests.'],
];

// One slot per activation. Never attach a generation's lifetime to its HTTP reader.
export function codexBatchJobOperations(owner, run, authorizeModel, replyError, authorizeRequest, lifecycle = {}) {
  const { contract, discovery } = codexBatchOperation(owner, run, authorizeModel, replyError);
  const { body } = contract.request;
  const events = contract.responses[200];
  const recent = new Set();
  let current, starting;

  function writable() {
    lifecycle.signal?.throwIfAborted();
    if (lifecycle.readOnly?.()) throw Error('ASSISTANT_READ_ONLY');
  }

  async function start(input) {
    const { id, ids, model, reasoningEffort } = input.body;
    if (input.body.input !== prompt) throw Error('MODEL_SERVICE_LLM_INPUT_INVALID');
    const detached = { request:input.request, body:input.body, signal:lifecycle.signal };
    const batch = await prepareCodexBatch(detached, owner, run, authorizeModel, replyError, { writable });
    writable();
    const job = {
      info:{ id, ids, model, reasoningEffort, start:Date.now() },
      state:batch.state, cancel:batch.cancel,
    };
    recent.add(id);
    if (recent.size > 128) recent.delete(recent.values().next().value);
    current = job;
    job.done = batch.start().finally(() => { job.cancel = undefined; });
    return job;
  }

  function receipt(job) {
    return {status:200, headers:{'cache-control':'private, no-store'}, body:{code:0, data:{
      job:job ? {...job.info, running:job.state.running} : null, retrySupported:true,
    }}};
  }

  async function handle(action, input) {
    requireLocalBatch(input.request);
    authorizeRequest(input);
    lifecycle.signal?.throwIfAborted();
    if (action === 'start') {
      writable();
      if (starting || current?.state.running || recent.has(input.body.id))
        throw Error('MODEL_SERVICE_CODEX_BATCH_CONFLICT');
      // Reserve before the first catalog read. Reopening never replays a start.
      starting = start(input);
      try { return receipt(await starting); }
      finally { starting = undefined; }
    }
    if (starting) await starting.catch(() => {});
    const job = current;
    if (action !== 'current' && (!job || input.path.id !== job.info.id))
      throw Error('MODEL_SERVICE_CODEX_BATCH_NOT_FOUND');
    const grants = job?.info.ids.map(service => authorizeModel(input,'llm','api:'+service));
    if (action === 'events') {
      const signal = AbortSignal.any([input.signal,lifecycle.signal].filter(Boolean));
      return batchStream(job.state, grants, signal);
    }
    if (action === 'stop') {
      writable();
      job.cancel?.();
      await job.done;
    }
    return receipt(job);
  }

  return routes.map(([action,method,suffix,title,description]) => {
    const read = method === 'GET', stream = action === 'events';
    return {
      discovery:{ ...discovery, title },
      contract:{
        ...contract, operationId:contract.operationId+'.'+action, method,
        pathTemplate:contract.pathTemplate+suffix, transport:stream ? 'sse' : 'http', description,
        request:{
          path:suffix.includes(':id') ? {...empty,required:['id'],properties:{id}} : empty,
          headers:contract.request.headers, query:empty, ...(stream && {deadlineMs:contract.request.deadlineMs}),
          body:action === 'start' ? { ...body, schema:{ ...body.schema,
            required:[...body.schema.required,'id'], properties:{...body.schema.properties,id,input:{const:prompt},retryTransient:{type:'boolean'}},
          }} : {kind:'none'},
        },
        responses:{200:stream ? {...events,stream:{...events.stream,cancellation:'Disconnect only this subscriber.'}} : json,
          400:json,403:json,409:json,503:json},
        effects:{ mode:read ? 'read' : action === 'stop' ? 'cancel-model-service-inference' : contract.effects.mode,
          description:action === 'start' ? 'One request per account. With retryTransient, a transient failure may use one more request on that account within the same ten minutes.' : description },
        recovery:{strategy:'read-back',description:'Check the current job and reconnect by ID. Never replay a start.'},
        validators:[...contract.validators,{id:'local-pelican-job',description:'Only this PC may manage the fixed pelican test.'}],
      },
      async handler(input) {
        try { return await handle(action,input); }
        catch (error) { return replyError(error,'MODEL_SERVICE_OPERATION_FAILED'); }
      },
    };
  });
}
