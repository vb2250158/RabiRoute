import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AUTODL_WORKFLOWS, submitAutodlWorkflow, queryAutodlWorkflow, downloadAutodlOutput } from './src/autodlWorkflow.mjs';

const token = 'test-only';
const taskId = 'test-task';
const url = 'https://media.example.com/video.mp4?signature=fixture';
const receipt = data => Response.json({code:'Success', data});

test('submit posts the workflow JSON exactly once with raw authorization', async () => {
  const input = { prompt:'test clip', duration:5, resolution:'720p' };
  let calls = 0;
  assert.equal(await submitAutodlWorkflow({ ...input, token, fetchImpl: async (endpoint, init) => {
    calls++;
    assert.equal(endpoint, 'https://autodl.art/api/v1/comfyui/comfyui_workflow/minimax_h3_lightx2v_no_pic');
    assert.equal(init.method, 'POST'); assert.equal(init.headers.Authorization, token);
    assert.equal(init.redirect, 'error'); assert.deepEqual(JSON.parse(init.body), input);
    return receipt({task_id:taskId});
  }}), taskId);
  assert.equal(calls, 1);
});

test('generic workflow forwards the exact inputs; rejects paths before submitting', async () => {
  const inputs = { text: 'hello', n: 2, files: ['example'] };
  const call = workflowId => submitAutodlWorkflow({workflowId, inputs, token, fetchImpl: async (endpoint, init) => {
    assert.equal(init.method,'POST'); assert.equal(endpoint,`https://autodl.art/api/v1/comfyui/comfyui_workflow/${workflowId}`); assert.deepEqual(JSON.parse(init.body),inputs);
    return receipt({task_id:taskId});
  }});
  assert.equal(AUTODL_WORKFLOWS.length,28);
  for (const {id} of AUTODL_WORKFLOWS) assert.equal(await call(id), taskId);
  await assert.rejects(call('WAN2.2ANIMATE-V4-MOTION_RETARGETING'), /Invalid AutoDL workflow ID/);
  await assert.rejects(queryAutodlWorkflow({taskId:'invalid.id',token}), /Invalid AutoDL task ID/);
  await assert.rejects(call('../other'), /Invalid AutoDL workflow ID/);
});

test('downloads WAV and PNG with format-specific checks', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'autodl-media-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const wav = Buffer.from('RIFF0000WAVE');
  const png = Buffer.from('89504e470d0a1a0a00000000','hex');
  for (const [fileType,bytes] of [['wav',wav],['png',png]]) {
    const destination = join(dir,fileType);
    await downloadAutodlOutput({outputUrl:url, destination, fileType, fetchImpl:() => new Response(bytes)});
    assert.deepEqual(await readFile(destination), bytes);
  }
  await assert.rejects(downloadAutodlOutput({outputUrl:url,destination:join(dir,'bad'),fileType:'wav',fetchImpl:() => new Response(png)}), /Invalid AutoDL wav/);
});

test('ambiguous submissions are never repeated', async () => {
  for (const fixture of [() => { throw Error('offline'); }, () => receipt({}), () => Response.json({code:'Failure'})]) {
    let calls = 0;
    await assert.rejects(submitAutodlWorkflow({ token, fetchImpl: () => { calls++; return fixture(); } }));
    assert.equal(calls, 1);
  }
});

test('query checks task identity and returns only recognized states or a usable output', async () => {
  const query = data => queryAutodlWorkflow({ token, taskId, fetchImpl:(endpoint, init) => {
    assert.equal(endpoint, `https://autodl.art/api/v1/comfyui/comfyui_workflow/result/${taskId}`);
    assert.equal(init.method,'GET'); assert.equal(init.headers.Authorization, token);
    return receipt({task_id:taskId, ...data});
  }});
  for (const status of ['QUEUED','RUNNING','FAILED']) assert.deepEqual(await query({status}), {status});
  for (const item of [url, {url}]) assert.deepEqual(await query({status:'SUCCESS', results:[null,item]}), {status:'SUCCESS', outputUrl:url, outputs:[{url, type:'video', fileType:'mp4'}]});
  assert.deepEqual(await query({status:'completed', results:[{url, type:'video', file_type:'mp4', output_type:'output'}]}), {status:'SUCCESS', outputUrl:url, outputs:[{url, type:'video', fileType:'mp4'}]});
  for (const data of [{status:'OTHER'}, {status:'RUNNING',task_id:'other'}, {status:'SUCCESS',results:[]}]) await assert.rejects(query(data));
});

test('downloads without API credentials; invalid links, redirects and corrupt files leave no output', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'autodl-test-'));
  t.after(() => rm(dir, {recursive:true,force:true}));
  const destination = join(dir, 'result.mp4');
  const download = (outputUrl, fetchImpl) => downloadAutodlOutput({outputUrl, destination, fetchImpl});
  for (const bad of ['http://media.example.com/video','https://localhost/a','https://127.1/a','https://169.254.169.254/a','https://[::1]/a','https://user:pw@media.example.com/a']) await assert.rejects(download(bad, () => assert.fail('not called')), /Unsafe/);
  for (const res of [Response.redirect(url), new Response('not an MP4 file'), new Response('')]) {
    await assert.rejects(download(url, () => res));
    await assert.rejects(readFile(destination), {code:'ENOENT'});
  }
  const bytes = await readFile(new URL('../../../packages/autodl-workflows/fixtures/one-frame.mp4',import.meta.url));
  const withoutVideo=Buffer.from(bytes); withoutVideo.write('soun',withoutVideo.indexOf('vide'),'ascii');
  const withoutData=Buffer.from(bytes); withoutData.write('free',withoutData.indexOf('mdat'),'ascii');
  for(const invalid of [bytes.subarray(0, bytes.readUInt32BE()),bytes.subarray(0,-1), withoutVideo, withoutData]) {
    await assert.rejects(download(url,()=>new Response(invalid)),/Invalid AutoDL mp4/);
    await assert.rejects(readFile(destination),{code:'ENOENT'});
  }
  await assert.rejects(downloadAutodlOutput({outputUrl:url,destination,maxBytes:bytes.length-1,fetchImpl:()=>new Response(bytes)}),/exceeds size limit/);
  await assert.rejects(readFile(destination),{code:'ENOENT'});
  for(const maxBytes of [0,1.5,Infinity,512*1024*1024+1]) await assert.rejects(downloadAutodlOutput({outputUrl:url,destination,maxBytes}),/Invalid AutoDL download size limit/);
  assert.equal(await download(url, (target,init) => {
    assert.equal(target,url); assert.equal(init.headers,undefined); assert.equal(init.credentials,'omit'); assert.equal(init.redirect,'error');
    return new Response(bytes);
  }), destination);
  await assert.rejects(download(url, () => assert.fail('not called')), {code:'EEXIST'});
  assert.deepEqual(await readFile(destination),bytes);
});
