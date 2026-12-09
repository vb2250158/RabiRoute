import type { ApiModelCatalog, ApiModelService, AutoDlWorkflow, SharedApiModelService } from '../../../../../ribiwebgui/src/components/apiModelCatalog';
import workflows from '../../../../../packages/autodl-workflows/catalog.json';
import { workflowValues } from './workflowParameters.ts';
import { isAutodlMediaInput } from '../../../../../packages/autodl-workflows/validate.mjs';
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
function projectModels(services: readonly Pick<ApiModelService, "id" | "name" | "kind" | "provider" | "model" | "configured" | "invocation" | "workflow">[], workflows: readonly AutoDlWorkflow[]): CloudOption[] {
  return services.flatMap(row=>{
    if (!row?.id || !row.configured || row.kind !== 'video') return [];
    const workflow = row.invocation === 'video-workflow' ? row.workflow
      : row.invocation === undefined && row.provider === 'autodl-comfyui' ? workflows.find(w => w.id === row.model) : undefined;
    if (workflow?.id !== row.model || workflow.outputType !== 'video') return [];
    return [{id:`api:${row.id}`,label:row.name,provider:'AutoDL',workflow}];
  });
}
export function autodlCommand(option:CloudOption,values:Record<string,unknown>,validate=true) {
  return {model:option.id,workflowId:option.workflow.id,parameters:workflowValues(option.workflow.input_rules,values,validate,isAutodlMediaInput)};
}
