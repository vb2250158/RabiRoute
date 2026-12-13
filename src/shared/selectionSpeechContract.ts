import type { SpeechModel } from "./speechControlContract.js";

export const SELECTION_SPEECH_MAX_LENGTH = 10_000;

export type SelectionSpeechSettings = {
  enabled: boolean;
  readAloudEnabled: boolean;
  advanced: boolean;
  model: string;
  computeDeviceId?: string;
  /** Fixed worker speaker (`speaker:<id>`) or Rabi persona id; omitted means model default. */
  voice?: string;
  /** Provider speed multiplier; omitted means the model default. */
  speed?: number;
  /** BCP-47 language tag accepted by the model; omitted means provider auto detection. */
  language?: string;
  /** Optional style or emotion instruction supported by the model. */
  instructions?: string;
  /** Whole-utterance emotion label supported by models that expose emotion control. */
  emotion?: string;
};

export const DEFAULT_SELECTION_SPEECH_SETTINGS: SelectionSpeechSettings = {
  enabled: false,
  readAloudEnabled: true,
  advanced: false,
  model: ""
};

function selectionSpeechText(value: unknown, limit: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim().slice(0, limit);
  return text || undefined;
}

function selectionSpeechSpeed(value: unknown): number | undefined {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
  return Math.min(4, Math.max(0.25, parsed));
}

export function normalizeSelectionSpeechSettings(value: unknown): SelectionSpeechSettings {
  const row = value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  const speed = selectionSpeechSpeed(row.speed);
  const voice = selectionSpeechText(row.voice, 200);
  const language = selectionSpeechText(row.language, 40);
  const instructions = selectionSpeechText(row.instructions, 2_000);
  const emotion = selectionSpeechText(row.emotion, 40);
  return {
    enabled: row.enabled === true,
    readAloudEnabled: row.readAloudEnabled !== false,
    advanced: row.advanced === true,
    model: typeof row.model === "string" ? row.model.trim().slice(0, 200) : "",
    ...(typeof row.computeDeviceId === "string" ? { computeDeviceId: row.computeDeviceId.trim().slice(0, 200) } : {}),
    ...(voice ? { voice } : {}),
    ...(speed === undefined ? {} : { speed }),
    ...(language ? { language } : {}),
    ...(instructions ? { instructions } : {}),
    ...(emotion ? { emotion } : {})
  };
}

export function resolveSelectionSpeechModel(
  settings: SelectionSpeechSettings,
  models: SpeechModel[]
): string {
  const available = models.filter(model => model.capability === "tts" && model.available);
  if (settings.advanced && settings.model && available.some(model => model.id === settings.model)) {
    return settings.model;
  }
  return available.find(model => model.isDefault)?.id || available[0]?.id || "";
}
