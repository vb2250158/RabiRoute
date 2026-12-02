import workflows from '../../../../packages/autodl-workflows/catalog.json' with {type:'json'};
const workflowIds = new Set(workflows.filter(row=>row.outputType==='video').map(({id}) => id));
const available = row => row?.kind === 'video' && row.provider === 'autodl-comfyui' && workflowIds.has(row.model) && row.configured;
const publicModel = ({id,name,model,provider}) => ({id,name,model,providerType:provider});

export function createVideoModelService(connectionSettings, assertCurrent) {
  return Object.freeze({
    async listModels() {
      const {modelServices} = await connectionSettings();
      assertCurrent();
      return modelServices.list().filter(available).map(publicModel);
    },
    async resolveModel(id) {
      const {modelServices} = await connectionSettings();
      assertCurrent();
      const row = modelServices.describe(id);
      if (!available(row)) return null;
      const apiKey = await modelServices.resolve(id);
      assertCurrent();
      return apiKey ? {...publicModel(row),apiKey} : null;
    },
  });
}
