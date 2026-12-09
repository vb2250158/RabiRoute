import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import * as transport from './src/autodlWorkflow.mjs';
import { assetTypes } from './assets.mjs';

export const isHostedVideo = model => typeof model === 'string' && model.startsWith('api:');
export const legacyHostedWorkflowId = 'minimax_h3_lightx2v_no_pic';
const workflows = new Map(transport.AUTODL_WORKFLOWS.filter(row => row.outputType === 'video').map(row => [row.id, row]));
const acceptMedia = transport.isAutodlMediaInput;
export const hostedWorkflowRules = id => workflows.get(id)?.input_rules;
export const hostedWorkflowName = id => workflows.get(id)?.name;

// Store settings for call history separately from provider inputs. The latter
// can include prompts and media references and have their own lifetime.
export function hostedCallSettings(id, inputs) {
  const settings = {};
  for (const [field, rule] of Object.entries(hostedWorkflowRules(id) ?? {})) {
    const value = inputs?.[field];
    if ((['integer', 'number', 'float'].includes(rule.type) && Number.isFinite(value)) ||
        (rule.type === 'boolean' && typeof value === 'boolean') ||
        (rule.type === 'enum' && typeof value === 'string' && rule.options?.some(option => option.label === value))) {
      settings[field] = value;
    }
  }
  return settings;
}

export function hostedCommand(input) {
  if (!isHostedVideo(input.model) || !input.model.slice(4).trim()) throw new Error('请选择已配置的 AutoDL 工作流。');
  const legacy = !Object.hasOwn(input,'workflowId') && !Object.hasOwn(input,'parameters');
  const allowed = legacy ? ['model','prompt','duration','resolution'] : ['model','workflowId','parameters'];
  if (Object.keys(input).some(key => !allowed.includes(key))) throw new Error('工作流命令包含未知字段。');
  const workflowId = legacy ? legacyHostedWorkflowId : input.workflowId;
  const row = workflows.get(workflowId);
  if (!row) throw new Error('请选择输出视频的 AutoDL 工作流。');
  const {model,...fields} = input;
  return {model,workflowId,parameters:transport.validateAutodlInputs(row,legacy ? fields : input.parameters, acceptMedia)};
}

// Keep asset IDs in durable jobs. Each execution target resolves its own files.
export function hostedMediaInputs(command) {
  const rules = workflows.get(command.workflowId)?.input_rules ?? {};
  return Object.entries(command.parameters ?? {}).flatMap(([field, value]) => {
    const kind = rules[field]?.type;
    return Object.hasOwn(assetTypes, kind) && acceptMedia(value, kind) ? [{ field, kind, value }] : [];
  });
}

async function providerInputs(service, job, signal) {
  const inputs = { ...(job.parameters ?? {prompt:job.prompt,duration:job.duration,resolution:job.resolution}) };
  const assets = job.computeOnly ? service.computeAssets : service.assets;
  const staged = new Map();
  for (const { field, kind, value } of hostedMediaInputs(job)) {
    if (!staged.has(value.assetId)) {
      const { file } = await assets.ownedFile(value.assetId, kind, job.externalModelKeyId);
      staged.set(value.assetId, await service.runtime.stageModelInput(file, assetTypes[kind].mime, signal));
    }
    inputs[field] = staged.get(value.assetId);
  }
  return inputs;
}

export async function runHosted(service, job) {
  const api = service.hostedTransport ?? transport, signal = service.controller.signal;
  let message = 'AutoDL 模型不可用，请核对模型服务配置。';
  try {
    const config = await service.videoModels?.resolveModel(job.model.slice(4));
    if (!config?.apiKey || config.providerType !== 'autodl-comfyui' || config.model !== (job.workflowId ?? legacyHostedWorkflowId)) throw new Error();
    const auth = { token: config.apiKey, signal };
    if (!job.providerJobId) {
      if (!job.hostedSubmitted) message = 'AutoDL 素材转传失败，请检查 RabiLink 账号和中转服务。';
      const inputs = !job.hostedSubmitted && await providerInputs(service, job, signal);
      message = 'AutoDL 提交结果未确认，请到供应商核对；不会重新提交。';
      if (job.hostedSubmitted || (job.workflowId && !job.parameters)) throw new Error();
      job.hostedSubmitted = true;
      await service.save(job);
      signal.throwIfAborted();
      job.providerJobId = await api.submitAutodlWorkflow({ ...auth, workflowId:config.model, inputs });
      await service.save(job);
    }
    message = '未能确认 AutoDL 成片，请按原供应商任务编号核对；不会重新提交。';
    const deadline = Date.parse(job.createdAt) + 86400000;
    while (Date.now() < deadline) {
      signal.throwIfAborted();
      let result;
      for (let attempt = 0; ; attempt++) {
        try { result = await api.queryAutodlWorkflow({ ...auth, taskId:job.providerJobId }); break; }
        catch (error) {
          const transient = error instanceof TypeError || error.name === 'TimeoutError' || /^AutoDL API HTTP (408|429|5\d\d)$/.test(error.message);
          if (!transient || attempt >= 3 || signal.aborted) throw error;
          await delay(1000 * 2 ** attempt, undefined, {signal});
        }
      }
      if (result.status === 'FAILED') { message = 'AutoDL 报告生成失败。'; throw new Error(); }
      if (result.status === 'SUCCESS') {
        const expected = transport.AUTODL_WORKFLOWS.find(row => row.id === config.model)?.outputType;
        const selected = result.outputs === undefined && expected === 'video' ? {url:result.outputUrl,fileType:'mp4'} : result.outputs?.find(item => item.type === expected && item.fileType === 'mp4');
        if (!selected?.url) { message = 'AutoDL 回执中没有可用的 MP4 视频。'; throw new Error(); }
        const root = path.join(service.runtime.stateRoot, 'provider-output');
        await fs.mkdir(root,{ recursive:true });
        const filename = `${job.id}-autodl.mp4`, temporary = await fs.mkdtemp(path.join(root,'.autodl-'));
        const file = path.join(temporary,'output.mp4');
        try {
          await api.downloadAutodlOutput({ outputUrl:selected.url, fileType:selected.fileType, destination:file, signal });
          await fs.rename(file,path.join(root,filename));
        } finally { await fs.rm(temporary,{ recursive:true,force:true }); }
        job.output = {filename,subfolder:''}; job.status='succeeded'; job.progress=1;
        return;
      }
      if (!['QUEUED','RUNNING'].includes(result.status)) throw new Error();
      await delay(5000, undefined, { signal });
    }
  } catch { /* Only our redacted messages are persisted. */ }
  if (service.closing && job.providerJobId) return;
  job.status = 'failed'; job.error = message;
}
