import {createHmac,hkdfSync,timingSafeEqual} from 'node:crypto';
import {invokeArkSpecialized} from '../../../../packages/desktop-voice-service/src/ark-specialized.mjs';
import {compatibleChildOf} from './compatible-model-catalog.mjs';

const mismatch=()=>Error('MODEL_SERVICE_ARK_TASK_MISMATCH');
const invalid=()=>Error('MODEL_SERVICE_ARK_INPUT_INVALID');

// A request id is not permission to retrieve a task. A receipt is scoped to the
// exact account, credential generation and model that originally paid for it.
// It can be checked after a restart without saving prompts, media or URLs.
function taskProof(secret,scope,taskId) {
  const key=hkdfSync('sha256',secret,'RabiRoute Ark task','owner receipt v1',32);
  return createHmac('sha256',key).update(JSON.stringify([scope,taskId])).digest('base64url');
}
function openTask(receipt,secret,scope) {
  const parts=typeof receipt==='string' && /^([a-zA-Z0-9_-]{1,192})\.([A-Za-z0-9_-]{43})$/.exec(receipt);
  if(!parts||!timingSafeEqual(Buffer.from(parts[2]),Buffer.from(taskProof(secret,scope,parts[1]))))throw mismatch();
  return parts[1];
}

export async function arkRequest({body,modelServices,catalog,signal,guard,record}) {
  const {id,taskReceipt,parameters,operation:requested}=body;
  if(typeof id!=='string'||((parameters===undefined)===(taskReceipt===undefined))||Object.keys(body).some(k=>!['id','operation','parameters','taskReceipt'].includes(k)))throw invalid();
  if(parameters!==undefined && (!parameters||typeof parameters!=='object'||Array.isArray(parameters)))throw invalid();
  guard();
  const account=modelServices.arkConnections().find(v=>compatibleChildOf(id,v.id));
  const connection=account?.configured && modelServices.get(account.id,'llm');
  if(!connection)throw Error('MODEL_SERVICE_ARK_MODEL_MISMATCH');
  const revision=modelServices.credentialRevision(connection.id);
  const binding=JSON.stringify(connection);
  const check=()=>{
    signal.throwIfAborted();guard();
    if(!revision||revision!==modelServices.credentialRevision(connection.id)||
      binding!==JSON.stringify(modelServices.get(connection.id,'llm')))throw Error('MODEL_SERVICE_CONNECTION_CHANGED');
  };
  check();
  const row=(await catalog.list(modelServices,id)).find(v=>v.id===id&&v.connectionId===connection.id);
  check();
  const operation=requested??row?.arkOperation;
  if(!row?.configured||row.catalogReference||!row.arkOperation||!row.arkOperations.includes(operation))throw Error('MODEL_SERVICE_ARK_MODEL_MISMATCH');
  const asynchronous=operation==='3d'||operation==='video';
  if(taskReceipt!==undefined&&!asynchronous)throw mismatch();
  const secret=await modelServices.resolve(connection.id);
  check();
  if(!secret)throw Error('MODEL_SERVICE_ARK_CREDENTIAL_REQUIRED');
  const scope=[connection.id,row.id,row.model,operation,revision];
  const taskId=taskReceipt===undefined?undefined:openTask(taskReceipt,secret,scope);
  const result=await invokeArkSpecialized({
    model:row.model,operation,parameters,taskId,signal,
    resolveCredential(endpoint){
      check();
      if(endpoint!==connection.endpoint)throw Error('MODEL_SERVICE_CONNECTION_CHANGED');
      return secret;
    },
  });
  check();
  if(asynchronous && (!/^[A-Za-z0-9_-]{1,192}$/.test(result?.id??'')||typeof result.id!=='string'||(taskId&&result.id!==taskId)))throw mismatch();
  if(!taskId)record(row,{inputTokens:result.usage?.input_tokens??result.usage?.prompt_tokens,outputTokens:result.usage?.output_tokens??result.usage?.completion_tokens});
  return {model:row.model,operation,result,...(asynchronous?{taskReceipt:taskReceipt??result.id+'.'+taskProof(secret,scope,result.id)}:{})};
}
