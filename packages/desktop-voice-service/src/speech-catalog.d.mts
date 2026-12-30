import type { volcanoVoices } from "./volcano-voices.mjs";

type Kind = "asr" | "tts";
type Setting = string | number | boolean;
type Settings = Record<string, unknown>;
type Option = { id: string; label: string; note?: string; supported?: boolean };
type Model = Option & { supported: boolean; resources?: Readonly<Record<string, string>> };
type Parameter = {
  key: string; kind: Kind; label: string; type: string; default: Setting; models?: readonly string[];
  options?: readonly { id: string | number; label: string; supported?: boolean }[]; group?: string; parameter?: string | null; owner?: string; note?: string;
};
type Definition = { default: Setting; min?: number; max?: number; integer?: boolean; enum?: readonly (string | number)[] };
type Catalog = {
  docs: string; verifiedAt: string; models: readonly Model[]; billing: readonly Option[];
  parameters: readonly Parameter[]; capabilities: readonly string[];
};

export const volcanoCatalog: {
  modelDocs: string;
  asr: Catalog & { billingDocs: string; detectionInfo: string; modes: readonly (Option & { endpoint: string })[] };
  tts: Catalog & { modes: readonly Option[]; voices: typeof volcanoVoices; voiceDocs: string; voiceNote: string;
    inputCapabilities: readonly string[]; outputCapabilities: readonly { label: string; status: string }[] };
};
export const volcanoAsrParameters: readonly Parameter[];
export const volcanoTtsParameters: readonly Parameter[];
export const speechParameterDefinitions: Readonly<Record<string, Definition>>;
export const speechSelectionDefinitions: Readonly<Record<string, Definition>>;
export function recognitionFeedback(config: Settings): "streaming" | "utterance";
export function parameterEnabled(field: Parameter, config: Settings): boolean;
export function encodeVolcanoTtsParams(config: Settings): {
  speaker: string; audio_params: Settings; additions: string; model?: string;
  mix_speaker?: { speakers: { source_speaker: string; mix_factor: number }[] };
};
export function encodeVolcanoAsrRequest(config: Settings, options?: { context?: unknown }): Settings & {
  model_name: "bigmodel"; show_utterances: boolean; enable_nonstream: boolean;
};
export function applySpeechSelection<T extends Settings>(previous: Settings, next: T, patch: Settings, kind: Kind): T;
