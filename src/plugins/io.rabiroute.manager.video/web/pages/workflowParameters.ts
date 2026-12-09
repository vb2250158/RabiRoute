import { validateAutodlInputs } from '../../../../../packages/autodl-workflows/validate.mjs';
export type WorkflowRule = { type:string; required?:boolean; default?:unknown; min?:number; max?:number; min_length?:number; max_length?:number; options?:{label:string}[]; accept_types?:string[] };
export type WorkflowRules = Record<string,WorkflowRule>;
export const mediaRule = (rule:WorkflowRule) => ['image','audio','video'].includes(rule.type);
export function workflowDefaults(rules:WorkflowRules) {
  return Object.fromEntries(Object.entries(rules).filter(([,r])=>r.default != null && r.default !== '' && !String(r.default).startsWith('default_local_path:')).map(([k,r])=>[k,r.default]));
}
export function workflowValues(rules:WorkflowRules, values:Record<string,unknown>, validate=true, acceptMediaInput?: (value: unknown, kind: string) => boolean) {
  const result:Record<string,unknown>={};
  for(const [key,r] of Object.entries(rules)) {
    const v=values[key];
    if(v==null || v==='') continue;
    result[key]=(r.type==='integer'||r.type==='number') && typeof v==='string' && v.trim() ? Number(v) : v;
  }
  return validate ? validateAutodlInputs({input_rules:rules},result,acceptMediaInput) : result;
}
