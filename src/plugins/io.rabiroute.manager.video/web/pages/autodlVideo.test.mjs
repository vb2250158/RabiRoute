import test from 'node:test';
import assert from 'node:assert/strict';
import { autodlVideoModels, sharedAutodlVideoModels, autodlCommand } from './autodlVideo.ts';
import { workflowDefaults } from './workflowParameters.ts';

const workflow = {
  id: 'one-flow',
  name: '测试视频工作流',
  uuid: '00000000-0000-4000-8000-000000000001',
  outputType: 'video',
  input_rules: {
    length: { type: 'integer', min: 1, max: 5, default: 1 },
    picture: { type: 'image', required: true },
    flag: { type: 'boolean', default: false },
    audio: { type: 'audio', default: 'default_local_path:file' },
    size: { type: 'enum', options: [{ label: '竖' }] }
  }
};
const audioWorkflow = { ...workflow, id: 'audio-flow', outputType: 'audio' };
const service = { id: 'record', configured: true, kind: 'video', provider: 'autodl-comfyui', name: '云工作流', model: workflow.id };
const catalog = {
  providers: { video: [{ id: service.provider, workflows: [workflow, audioWorkflow] }] },
  services: [
    service,
    { ...service, id: 'absent', model: 'removed' },
    { ...service, id: 'unset', configured: false },
    { ...service, id: 'audio', model: audioWorkflow.id }
  ]
};
const picture = 'https://example.org/image.png';

test('按配置记录选择有效的视频工作流', () => {
  assert.deepEqual(autodlVideoModels(catalog).map(option => option.id), ['api:record']);
});

test('uses the model host video workflow even if it is absent from the client catalog', () => {
  const declared = { ...service, provider: 'fixture-provider', invocation: 'video-workflow', callable: true, workflow };
  const disabled = { ...service, id: 'disabled', invocation: null, callable: false, workflow };
  const bad = { ...declared, id: 'mismatched', model: 'other-workflow' };
  assert.deepEqual(autodlVideoModels({ services: [declared, disabled, bad], providers: {} }), [
    { id: 'api:record', label: service.name, provider: 'AutoDL', workflow }
  ]);
  const [option] = sharedAutodlVideoModels([declared, disabled, bad]);
  assert.equal(option.workflow, workflow);
  assert.deepEqual(autodlCommand(option, { picture, length: 3 }), {
    model: 'api:record', workflowId: workflow.id, parameters: { picture, length: 3 }
  });
});

test('只发送所选工作流的参数，保留 false，不传内部媒体占位符', () => {
  const [option] = autodlVideoModels(catalog);
  assert.ok(option);
  const values = workflowDefaults(workflow.input_rules);
  assert.deepEqual(values, { length: 1, flag: false });
  assert.deepEqual(autodlCommand(option, { ...values, length: '2', picture, extra: 'x' }), {
    model: 'api:record',
    workflowId: workflow.id,
    parameters: { length: 2, picture, flag: false }
  });
});

test('媒体、必填、枚举和数值范围按当前工作流校验', () => {
  const [option] = autodlVideoModels(catalog);
  assert.ok(option);
  assert.throws(() => autodlCommand(option, {}), /^Error: 请填写 picture。$/);
  assert.throws(() => autodlCommand(option, { picture: 'C:/image.png' }), /请为 picture 提供.*assetId.*HTTP\(S\) 链接/);
  const uploaded = { assetId: '59e6a441-7811-4434-97b7-d094da01da8d' };
  assert.deepEqual(autodlCommand(option, { picture: uploaded }).parameters.picture, uploaded);
  assert.throws(() => autodlCommand(option, { picture, length: 6 }), /^Error: 工作流参数 length 不符合格式或取值范围。$/);
  assert.throws(() => autodlCommand(option, { picture, size: '横' }), /^Error: 工作流参数 size 不符合格式或取值范围。$/);
});
