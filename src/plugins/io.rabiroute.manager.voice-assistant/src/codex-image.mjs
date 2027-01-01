import { withSubscriptionResponse } from './subscription-responses-http.mjs';

export async function readCodexImage(response) {
  let length=0;
  const chunks=[];
  for await(const chunk of response){
    const bytes=Buffer.from(chunk);
    if((length+=bytes.length)>24*1024*1024) throw Error('MODEL_SERVICE_IMAGE_LIMIT');
    chunks.push(bytes);
  }
  const data=JSON.parse(Buffer.concat(chunks).toString()).data?.[0]?.b64_json;
  if(typeof data!=='string'||!data||data.length%4||!/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw Error('MODEL_SERVICE_IMAGE_INVALID');
  const mimeType=data.startsWith('iVBORw0KGgo')?'image/png':data.startsWith('/9j/')?'image/jpeg':null;
  if(!mimeType) throw Error('MODEL_SERVICE_IMAGE_INVALID');
  return {model:'gpt-image-2',mimeType,data};
}

export function codexImageBody({prompt,size='auto',quality='auto',images=[]}){
  if(typeof prompt!=='string'||!prompt.trim()||prompt.length>32000||
    !['auto','1024x1024','1536x1024','1024x1536'].includes(size)||
    !['auto','low','medium','high'].includes(quality)||!Array.isArray(images)||images.length>3||
    images.some(x=>typeof x!=='string'||x.length>11200000||!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(x)))
    throw Error('MODEL_SERVICE_IMAGE_INPUT_INVALID');
  return {prompt,model:'gpt-image-2',size,quality,...(images.length&&{images:images.map(image_url=>({image_url}))})};
}

export function requestCodexImage(grant,body,signal){
  const path=body.images?'edits':'generations';
  return withSubscriptionResponse('CODEX','https://chatgpt.com/backend-api/codex/images/'+path,grant,signal,readCodexImage,
    JSON.stringify(body),{'chatgpt-account-id':grant.accountId,originator:'codex_cli_rs',accept:'application/json'},{useMachineProxy:true});
}
