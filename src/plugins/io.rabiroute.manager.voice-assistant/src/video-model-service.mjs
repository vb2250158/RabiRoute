import { withModelServiceInvocation } from './shared-model-services.mjs';
const available = row => row?.kind === 'video' && row.configured && withModelServiceInvocation(row).invocation === 'video-workflow';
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
