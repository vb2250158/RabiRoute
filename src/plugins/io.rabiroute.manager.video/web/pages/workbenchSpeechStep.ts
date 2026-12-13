import { isSpeechStep, validateSpeechStep } from "../../workbenchGraph.mjs";
import { normalizeTtsParameters, ttsCommandSettings, type TtsParameters } from "../../../io.rabiroute.manager.speech/web/speech/ttsParameters";
import type { FlowNode, WorkbenchCanvas } from "./workbenchEditor";
import type { WorkbenchSpeechModel } from "./workbenchSpeechModels";
import type { PreviewArtifact } from "./workbenchArtifactPreview";

export type AudioCardSettings = {
  audioMode?: "generate" | "reference";
  audioComputeDeviceId?: string;
  audioModel?: string;
  audioParameters?: TtsParameters;
  audioVoice?: string;
  audioSpeed?: number;
};

export function looksLikeSpeechScript(text: string) {
  return /^\s*(?:```(?:json)?\s*)?(?:\{\s*["}]|\[\s*[{"\]])|"segments"\s*:/i.test(text);
}

export function requireLocalSpeechModel(deviceId: string, model?: WorkbenchSpeechModel) {
  if (deviceId || !model?.id.startsWith("local-tts/") || model.apiServiceId || model.capability !== "tts") {
    throw new Error("音频工作流只支持本机的本地语音模型，请在「选择音频模型」中选择本机模型。");
  }
  return model;
}

/** Pin the settings shown on the card; never snapshot a preview of the upstream script. */
export function speechCardSettings(card: AudioCardSettings, deviceId: string, selected?: WorkbenchSpeechModel) {
  const model = requireLocalSpeechModel(card.audioComputeDeviceId || deviceId, selected);
  const values = card.audioParameters ?? { voice: card.audioVoice, speed: card.audioSpeed };
  const audioParameters = normalizeTtsParameters(model, values);
  const { voice, speed, language, instructions } = ttsCommandSettings(model, audioParameters);
  if (values.voice && values.voice.trim() !== voice || values.speed !== undefined && values.speed !== speed) {
    throw new Error("当前模型不支持所选声线或语速，请在「参数设置」中重新选择。");
  }
  return {
    draft: { audioModel: model.id, audioComputeDeviceId: "", audioParameters, audioVoice: undefined, audioSpeed: undefined },
    command: { model: `speech:tts:${model.id}`, voice, speed, language, instructions },
  };
}

export function joinSpeechStep(canvas: WorkbenchCanvas, cardId: string, prompt: string, settings: ReturnType<typeof speechCardSettings>["command"]) {
  if (!canvas.workspaceBindingKey?.trim()) throw new Error("请先在「画布设置」的「执行目录绑定」中选择带输出目录的工作区。");
  const node = canvas.graph.nodes.find(row => row.config.legacyCardId === cardId);
  if (!node || node.config.mediaKind !== "audio") throw new Error("音频卡片尚未保存。");
  if ((canvas.mediaLinks ?? []).filter(link => link.to === cardId).length > 1) throw new Error("音频工作流只接受一路上游文本，请先移除多余连线。");
  const inputFormat = node.config.command?.inputFormat;
  const command = { ...settings, prompt, ...(inputFormat == null ? {} : { inputFormat }) };
  const step: FlowNode = { ...node, kind: "generate", config: { ...node.config, deviceId: "", command } };
  if (!step.requirements?.length) {
    if (!/^[\w-]{1,200}$/.test(cardId) || /^(?:con|prn|aux|nul|com\d|lpt\d)$/i.test(cardId)) {
      throw new Error("这张卡片的编号不能用作文件名，请复制为新卡片后加入工作流。");
    }
    step.requirements = [["audio", "wav"], ["timing", "json"]].map(([key, ext]) => ({
      key, root: "output", path: `audio/${cardId}.${ext}`, freshness: "produced", required: true, type: "file",
    }));
  }
  validateSpeechStep(step);
  return { ...canvas, graph: { ...canvas.graph, nodes: canvas.graph.nodes.map(row => row === node ? step : row) } };
}

export function detachSpeechStep(canvas: WorkbenchCanvas, cardId: string) {
  const node = canvas.graph.nodes.find(row => row.config.legacyCardId === cardId && isSpeechStep(row));
  if (!node) return canvas;
  // An asset has no control ports or produced files. Never silently break another step's inputs.
  if (canvas.graph.edges.some(edge => edge.from === node.id || edge.to === node.id) ||
      canvas.graph.nodes.some(row => row.inputs?.some(input => input.producerNodeId === node.id) || row.config.itemList?.source?.producerNodeId === node.id) ||
      canvas.outputs?.some(output => output.nodeId === node.id)) {
    throw new Error("请先移除该音频节点的控制连线、下游材料引用和画布产物引用，再解除工作流。");
  }
  const { command, deviceId, ...config } = node.config;
  const { inputs, requirements, ...card } = node;
  const asset = { ...card, kind: "asset", config };
  return { ...canvas, graph: { ...canvas.graph, nodes: canvas.graph.nodes.map(row => row === node ? asset : row) } };
}

/** A manual recording, an existing file, or the preceding run must not stand in for this attempt. */
export function speechArtifact(rows: readonly PreviewArtifact[], runId?: string, state?: string) {
  if (state && state !== "succeeded") return;
  return rows.find(row => row.key === "audio" && !row.existing && row.id && row.sourceRunId &&
    (!runId || row.sourceRunId === runId) && /\.wav$/i.test(row.path));
}
