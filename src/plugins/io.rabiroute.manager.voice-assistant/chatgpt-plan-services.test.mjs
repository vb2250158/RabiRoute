import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import { EventEmitter } from 'node:events';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import { Readable } from 'node:stream';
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

test('legacy Codex plans require a proxy for refresh, discovery and each streamed call', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'rabi-plan-http-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'b'.repeat(64) + '.dpapi');
  const original = JSON.stringify({ clientId:'fixture-client',refreshToken:'fixture-old',expiresAt:0 });
  await writeFile(file, original);
  const saved = { HTTPS_PROXY: process.env.HTTPS_PROXY, NO_PROXY: process.env.NO_PROXY };
  const calls = [];
  const stub = t.mock.method(https, 'request', (url, options, done) => {
    assert.equal(options.agent?.proxy?.hostname, 'fixture.invalid');
    assert.equal(options.rejectUnauthorized, true);
    const path = new URL(url).pathname;
    const req = new EventEmitter();
    req.end = body => {
      calls.push(path);
      if (path.endsWith('/token')) {
        assert.equal(new URLSearchParams(body).get('refresh_token'), 'fixture-old');
        assert.match(options.headers['content-type'], /form-urlencoded/);
      }
      const data = path.endsWith('/token') ? '{"access_token":"fixture","refresh_token":"next","expires_in":3600}'
        : path.endsWith('/models') ? '{"data":[{"id":"test"}]}'
        : 'data: {"type":"response.output_text.delta","delta":"hello"}\n\ndata: {"type":"response.completed","response":{"status":"completed"}}\n\n';
      done(Object.assign(Readable.from([Buffer.from(data)]), { statusCode: 200 }));
    };
    return req;
  });
  syncBuiltinESMExports();
  t.mock.method(globalThis, 'fetch', () => assert.fail('must not use direct fetch'));
  t.after(() => {
    stub.mock.restore(); syncBuiltinESMExports();
    for (const [k,v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  });
  const service = chatGPTPlanServices({directory,protect: s => s});
  process.env.HTTPS_PROXY = 'http://fixture.invalid:8888';
  process.env.NO_PROXY = '*';
  const required = { message:'MODEL_SERVICE_CODEX_PROXY_REQUIRED' };
  await assert.rejects(service.get('plan-test'), required);
  assert.equal(await readFile(file,'utf8'), original);
  assert.deepEqual(calls, []);
  process.env.NO_PROXY = 'localhost';
  const [model] = await service.list();
  const generate = () => service.generate(model.id, 'hi', [], new AbortController().signal);
  assert.equal(await generate(), 'hello');
  process.env.NO_PROXY = 'api.openai.com';
  await assert.rejects(generate(), required);
  assert.deepEqual(calls, ['/api/accounts/oauth/token','/v1/models','/v1/responses']);
});
