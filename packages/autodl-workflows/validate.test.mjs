import test from 'node:test';
import assert from 'node:assert/strict';
import {validateAutodlInputs} from './validate.mjs';
import catalog from './catalog.json' with {type:'json'};

test('catalog media accept explicit HTTP(S) references without local retrieval or filename assumptions', () => {
  for (const rule of catalog.flatMap(row=>Object.values(row.input_rules)).filter(rule=>rule.accept_types)) {
    const row = {input_rules:{media:rule}};
    for (const url of ['http://example.org/file','https://example.org/resource?sig=abc']) assert.equal(validateAutodlInputs(row,{media:url}).media,url);
    for (const url of ['https://user:secret@example.org/', 'file:///private/test','C:\\private\\test', 'https://example.org/'+'x'.repeat(8192), ...rule.accept_types.map(mime=>`data:${mime};base64,c2VjcmV0`)]) {
      assert.throws(()=>validateAutodlInputs(row,{media:url}), error=>error.message.includes('HTTP(S)') && !error.message.includes(url));
    }
  }
});
