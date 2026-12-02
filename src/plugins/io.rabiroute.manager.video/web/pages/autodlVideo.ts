import type { ApiModelCatalog, AutoDlWorkflow } from '../../../../../ribiwebgui/src/components/apiModelCatalog';
import { workflowValues } from './workflowParameters.ts';
export type CloudOption = {id:string;label:string;provider:string;workflow:AutoDlWorkflow};
export function autodlVideoModels(catalog:ApiModelCatalog):CloudOption[] {
  const workflows=catalog.providers.video?.find(p=>p.id==='autodl-comfyui')?.workflows || [];
  return catalog.services.flatMap(row=>{
    const workflow=workflows.find(w=>w.id===row.model);
    return row.id && row.configured && row.kind==='video' && row.provider==='autodl-comfyui' && workflow ? [{id:`api:${row.id}`,label:row.name,provider:'AutoDL',workflow}] : [];
  });
}
export function autodlCommand(option:CloudOption,values:Record<string,unknown>,validate=true) {
  return {model:option.id,workflowId:option.workflow.id,parameters:workflowValues(option.workflow.input_rules,values,validate)};
}
