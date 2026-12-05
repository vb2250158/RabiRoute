/** Provider protocol history, distinct from display messages and long-term memory. */
export function snapshotModelContext(value=[]){
 if(!Array.isArray(value)||value.length>256||value.some(item=>!item||!['user','assistant'].includes(item.role)||typeof item.content!=='string'||item.content.length>256000))throw Error('ASSISTANT_MODEL_CONTEXT_INVALID');
 const history=value.map(({role,content})=>({role,content:role==='user'?withoutTransientObservations(content):content}));
 while(history.length>24||history.reduce((n,item)=>n+item.content.length,0)>64000)history.shift();
 while(history[0]?.role==='assistant')history.shift();
 return history;
}


function withoutTransientObservations(content){
 if(!content.includes('"recentSpeech"')&&!content.includes('"companionContext"'))return content;
 let request;
 try{request=JSON.parse(content)}catch{return content}
 if(request?.kind!=='user-input'||typeof request.protocol!=='string'||typeof request.requestId!=='string'||(!Object.hasOwn(request,'recentSpeech')&&!Object.hasOwn(request,'companionContext')))return content;
 delete request.recentSpeech;
 delete request.companionContext;
 return JSON.stringify(request);
}
/** Project the fresh image to the provider without adding its bytes to retained text history. */
export function readLiveModelImage(readCompanionImage,readToolImage){
 if(readToolImage)return readToolImage();
 const frame=readCompanionImage?.();
 return frame?{mimeType:'image/jpeg',data:Buffer.from(frame).toString('base64')}:undefined;
}
