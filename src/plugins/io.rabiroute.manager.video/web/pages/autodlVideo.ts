import type { ApiModelCatalog, AutoDlWorkflow, SharedApiModelService } from '../../../../../ribiwebgui/src/components/apiModelCatalog';
import workflows from '../../../../../packages/autodl-workflows/catalog.json';
import { workflowValues } from './workflowParameters.ts';
export type CloudOption = {id:string;label:string;provider:string;workflow:AutoDlWorkflow};
export function autodlVideoModels(catalog:ApiModelCatalog):CloudOption[] {
  const providerWorkflows=catalog.providers.video?.find(p=>p.id==='autodl-comfyui')?.workflows || [];
  return projectModels(catalog.services, providerWorkflows);
}
export function sharedAutodlVideoModels(services: SharedApiModelService[]): CloudOption[] {
  const videoWorkflows = workflows.filter(workflow => workflow.outputType === "video").map(workflow => ({
    ...workflow,
    input_rules: Object.fromEntries(Object.entries(workflow.input_rules).filter(([, rule]) => rule !== undefined))
  }));
  return projectModels(services.filter(row => row.callable), videoWorkflows);
}
function projectModels(services: readonly { id?: string; name: string; kind: string; provider: string; model: string; configured?: boolean }[], workflows: readonly AutoDlWorkflow[]): CloudOption[] {
  return services.flatMap(row=>{
    const workflow=workflows.find(w=>w.id===row.model && w.outputType==="video");
    return row.id && row.configured && row.kind==='video' && row.provider==='autodl-comfyui' && workflow ? [{id:`api:${row.id}`,label:row.name,provider:'AutoDL',workflow}] : [];
  });
}
export function autodlCommand(option:CloudOption,values:Record<string,unknown>,validate=true) {
  return {model:option.id,workflowId:option.workflow.id,parameters:workflowValues(option.workflow.input_rules,values,validate)};
}
