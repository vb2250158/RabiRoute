import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { parse } from '@vue/compiler-sfc';
const sfc = parse(readFileSync(new URL('../src/components/ApiModelServices.vue', import.meta.url), 'utf8')).descriptor;
const source = ts.createSourceFile('setup.ts', sfc.scriptSetup.content, ts.ScriptTarget.Latest, true);
const save = source.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === 'save');
const ref = value => ({ value });
async function submit(kind, model, autodl) {
  const posts = []; const formError = ref('');
  const ctx = { draft: ref({ kind, model, voice: 'ordinary' }), provider: ref({ workflows: [{ id: 'motion', name: '动作迁移' }, { id: 'indextts2-v1' }] }), isAutoDl: ref(autodl), saving: ref(false), key: ref(''), label: a => a, original: ref(null), formError, controller: new AbortController(), cachedCatalog: null, load: async () => {}, fetch: async () => ({ ok: true, json: async () => ({ applicationGenerationId:'a', managerInstanceId:'m' }) }), request: async (_, req) => posts.push(JSON.parse(req.body)) };
  await vm.runInNewContext(ts.transpile(save.getText(source)) + '\nsave()',ctx);return { posts, error: formError.value };
}
test('autocomplete search is not required; other native validations remain', () => {
  const html=sfc.template.content; assert.doesNotMatch(html.match(/<v-autocomplete\b[^>]*v-model="draft.model"[^>]*>/)[0],/\brequired\b/);assert.doesNotMatch(html,/novalidate/i); assert.match(html,/v-model="draft.name" required/);assert.match(html,/v-if="kind === 'tts' && !isAutoDl" v-model="draft.voice" required/);
});
test('submit accepts selected ID, rejects title, empty and obsolete IDs', async () => {assert.equal((await submit('video','motion',true)).posts[0].model,'motion'); for(const model of ['', '动作迁移','removed']){const r=await submit('video',model,true);assert.equal(r.posts.length,0);assert.ok(r.error);}});
test('IndexTTS2 strips stale voice; ordinary TTS preserves voice',async()=>{assert.ok(!('voice' in (await submit('tts','indextts2-v1',true)).posts[0]));assert.equal((await submit('tts','other',false)).posts[0].voice,'ordinary');});
