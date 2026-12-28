import { computerActionDefinition, terminalActionDefinition } from "@shared/agentInteractiveProtocol";

export type InstructionShape = {
  type?: string | string[];
  description?: string;
  const?: unknown;
  enum?: unknown[];
  default?: unknown;
  properties?: Record<string, InstructionShape>;
  required?: string[];
  anyOf?: InstructionShape[];
  oneOf?: InstructionShape[];
  items?: InstructionShape;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
  maxLength?: number;
};

type Shape = InstructionShape;

export type InstructionContract = {
  id: string;
  discovery?: { summary?: string };
  contract: { pathTemplate: string; request: { body: { schema?: Shape } } };
};

export type InstructionTarget = {
  key: string;
  name: string;
  online: boolean;
  capabilities: string[];
  enabled?: boolean;
  terminalShells?: string[];
  disabledFeatures?: string[];
  target: { kind: string } & Record<string, unknown>;
};

export type Instruction = {
  key: string;
  kind: string;
  action: string;
  title: string;
  category: string;
  description?: string;
  transport: 'device' | 'phone-files' | 'terminal' | 'vision';
  path: string;
  branches: Shape[];
  required: string[];
  parameters: Record<string, Shape>;
};

const groups: Record<string, string> = {
  screen: '截图与画面识别', displays: '窗口与显示器', windows: '窗口与显示器', control: '键鼠与触屏', input: '键鼠与触屏',
  annotation: '标注与跟踪', recording: '录屏', file: '文件', upload: '文件', apps: '应用', location: '定位', display: '窗口与显示器',
};

const names: Record<string, string> = {
  'screen.capture': '截取画面', 'screen.capture.background': '后台截图', 'screen.wait': '等待画面', 'screen.status': '查询画面共享',
  'screen.ocr': '识别屏幕文字', 'screen.match-template': '匹配画面模板',
  'windows.list': '列出窗口', 'windows.inspect': '查询窗口控件', 'windows.activate': '切换前台窗口', 'displays.list': '列出显示器',
  'control.begin': '开始控制', 'control.end': '结束控制', 'control.status': '查询控制状态',
  'input.perform': '执行键鼠或触屏', 'input.execute': '执行会话输入', 'input.background': '执行后台输入',
  'input.status': '查询输入结果', 'input.cancel': '取消输入', 'input.gamepad': '执行手柄输入',
  'input.gamepad.status': '查询手柄状态', 'input.gamepad.close': '断开虚拟手柄',
  'annotation.show': '显示标注', 'annotation.update': '更新标注', 'annotation.status': '查询标注', 'annotation.clear': '清除标注',
  'annotation.track.start': '开始跟踪', 'annotation.track.status': '查询跟踪', 'annotation.track.stop': '停止跟踪',
  'recording.export': '导出演示视频或动图',
  'recording.start': '开始录屏', 'recording.pause': '暂停录屏', 'recording.resume': '继续录屏', 'recording.stop': '停止录屏',
  'recording.status': '查询录像状态', 'recording.save': '保存录像', 'recording.clip': '截取录像片段', 'recording.cache.status': '查询录像缓存',
  'file.list': '列出文件', 'file.stat': '查询文件信息', 'file.read': '读取文件', 'file.mkdir': '创建目录', 'file.rename': '重命名文件',
  'file.delete': '删除文件', 'file.settings.read': '读取文件设置', 'file.settings.update': '更新文件设置',
  'upload.begin': '开始上传', 'upload.write': '上传数据块', 'upload.status': '查询上传', 'upload.commit': '完成上传', 'upload.abort': '取消上传',
  'apps.list': '列出应用', 'apps.open': '打开应用', 'location.read': '读取位置', 'location.settings.read': '读取定位设置',
  'location.settings.update': '更新定位设置', 'display.open': '打开独立屏', 'display.close': '关闭独立屏',
  list: '列出终端', open: '打开终端', get: '读取终端状态', input: '发送终端输入', resize: '调整终端尺寸', close: '关闭终端',
};

const supplied = new Set(['action', 'target', 'targetGuid', 'webSessionToken']);
const existingRequest = new Set(['input.status', 'input.cancel']);

function alternatives(shape: Shape): Shape[] { return shape.anyOf ?? shape.oneOf ?? [shape]; }

export function deviceInstructions(operation: InstructionContract): Instruction[] {
  const schema = operation.contract.request.body.schema;
  if (!schema) return [];
  const transport = operation.id.endsWith('phone-files.execute') ? 'phone-files' : operation.id.endsWith('terminals.execute') ? 'terminal'
    : operation.id.endsWith('vision.execute') ? 'vision' : 'device';
  const entries = new Map<string, Instruction>();
  for (const branch of alternatives(schema)) {
    const { action, target, ...parameters } = branch.properties ?? {};
    const kinds = target ? alternatives(target).map(branch => branch.properties?.kind?.const) : [transport === 'phone-files' ? 'phone' : 'computer'];
    for (const kind of kinds) for (const value of action?.enum ?? [action?.const]) {
      if (typeof kind !== 'string') continue;
      if (typeof value !== 'string') continue;
      const key = `${kind}:${transport}:${value}`;
      const existing = entries.get(key);
      if (existing) {
        existing.branches.push(branch);
        Object.assign(existing.parameters, parameters);
      } else entries.set(key, {
        key, kind, transport, action: value, path: operation.contract.pathTemplate, title: names[value] ?? value,
        category: transport === 'terminal' ? '终端' : value.startsWith('input.gamepad') ? '手柄' : groups[value.split('.')[0]] ?? '设备操控',
        description: branch.description ?? action?.description, branches: [branch], required: branch.required ?? [], parameters,
      });
    }
  }
  return [...entries.values()];
}

function example(shape: Shape): unknown {
  if (shape.default !== undefined) return shape.default;
  if (shape.const !== undefined) return shape.const;
  if (shape.enum?.length) return shape.enum[0];
  if (shape.anyOf || shape.oneOf) return example(alternatives(shape)[0]);
  if (shape.type === 'object' || shape.properties) return Object.fromEntries((shape.required ?? []).map(key => [key, example(shape.properties?.[key] ?? {})]));
  if (shape.type === 'array') return shape.items ? [example(shape.items)] : [];
  if (shape.type === 'boolean') return false;
  if (shape.type === 'number' || shape.type === 'integer') return 0;
  return '';
}

export function instructionExample(item: Instruction) {
  const primary = item.branches[0];
  return Object.fromEntries(item.required.filter(key => !supplied.has(key) && (key !== 'requestId' || existingRequest.has(item.action)))
    .map(key => [key, example(primary.properties?.[key] ?? {})]));
}

export function instructionFields(item: Instruction) {
  return Object.entries(item.parameters).filter(([key]) => !supplied.has(key)).map(([name, shape]) => {
    const variants = item.branches.filter(branch => branch.properties?.[name]);
    const required = variants.filter(branch => branch.required?.includes(name)).length;
    const shapes = variants.map(branch => branch.properties![name]);
    const distinct = shapes.filter((value, index) => shapes.findIndex(other => JSON.stringify(other) === JSON.stringify(value)) === index);
    return { name, shape: distinct.length > 1 ? { anyOf: distinct, description: shape.description } : shape,
      presence: name === 'requestId' && automaticInstructionRequestId(item) ? '自动生成'
        : required === item.branches.length ? '必填'
          : required || variants.length < item.branches.length ? '按用法而定' : '选填' };
  });
}

export function automaticInstructionRequestId(item: Instruction) {
  return item.required.includes('requestId') && !existingRequest.has(item.action);
}

export function instructionSection(item: Instruction): "desktop" | "terminal" | "files" | "mobile" {
  if (item.kind !== "computer") return "mobile";
  if (item.transport === "terminal") return "terminal";
  return computerActionDefinition(item.action)?.feature === "files" ? "files" : "desktop";
}

export function instructionAvailability(item: Instruction, target?: InstructionTarget): string {
  if (!target) return '选择设备后试运行';
  if (!target.online) return '设备离线';
  if (target.target.kind !== item.kind) return '设备不支持此指令';
  if (item.kind === "computer") {
    const terminal = item.transport === "terminal";
    const desktop = terminal ? undefined : computerActionDefinition(item.action);
    const recovery = terminal ? terminalActionDefinition(item.action)?.recovery : desktop?.recovery;
    const feature = terminal ? "terminal" : desktop?.feature ?? (item.transport === "vision" ? "observation" : undefined);
    if (recovery) return "";
    if (target.enabled === false) return "此电脑已停用";
    if (feature && target.disabledFeatures?.includes(feature)) return "此电脑已关闭该功能";
    if (terminal) {
      if (!target.terminalShells) return "终端能力待确认，请在电脑卡片中查询";
      return target.terminalShells.length ? "" : "此电脑没有可用的 Shell";
    }
    if (desktop?.capability) return target.capabilities.includes(desktop.capability) ? "" : "设备不支持此指令";
  }
  const prefix = item.action.split('.')[0];
  const required = item.kind === 'phone'
    ? item.transport === 'phone-files' ? 'phone-files-v1' : ({ screen: 'phone-screen-v1', input: 'phone-input-v1', apps: 'phone-apps-v1', location: 'phone-location-v1' } as Record<string, string>)[prefix]
    : item.kind !== 'computer' ? undefined
      : item.action === 'input.background' ? 'backgroundInput'
      : item.action === 'screen.capture.background' ? 'backgroundCapture'
      : item.action === 'windows.activate' ? 'windowActivation'
      : item.action === 'recording.export' ? 'recordingExport'
      : item.action.startsWith('annotation.track.') ? 'tracking'
      : item.action.startsWith('input.gamepad') ? 'gamepad'
      : ({ screen: 'screenshots', displays: 'screenshots', windows: 'windows', input: 'input', control: 'input', annotation: 'annotation', recording: 'screenRecording', file: 'files', upload: 'files' } as Record<string, string>)[prefix];
  return required && !target.capabilities.includes(required) ? '设备不支持此指令' : '';
}
