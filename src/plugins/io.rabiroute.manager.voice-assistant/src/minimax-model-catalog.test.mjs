import assert from 'node:assert/strict';
import test from 'node:test';
import { miniMaxReferenceModels } from './minimax-model-catalog.mjs';

const catalog = endpoint => miniMaxReferenceModels({ endpoint, provider: 'compatible', kind: 'llm', model: 'MiniMax-M4' });

test('MiniMax reference rows separate output types without implying plan access', () => {
  const rows = catalog('https://api.minimax.io/v1/chat/completions');
  const ids = kind => rows.filter(row => row.kind === kind).map(row => row.model);
  assert.deepEqual(ids('llm'), ['MiniMax-M4', 'MiniMax-M4-Highspeed', 'MiniMax-M3.1-Flash', 'MiniMax-M3', 'DeepSeek-Flash']);
  assert.deepEqual(ids('image'), ['MiniMax-H3-Image', 'MiniMax-H3-Image-Highspeed', 'image-01', 'image-01-live']);
  assert.deepEqual(ids('video'), ['MiniMax-H3', 'MiniMax-H3-Highspeed', 'MiniMax-H3-Lite', 'MiniMax-H3-Max', 'MiniMax-Hailuo-2.3', 'MiniMax-Hailuo-2.3-Fast', 'MiniMax-Hailuo-02']);
  assert.deepEqual(ids('tts'), ['speech-2.8-hd', 'speech-2.8-turbo', 'speech-2.6-hd', 'speech-2.6-turbo', 'speech-02-hd', 'speech-02-turbo']);
  assert.equal(new Set(rows.map(row => row.model)).size, rows.length);
  for (const row of rows) assert.deepEqual(Object.keys(row), ['kind', 'model']);
  rows[0].model = 'local-edit';
  assert.equal(catalog('https://api.minimax.io/v1')[0].model, 'MiniMax-M4');
});

test('mainland MiniMax hosts share a regional catalog and global references exclude the domestic model', () => {
  const cn = catalog('https://API.MINIMAX.CN:443/v1/chat/completions');
  assert.deepEqual(catalog('https://api.minimaxi.com/v1/chat/completions'), cn);
  assert.deepEqual(cn.filter(row => row.model === 'MiniMax-Internal-Model'), [{ kind: 'llm', model: 'MiniMax-Internal-Model' }]);
  assert.deepEqual(catalog('https://api.minimax.io/v1/models'), cn.filter(row => row.model !== 'MiniMax-Internal-Model'));
});

test('a proxy, model name or unrelated MiniMax domain cannot opt a connection into the reference list', () => {
  for (const endpoint of [undefined, null, '', 'invalid', 'http://api.minimax.io/v1',
    'https://api.minimax.cn:8443/v1', 'https://api.minimax.io.example.test/v1',
    'https://platform.minimax.cn/v1', 'https://other.example.test/api.minimax.io/v1',
    'https://api.minimax.io@other.example.test', 'https://user@api.minimax.cn/v1']) {
    assert.deepEqual(catalog(endpoint), []);
  }
});

test('an explicitly named local MiniMax connection receives reference capabilities without making them callable', () => {
  const row = { endpoint: 'http://127.0.0.1:18777/v1/chat/completions', provider: 'compatible', name: 'MiniMax API', model: 'MiniMax-M4' };
  const rows = miniMaxReferenceModels(row);
  assert.deepEqual(miniMaxReferenceModels({ ...row, connectionName: 'MiniMax', endpoint: 'http://[::1]/v1/chat/completions' }), rows);
  assert.equal(rows.filter(item => item.kind === 'image').length, 4);
  assert.equal(rows.filter(item => item.kind === 'video').length, 7);
  assert.equal(rows.filter(item => item.kind === 'tts').length, 6);
});

test('a generic local gateway with a MiniMax model stays text-only', () => {
  assert.deepEqual(miniMaxReferenceModels({
    endpoint: 'http://127.0.0.1:18777/v1/chat/completions', provider: 'compatible',
    name: 'Local Gateway', model: 'MiniMax-M4'
  }), []);
});
