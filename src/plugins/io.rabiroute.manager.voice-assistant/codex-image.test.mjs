import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {codexImageBody,readCodexImage} from './src/codex-image.mjs';
import {codexSubscriptionServices} from './src/codex-subscription-services.mjs';
test('Codex image generation and inline edits stay on the image model',()=>{
  assert.deepEqual(codexImageBody({prompt:'a'}),{prompt:'a',model:'gpt-image-2',size:'auto',quality:'auto'});
  const ref='data:image/png;base64,iVBORw0KGgo=';
  assert.deepEqual(codexImageBody({prompt:'x',images:[ref]}).images,[{image_url:ref}]);
  for(const patch of [{prompt:' '},{size:'bad'},{images:['https://example.org']},{images:Array(4).fill(ref)}])
    assert.throws(()=>codexImageBody({prompt:'x',...patch}));
});
test('image response only exposes media',async()=>{
  const raw=JSON.stringify({data:[{b64_json:'iVBORw0KGgo='}],extra:'omit'});
  assert.deepEqual(await readCodexImage(Readable.from([raw.slice(0,6),raw.slice(6)])),{model:'gpt-image-2',mimeType:'image/png',data:'iVBORw0KGgo='});
  await assert.rejects(readCodexImage(Readable.from(['{}'])));
});
test('no implicit account fallback',async()=>{
  await assert.rejects(codexSubscriptionServices().generateImage({id:'unknown',prompt:'a'},undefined,()=>{}),/UNAVAILABLE/);
});
