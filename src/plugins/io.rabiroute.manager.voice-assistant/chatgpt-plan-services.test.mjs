import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chatGPTPlanServices} from './src/chatgpt-plan-services.mjs';

test('Rabi-owned subscription refresh, catalog, exact model and completed Responses stream', async t=>{
  const directory=await mkdtemp(join(tmpdir(),'rabi-plan-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const file=join(directory,'a'.repeat(64)+'.dpapi');
  await writeFile(file,JSON.stringify({clientId:'fixture-client',refreshToken:'fixture-old',expiresAt:0}));
  const requests=[];
  const services=chatGPTPlanServices({directory,protect:s=>s,fetcher:async(url,opt)=>{
    requests.push(url);
    if(url.endsWith('/oauth/token')){
      assert.equal(opt.body.get('client_id'),'fixture-client');
      assert.equal(opt.body.get('refresh_token'),'fixture-old');
      return Response.json({access_token:'fixture-grant',refresh_token:'fixture-next',expires_in:3600});
    }
    assert.equal(opt.headers.authorization,'Bearer fixture-grant');
    if(url.endsWith('/models'))return Response.json({data:[{id:'model-a'},{id:'model-b'}]});
    const body=JSON.parse(opt.body);
    assert.equal(body.model,'model-b');assert.equal(body.store,false);
    return new Response('data: {"type":"response.output_text.delta","delta":"ORCHID"}\n\ndata: {"type":"response.completed","response":{"status":"completed"}}\n\n');
  }});
  const rows=await services.list();
  assert.deepEqual(rows.map(row=>row.model),['model-a','model-b']);
  const answer=await services.generate(rows[1].id,'test',[],new AbortController().signal);
  assert.equal(answer,'ORCHID');assert.equal(requests.length,3);
  assert.equal(JSON.parse(await readFile(file,'utf8')).refreshToken,'fixture-next');
});
