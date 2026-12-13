// Pure graph contracts are shared by persistence, execution and the web editor.
import { canvasParameterNamePattern } from "./workbenchAttachmentReferences.mjs";

export class WorkbenchValidationError extends Error {}
const fail = message => { throw new WorkbenchValidationError(message); };
const object = value => value && typeof value === "object" && !Array.isArray(value);
// 文本/连线的字符上限。2026-12-05 从 24,000 提到 500,000：
// 旧值沿用自小窗口时代，一份 raw-*.jsonl 就 100 KB+，连进来必被挡。
// 500k 字约为 1M token 上下文的一半，给提示词和产出行留余量。
export const TEXT_LIMIT_CHARS = 500000;
export const COMMAND_INPUT_PARAMETER = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
export const cliProviderIdPattern = "^[A-Za-z][A-Za-z0-9_.-]{0,63}$";
const cliProviderId = new RegExp(cliProviderIdPattern);
export function isCliNode(node) {
  return Boolean(node?.kind === "command" || (node?.kind === "agent" && node.config?.cli && !node.config.manualContent));
}
export function isSpeechStep(node) {
  return node?.kind === 'generate' && node.config?.mediaKind === 'audio';
}

// Only explicitly enabled native cards can run. A reference recording remains an asset.
export function validateSpeechStep(node) {
  const {command, jobId, deviceId, itemList, assetId} = node.config;
  if (jobId || deviceId || itemList || assetId || !object(command) || typeof command.model !== 'string' ||
      Object.keys(command).some(key => !['model','voice','speed','language','instructions','prompt','inputFormat'].includes(key)) ||
      (command.inputFormat != null && !['segments','text'].includes(command.inputFormat)) ||
      !/^speech:tts:local-tts\/[\w.-]{1,100}$/.test(command.model) || typeof command.prompt !== 'string' ||
      typeof command.voice !== 'string' || !command.voice.trim() || command.voice.length > 200 || /[:/\\\x00-\x1f]/.test(command.voice) ||
      !Number.isFinite(command.speed) || command.speed < .25 || command.speed > 4 ||
      command.language != null && (typeof command.language !== 'string' || command.language.length > 32) ||
      command.instructions != null && (typeof command.instructions !== 'string' || command.instructions.length > 2000))
    fail('请为音频步骤选择本机语音模型、有效声线和语速。');
  const files = node.requirements;
  if (!Array.isArray(files) || files.length !== 2) fail('音频步骤需要声明音轨和时间轴。');
  for (const [key, ext] of [['audio','.wav'], ['timing','.json']]) {
    const file = files.find(row => row?.key === key);
    if (!file || (file.root ?? 'output') !== 'output' || file.freshness !== 'produced' || file.required === false ||
        (file.type ?? 'file') !== 'file' || !relativeMaterialPath(file.path).toLowerCase().endsWith(ext) || /[*?<>"|]/.test(file.path))
      fail(`音频步骤的 ${key} 必须是输出目录内的 ${ext} 文件。`);
  }
}

export function producesWorkbenchText(node) {
  return node?.kind === "web-search" || (node?.kind === "agent" && node.config?.textOutput === true);
}
export const AGENT_REPLY_ARTIFACT_KEY = "agent-final-reply";
export const AGENT_REPLY_FILENAME = "最终回复.md";
export function supportsAgentReplyArtifact(node) {
  return node?.kind === "agent" && !node.config?.manualContent && !node.config?.apiModelId &&
    node.config?.textOutput !== true && !!(node.config?.cli || node.config?.target?.threadId || node.config?.agentBindingKey) &&
    !node.requirements?.some(row => row.key === AGENT_REPLY_ARTIFACT_KEY);
}
export function includesAgentReplyArtifact(node, hasOtherProducts = false) {
  if (!supportsAgentReplyArtifact(node)) return false;
  const mode = node.config.finalReplyArtifact ?? "auto";
  return mode === "include" || (mode === "auto" && !hasOtherProducts);
}
// Validate the expanded run graph with the same command parser used by media.submit.
export function validateHostedVideoNodes(nodes, models, parseCommand, snapshot, workflowRules) {
  const registered = new Map(models.map(model => [`api:${model.id}`, model]));
  for (const node of nodes) {
    if (node.config.deviceId) fail("云端视频不能指定执行设备。");
    const command = node.config.command, record = registered.get(command.model);
    if (!record) fail("所选视频模型服务不可用。");
    if (command.workflowId !== undefined && command.workflowId !== record.model) fail("所选工作流与模型配置不匹配。");
    const target = node.config.legacyCardId || node.id;
    for (const link of snapshot.mediaLinks ?? []) {
      if (link.to !== target || link.parameter === undefined) continue;
      const source = snapshot.graph.nodes.find(n => (n.config.legacyCardId || n.id) === link.from);
      const rules = workflowRules.get(record.model);
      if (!source || !rules || !Object.hasOwn(rules,link.parameter) || rules[link.parameter].type !== source.config.mediaKind) fail('连线素材类型与工作流字段不匹配。');
      const { assetId, providerUrl } = source.config;
      if (!assetId && !providerUrl) fail(`请先上传 ${link.parameter} 对应的素材。`);
      command.parameters = {...command.parameters,[link.parameter]:assetId ? { assetId } : providerUrl};
    }
    const normalized = parseCommand(command);
    if (normalized.workflowId !== undefined && normalized.workflowId !== record.model) fail('所选工作流与模型配置不匹配。');
    node.config.command = normalized;
  }
}
export function relativeMaterialPath(value) {
  if (typeof value !== "string" || !value || value.includes("\\") || value.includes(":") || value.startsWith("/")
    || value.split("/").some(part => !part || part === "." || part === "..") || /[\x00-\x1f]/.test(value)) fail("材料路径必须是绑定目录内的相对路径。");
  return value;
}
export function projectResourceRefs(node) {
  if (node?.kind !== "resource") return [];
  return (node.config.paths ?? []).map(path => ({ key: path, root: "workbenchProject", path }));
}
export function collectsCommandArtifacts(node) {
  if (node?.kind !== "command") return false;
  const mode = node.config?.commandArtifactMode;
  return mode === "combined" || (mode === "auto" && !node.requirements?.length);
}
export function matchesCollectedArtifact(node, original, artifact) {
  return artifact.autoCollected === true && collectsCommandArtifacts(node) && collectsCommandArtifacts(original) &&
    (node.config.commandArtifactRoot ?? "output") === (original.config.commandArtifactRoot ?? "output") &&
    (node.config.commandArtifactDirectory ?? "") === (original.config.commandArtifactDirectory ?? "");
}
const textFileTypes = /\.(?:txt|md|jsonl?|csv|srt|vtt|ya?ml|log)$/i;
const projectMediaTypes = {
  png: ["image", "image/png"], jpg: ["image", "image/jpeg"], jpeg: ["image", "image/jpeg"],
  webp: ["image", "image/webp"], gif: ["image", "image/gif"],
  wav: ["audio", "audio/wav"], mp4: ["video", "video/mp4"],
};
export function projectAttachmentType(file) {
  if (textFileTypes.test(file)) return { kind: "text", mime: "text/plain; charset=utf-8" };
  const extension = file.slice(file.lastIndexOf(".") + 1).toLowerCase();
  if (!file.includes(".") || !Object.hasOwn(projectMediaTypes, extension)) return undefined;
  const [kind, mime] = projectMediaTypes[extension];
  return { kind, mime };
}
const additionalPreviewMediaTypes = {
  bmp: "image/bmp", avif: "image/avif", mov: "video/quicktime", webm: "video/webm",
  mkv: "video/x-matroska", avi: "video/x-msvideo", m4v: "video/mp4",
  mp3: "audio/mpeg", m4a: "audio/mp4", aac: "audio/aac", flac: "audio/flac",
  ogg: "audio/ogg", opus: "audio/ogg",
};
export function workbenchPreviewMime(file) {
  const mime = projectAttachmentType(file)?.mime;
  const extension = file.slice(file.lastIndexOf(".") + 1).toLowerCase();
  return mime ?? (file.includes(".") && Object.hasOwn(additionalPreviewMediaTypes, extension)
    ? additionalPreviewMediaTypes[extension] : undefined);
}
function unique(rows, label) {
  if (!Array.isArray(rows) || rows.length > 10000) fail(`${label}列表无效。`);
  const ids = new Set();
  for (const row of rows) {
    if (!object(row) || typeof row.id !== "string" || !row.id || row.id.length > 200 || ids.has(row.id)) fail(`${label}身份缺失或重复。`);
    ids.add(row.id);
  }
  return ids;
}
export function validateGraph(graph, definition) {
  if (!object(graph)) fail("画布图无效。");
  const ids = unique(graph.nodes, "节点"), edgeIds = unique(graph.edges, "边"), groupIds=unique(graph.groups, "分组");
  if(new Set([...ids,...edgeIds,...groupIds]).size!==ids.size+edgeIds.size+groupIds.size)fail("节点、边与分组的身份不能重复。");
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  const incoming = new Map(graph.nodes.map(node => [node.id, []])), outgoing = new Map(graph.nodes.map(node => [node.id, []]));
  for (const node of graph.nodes) {
    if (!definition.capabilities[node.kind]) fail(`不支持的节点能力：${node.kind}`);
    if (!object(node.config)) fail(`节点 ${node.id} 缺少配置。`);
    if (node.kind === "resource" && node.config.paths !== undefined) {
      const paths = node.config.paths;
      if (!Array.isArray(paths) || paths.length > 1000 || new Set(paths).size !== paths.length) fail("项目资源路径列表无效或重复。");
      for (const file of paths) {
        relativeMaterialPath(file);
        if (/[?*]/.test(file)) fail("项目资源路径须指向单个文件。");
      }
    }
    if (node.kind === "agent" && node.config.finalReplyArtifact !== undefined &&
      !["auto", "exclude", "include"].includes(node.config.finalReplyArtifact)) fail("最终回复收录方式无效。");
    if (node.kind === "command") {
      const { commandArtifactMode, commandArtifactRoot, commandArtifactDirectory } = node.config;
      if (commandArtifactMode !== undefined && !["manual", "auto", "combined"].includes(commandArtifactMode)) fail("命令产物收集方式无效。");
      if (commandArtifactRoot !== undefined && !["output", "project"].includes(commandArtifactRoot)) fail("命令产物收集位置无效。");
      if (commandArtifactDirectory !== undefined && commandArtifactDirectory !== "") relativeMaterialPath(commandArtifactDirectory);
      if (collectsCommandArtifacts(node) && commandArtifactRoot === "project" && !commandArtifactDirectory) fail("请选择项目中的产物子目录。");
    }
    if (isSpeechStep(node)) validateSpeechStep(node);
    if (node.kind === "web-search" && (typeof node.config.query !== "string" || node.config.query.length > 2000))
      fail("搜索词须为最多 2,000 字符的文本。");
    // Search pools keep the model's version dots in their ID (e.g. codex-search-gpt-6.2-sol).
    const { searchServiceId } = node.config;
    if (searchServiceId !== undefined &&
      (node.kind !== "web-search" || typeof searchServiceId !== "string" || searchServiceId.length > 128 || !/^[\w-]+(?:\.[\w-]+)*$/.test(searchServiceId)))
      fail("联网搜索的服务编号无效。");
    const list = node.config.itemList;
    if (list !== undefined) {
      const source = list?.source;
      if (node.kind !== "generate" || !node.config.command || node.config.jobId || !object(source) ||
          (source.ref ? source.producerNodeId !== undefined || source.artifactKey !== undefined || typeof source.ref.root !== "string"
            : !ids.has(source.producerNodeId) || source.producerNodeId === node.id ||
              source.artifactKey !== undefined && (typeof source.artifactKey !== "string" || !source.artifactKey)) ||
          typeof list.keyField !== "string" || !list.keyField.trim() ||
          list.valueField !== undefined && (typeof list.valueField !== "string" || !list.valueField.trim()) ||
          list.concurrency !== undefined && !positiveInteger(list.concurrency) ||
          list.onFailure !== undefined && !["continue", "stop"].includes(list.onFailure)) fail("按清单执行需要生成参数、数组来源、稳定键字段及有效的并发和失败策略。");
      if (source.ref) relativeMaterialPath(source.ref.path);
    }
    if (node.config.attachments !== undefined) {
      const files = node.config.attachments;
      if (!Array.isArray(files) || files.length > 24) fail("每个节点最多添加 24 个附件。");
      const keys = new Set();
      let textLength = 0;
      for (const file of files) {
        if (!object(file) || file.jobId !== undefined || typeof file.key !== "string" || !file.key || keys.has(file.key) || typeof file.name !== "string" || !file.name || file.name.length > 255) fail("附件标识无效。");
        keys.add(file.key);
        if (file.parameterName !== undefined) {
          if (node.kind !== "agent" || node.config.textOutput !== true || file.kind !== "text" ||
              typeof file.parameterName !== "string" || !canvasParameterNamePattern.test(file.parameterName) ||
              file.projectPath !== undefined || file.text !== undefined || file.assetId !== undefined) fail("画布参数附件无效。");
        } else if (file.projectPath !== undefined) {
          relativeMaterialPath(file.projectPath);
          if (file.kind !== projectAttachmentType(file.projectPath)?.kind || file.text !== undefined || file.assetId !== undefined)
            fail("项目附件类型或路径无效。");
        } else if (file.kind === "text" && typeof file.text === "string") textLength += file.text.length;
        else if (!["image","audio","video"].includes(file.kind) || typeof file.assetId !== "string" || !/^[a-f0-9-]{36}$/.test(file.assetId)) fail("附件素材引用无效。");
      }
      // 2026-12-05：24,000 字是早期沿用的小上限，和当前 1M 上下文的模型严重不匹配。
      // 原料一份 raw-*.jsonl 就 100 KB+，连进来必被这条挡住。放到 500,000 字
      // （约 1M token 的一半，留出提示词与产出的余量），不再是「几千字就寄」。
      if (textLength > TEXT_LIMIT_CHARS) fail(`文本附件总长超过 ${TEXT_LIMIT_CHARS.toLocaleString("en-US")} 字符。`);
    }
    const cli = node.config.cli;
    const apiModelId = node.config.apiModelId;
    // 2026-12-06：API 文字节点原先被禁掉 requirements / inputs。
    // 但「采编」这类活既要用 API 出字，又要落盘一份选题 JSON——
    // 现在允许 requirements，产物由 apiModelText 把 outputText 写进声明的路径。
    if (apiModelId !== undefined && (node.kind !== "agent" || node.config.textOutput !== true || typeof node.config.textPrompt !== "string"
      || typeof apiModelId !== "string" || !/^[\w-]{1,64}$/.test(apiModelId) || cli !== undefined || node.config.target || node.config.agentBindingKey
      || node.config.contextProjection)) fail("已登记 API 模型仅用于纯文本生成。请先移除会话绑定与结构化上下文。");
    if (cli !== undefined && (node.kind !== "agent" || !object(cli) || typeof cli.provider !== "string" || !cliProviderId.test(cli.provider)
      || Object.keys(cli).some(key=>key!=="provider" && key!=="model")
      || cli.model !== undefined && (typeof cli.model !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,119}$/.test(cli.model)))) fail("CLI 和模型选择无效。");
    if (node.textPreview !== undefined && (!object(node.textPreview) || typeof node.textPreview.attemptId !== "string"
      || typeof node.textPreview.text !== "string" || node.textPreview.text.length > TEXT_LIMIT_CHARS)) fail("文本预览无效。");
    if(node.config.independentFromNodeId&&!ids.has(node.config.independentFromNodeId))fail("独立核验节点引用无效。");
    const independentFrom = node.config.independentFromNodeIds;
    if (independentFrom !== undefined && (node.kind !== "agent" || node.config.independentFromNodeId !== undefined ||
        !Array.isArray(independentFrom) || !independentFrom.length || independentFrom.length >= nodes.size ||
        new Set(independentFrom).size !== independentFrom.length ||
        independentFrom.some(id => id === node.id || nodes.get(id)?.kind !== "agent"))) {
      fail("独立核验须引用一个或多个不同的其他 Agent 节点，不能与单节点声明混用。");
    }
    if (node.gate && node.enabled === false && !node.optional) fail(`必须门禁 ${node.id} 不能禁用。`);
    if (node.layout && (!Number.isFinite(node.layout.x) || !Number.isFinite(node.layout.y))) fail("节点坐标无效。");
    if (node.template && !definition.templates.some(row => row.id === node.template.id && row.version === node.template.version)) fail("模板版本不可用。");
    if(node.requirements && !Array.isArray(node.requirements) || node.inputs && !Array.isArray(node.inputs)) fail("节点输入与产物要求必须是数组。");
    const requirementKeys=new Set();
    for (const requirement of node.requirements || []) {
      if (!object(requirement) || !requirement.key || !definition.freshness.includes(requirement.freshness)) fail("产物声明无效。");
      if(requirementKeys.has(requirement.key)) fail("产物声明 key 重复。");requirementKeys.add(requirement.key);
      relativeMaterialPath(requirement.path);
      if (requirement.minCount !== undefined && (!Number.isSafeInteger(requirement.minCount) || requirement.minCount < 1)) fail("产物最少数量无效。");
    }
    if (isSpeechStep(node) && node.inputs?.length && (node.inputs.length !== 1 || !node.inputs[0]?.producerNodeId || node.config.command.prompt.trim()))
      fail('音频步骤请使用单个上游文本文件，或改用卡片中的文字。');
    const parameters = new Set();
    for (const input of node.inputs || []) {
      if (!object(input)) fail("数据输入无效。");
      if (input.parameter !== undefined) {
        if (node.kind !== "command" || typeof input.parameter !== "string" || !COMMAND_INPUT_PARAMETER.test(input.parameter)) {
          fail("命令路径参数名需以英文字母或下划线开头，可包含数字，最多 64 位。");
        }
        if (parameters.has(input.parameter)) fail(`命令路径参数名重复：${input.parameter}。`);
        parameters.add(input.parameter);
      }
      if (input.producerNodeId) {
        if (!ids.has(input.producerNodeId) || input.producerNodeId === node.id || typeof input.artifactKey !== "string") fail("数据输入引用无效。");
      } else if (!input.ref) fail("数据输入缺少来源。");
    }
  }
  const feedback = [];
  for (const edge of graph.edges) {
    const from = nodes.get(edge.from), to = nodes.get(edge.to);
    if (!from || !to || from === to) fail("边引用了缺失节点或自身。");
    if (!definition.edgeConditions.includes(edge.condition)) fail("不支持的边条件。");
    if (!definition.capabilities[from.kind].ports.out.includes(edge.fromPort) || !definition.capabilities[to.kind].ports.in.includes(edge.toPort)) fail("不支持的节点端口。");
    if (edge.allowSkip && (edge.condition !== "completed" || !from.optional)) fail("跳过只可传递到显式允许的可选顺序边。");
    if (edge.waitForItems !== undefined && (edge.condition !== "success" || !from.config.itemList || !positiveInteger(edge.waitForItems))) fail("等待前 N 项需要来自清单节点的成功连线。");
    if (edge.condition === "failure") {
      if (from.kind !== "command" || !positiveInteger(edge.maxRounds) || from.enabled === false || to.enabled === false) fail("返修需要已启用的校验命令、返修目标和大于零的最大轮数。");
      feedback.push(edge);
      continue;
    }
    incoming.get(edge.to).push(edge); outgoing.get(edge.from).push(edge);
  }
  for (const group of graph.groups) if (!Array.isArray(group.nodeIds) || group.nodeIds.some(id => !ids.has(id))) fail("分组引用无效。");
  // Data dependencies also participate in cycle detection, even without a control edge.
  const dependencies = new Map(graph.nodes.map(node => [node.id, new Set(incoming.get(node.id).map(edge => edge.from))]));
  for (const node of graph.nodes) {
    for (const input of node.inputs || []) if (input.producerNodeId) dependencies.get(node.id).add(input.producerNodeId);
    const listSource = node.config.itemList?.source.producerNodeId;
    if (listSource) dependencies.get(node.id).add(listSource);
  }
  const order = [], remaining = new Set(ids);
  while (remaining.size) {
    const next = [...remaining].find(id => [...dependencies.get(id)].every(parent => !remaining.has(parent)));
    if (!next) fail("画布存在循环依赖。");
    order.push(next); remaining.delete(next);
  }
  const children = new Map(order.map(id => [id, new Set()]));
  for (const [child, parents] of dependencies) for (const parent of parents) children.get(parent).add(child);
  const repairs = new Map(), members = new Set();
  for (const edge of feedback) {
    const downstream = reachable(children, edge.to), upstream = reachable(dependencies, edge.from);
    if (!downstream.has(edge.from)) fail("未通过连线须返回校验命令的上游节点。");
    const region = order.filter(id => downstream.has(id) && upstream.has(id));
    if (region.some(id => members.has(id) || nodes.get(id).config.itemList || nodes.get(id).kind === "generate")) fail("返修段须独立，出图节点请放在校验通过之后。");
    for (const id of region) members.add(id);
    repairs.set(edge.from, { edge, region });
  }
  return { order, nodes, incoming, outgoing, edgeIds, repairs };
}
const positiveInteger = value => Number.isSafeInteger(value) && value > 0;
function reachable(index, start) {
  const found = new Set([start]), queue = [start];
  for (const id of queue) for (const next of index.get(id)) if (!found.has(next)) {
    found.add(next);
    queue.push(next);
  }
  return found;
}
export function resolveLinkedText(cards, links, target) {
  const byId = new Map(cards.map(card => [card.id, card]));
  const incoming = new Map();
  for (const link of links) {
    const sources = incoming.get(link.to) ?? [];
    sources.push(link.from);
    incoming.set(link.to, sources);
  }
  const seen = new Set([target]);
  const text = [];
  function visit(id) {
    for (const source of incoming.get(id) ?? []) {
      if (seen.has(source)) continue;
      seen.add(source);
      const card = byId.get(source);
      if (card?.kind !== "text") continue;
      if (!card.generated) visit(source);
      if (typeof card.text === "string" && card.text.trim()) text.push(card.text.trim());
    }
  }
  visit(target);
  return text.join("\n\n");
}
function validateMediaLinks(value) {
  if (value.mediaLinks === undefined) return;
  if (!Array.isArray(value.mediaLinks) || value.mediaLinks.length > 2000) fail("内容连线列表无效。");
  const cards = new Map(value.graph.nodes.filter(node => node.config.legacyCardId).map(node => [node.config.legacyCardId, node.config.mediaKind]));
  for (const node of value.graph.nodes) {
    if (producesWorkbenchText(node) && !node.config.legacyCardId) cards.set(node.id, "text");
    else if (node.kind === "agent" && !node.config.legacyCardId) cards.set(node.id, "agent");
  }
  const byCard = new Map(value.graph.nodes.map(n => [n.config.legacyCardId || n.id, n]));
  const occupied = new Map();
  for (const link of value.mediaLinks) {
    if (!object(link) || link.parameter === undefined) continue;
    const src = byCard.get(link.from), target = byCard.get(link.to);
    if (src?.kind !== 'asset' || !['image','audio','video'].includes(src.config.mediaKind) || target?.kind !== 'generate' || !target.config.command?.model?.startsWith?.('api:') || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(link.parameter) || ['constructor','prototype','__proto__'].includes(link.parameter)) fail('云端媒体连线需要有效素材和工作流字段。');
    const used = occupied.get(link.to) ?? new Set();
    const direct = target.config.command.parameters?.[link.parameter];
    if (used.has(link.parameter) || (direct !== undefined && direct !== '')) fail(`字段 ${link.parameter} 不能重复填写或连接，请清空手填值或解除连线。`);
    used.add(link.parameter); occupied.set(link.to,used);
    cards.set(link.from, src.config.mediaKind); cards.set(link.to, 'generate');
  }
  const dependencies = new Map([...cards.keys()].map(id => [id, new Set()]));
  for (const link of value.mediaLinks) {
    const mediaToText = object(link) && ["image","video","audio"].includes(cards.get(link.from)) && cards.get(link.to) === "text";
    if (!object(link) || (link.parameter === undefined && !mediaToText && cards.get(link.from) !== "text") || link.from === link.to || !cards.has(link.to)) fail("内容连线需要有效的素材来源和目标。");
    if (byCard.get(link.to)?.kind === "web-search" && cards.get(link.from) !== "text") fail("联网搜索只接受文本输入。");
    if (isSpeechStep(byCard.get(link.to)) && (cards.get(link.from) !== 'text' || dependencies.get(link.to)?.size || byCard.get(link.to).inputs?.length))
      fail('音频步骤只接受一路上游文本。');
    const inputs = dependencies.get(link.to);
    if (link.parameter === undefined && inputs.has(link.from)) fail("已经连接了这份内容。");
    inputs.add(link.from);
  }
  while (dependencies.size) {
    const ready = [...dependencies].filter(([, inputs]) => inputs.size === 0).map(([id]) => id);
    if (!ready.length) fail("内容连线不能形成循环。");
    for (const id of ready) dependencies.delete(id);
    for (const inputs of dependencies.values()) for (const id of ready) inputs.delete(id);
  }
}
function isCalendarDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value;
}
const utcOffsetPattern = /^(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
// The native picker edits wall time. Never convert a stored timestamp to the viewer's time zone.
export function splitDateTime(value) {
  if (typeof value !== 'string') return;
  const parts = /^(\d{4}-\d{2}-\d{2})T((?:[01]\d|2[0-3]):[0-5]\d)(?::([0-5]\d)(\.\d{1,9})?)?(Z|[+-]\d\d:\d\d)$/.exec(value);
  if (!parts || parts[1].startsWith('0000') || !isCalendarDate(parts[1]) || !utcOffsetPattern.test(parts[5])) return;
  return { local: `${parts[1]}T${parts[2]}:${parts[3] ?? '00'}`, fraction: parts[4] ?? '', offset: parts[5] };
}
export function validateCanvas(value, definition) {
  if (!object(value) || value.version !== 2 || typeof value.name !== "string" || !value.name.trim() || value.name.length > 200) fail("画布名称或版本无效。");
  if (!Array.isArray(value.variables)) fail("画布变量无效。");
  const names = new Set();
  for (const row of value.variables) {
    if (!object(row) || !canvasParameterNamePattern.test(row.name) || names.has(row.name) || !definition.variableTypes.includes(row.type)) fail("变量名称或类型无效。");
    names.add(row.name);
    if (row.type === 'datetime') {
      if (row.utcOffset !== undefined && (typeof row.utcOffset !== 'string' || !utcOffsetPattern.test(row.utcOffset))) fail(`变量 ${row.name} 的时区偏移无效。`);
      if (row.value !== '' && !splitDateTime(row.value)) fail(`变量 ${row.name} 需要带时区的日期时间，例如 2026-01-01T12:00:00+08:00，或留空。`);
    } else if (row.type === 'date' ? !isCalendarDate(row.value)
      : typeof row.value !== row.type || row.type === 'number' && !Number.isFinite(row.value)) fail(`变量 ${row.name} 的值无效。`);
  }
  const validated = validateGraph(value.graph, definition);
  if (value.outputs !== undefined) {
    if (!Array.isArray(value.outputs)) fail("画布对外产物必须是数组。");
    const keys = new Set();
    for (const output of value.outputs) {
      if (!object(output) || typeof output.key !== "string" || !output.key || output.key !== output.key.trim() || output.key.length > 100 || keys.has(output.key)) {
        fail("画布对外产物的标识无效或重复。");
      }
      if (output.label !== undefined && (typeof output.label !== "string" || output.label.length > 200)) fail("画布对外产物的名称无效。");
      const node = validated.nodes.get(output.nodeId);
      const implicitReply = output.artifactKey === AGENT_REPLY_ARTIFACT_KEY && supportsAgentReplyArtifact(node);
      if (!implicitReply && (typeof output.artifactKey !== "string" || !node?.requirements?.some(requirement => requirement.key === output.artifactKey && (requirement.type ?? "file") === "file"))) {
        fail(`画布对外产物 ${output.key} 必须引用节点已声明的文件产物。`);
      }
      keys.add(output.key);
    }
  }
  validateMediaLinks(value);
  // The editor archives where the user left the canvas; anything that is not a
  // finite view is rejected here so the stored record always survives a reopen.
  if (value.view !== undefined && (!object(value.view) ||
    ![value.view.scale, value.view.x, value.view.y].every(item => typeof item === "number" && Number.isFinite(item)))) {
    fail("画布视图存档无效。");
  }
  return validated;
}
export function expandVariables(value, variables, preserve) {
  const values = Object.fromEntries(variables.map(row => [row.name, row.value]));
  const expand = item => typeof item === "string" ? item.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name) => {
    if (preserve?.(name)) return _;
    if (!Object.hasOwn(values, name)) fail(`未知变量：${name}`); return String(values[name]);
  }) : Array.isArray(item) ? item.map(expand) : object(item) ? Object.fromEntries(Object.entries(item).map(([key, child]) => [key, expand(child)])) : item;
  return expand(value);
}
export function resolveTemplates(canvas,definition) {
  const result=structuredClone(canvas);
  for(const node of result.graph.nodes)if(node.template) {
    const template=definition.templates.find(row=>row.id===node.template.id&&row.version===node.template.version);
    if(!template||template.kind!==node.kind)fail("模板能力或版本不匹配。");
    node.config={...structuredClone(template.config||{}),...node.config};
    if(node.inputs===undefined&&template.inputs)node.inputs=structuredClone(template.inputs);
    if(node.requirements===undefined&&template.requirements)node.requirements=structuredClone(template.requirements);
  }
  result.definitionVersion=definition.version;return result;
}
export function cloneGraph(graph, allocate) {
  const copy = structuredClone(graph), ids = new Map();
  for (const row of [...copy.nodes, ...copy.edges, ...copy.groups]) { const old = row.id; row.id = allocate(); ids.set(old, row.id); }
  for (const edge of copy.edges) { edge.from = ids.get(edge.from); edge.to = ids.get(edge.to); }
  for (const group of copy.groups) group.nodeIds = group.nodeIds.map(id => ids.get(id));
  for (const node of copy.nodes) {
    const source = node.config.itemList?.source;
    if (source?.producerNodeId) source.producerNodeId = ids.get(source.producerNodeId);
    for (const input of node.inputs || []) if (input.producerNodeId) input.producerNodeId = ids.get(input.producerNodeId);
    if(node.config.independentFromNodeId)node.config.independentFromNodeId=ids.get(node.config.independentFromNodeId);
    if (Array.isArray(node.config.independentFromNodeIds)) {
      node.config.independentFromNodeIds = node.config.independentFromNodeIds.map(id => ids.get(id));
    }
    if(node.kind==="generate")delete node.config.jobId;
    // Execution receipts belong to the source canvas, never to its editable copy.
    delete node.jobId; delete node.attemptId; delete node.runId;
  }
  return { graph: copy, ids };
}
export function remapCanvasOutputs(outputs, ids) {
  return outputs.map(output => ({ ...output, nodeId: ids.get(output.nodeId) }));
}
export function externalDependencies(canvas) {
  const found=new Map(),add=value=>found.set(JSON.stringify(value),value);
  if(canvas.workspaceBindingKey)add({type:"workspace-binding",key:canvas.workspaceBindingKey});
  for(const node of canvas.graph.nodes) {
    if(node.template)add({type:"template",id:node.template.id,version:node.template.version});
    if(node.config.assetId)add({type:"media-asset",id:node.config.assetId});
    if(node.config.toolKey)add({type:"tool",key:node.config.toolKey,workspaceBindingKey:canvas.workspaceBindingKey});
    if(node.config.target?.threadId)add({type:"agent-task",provider:node.config.target.agentAdapter,threadId:node.config.target.threadId});
    for(const ref of [...(node.inputs||[]).map(input=>input.ref),node.config.ref,node.config.briefRef,node.config.itemList?.source.ref].filter(Boolean))if(ref.root!=="canvas")add({type:"file-binding",root:ref.root,path:ref.path});
  }
  return [...found.values()];
}
