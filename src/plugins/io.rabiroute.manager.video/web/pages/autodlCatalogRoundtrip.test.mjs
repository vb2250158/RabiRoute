import test from 'node:test';
import assert from 'node:assert/strict';
import rows from '../../../../../packages/autodl-workflows/catalog.json' with { type:'json' };
import {validateAutodlInputs} from '../../../../../packages/autodl-workflows/validate.mjs';
import {workflowDefaults,workflowValues,mediaRule} from './workflowParameters.ts';
test('规范目录覆盖 28 项 326 个字段',()=>{assert.equal(rows.length,28);assert.equal(rows.reduce((n,r)=>n+Object.keys(r.input_rules).length,0),326);});
for(const row of rows) test(`表单与后端双向兼容：${row.id}`,()=>{
  const rules=row.input_rules, values=workflowDefaults(rules);
  for(const [key,f] of Object.entries(rules)) values[key]=mediaRule(f)?'https://example.invalid/input':f.type==='enum'?f.options[0].label:f.type==='boolean'?false:['integer','number'].includes(f.type)?String(f.min??0):'测'.repeat(Math.max(1,f.min_length??1));
  const actual=workflowValues(rules,values);assert.deepEqual(Object.keys(actual).sort(),Object.keys(rules).sort());assert.deepEqual(validateAutodlInputs(row,actual),actual);assert.deepEqual(workflowValues(rules,validateAutodlInputs(row,actual)),actual);
  for(const [key,r] of Object.entries(rules)) if(r.required){const invalid={...actual};delete invalid[key];assert.throws(()=>workflowValues(rules,invalid));assert.throws(()=>validateAutodlInputs(row,invalid));}
});
