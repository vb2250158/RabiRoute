import type AssistantModelPicker from './AssistantModelPicker.vue';

export type VoiceLobbySummary = {
  portrait: HTMLElement;
  personaId: string;
  name: string;
  model: string;
  recognition: string;
  playback: string;
  enabled: boolean;
};

/** Mount the shared assistant UI; cleanup releases only this view's subscriptions. */
export declare function mountAssistantPanel(element: HTMLElement, options?: {
  fetcher?: typeof fetch;
  scope?: () => string;
  resolveAvatarUrl?: (url: string) => string;
  setLobby?: (summary?: VoiceLobbySummary) => void;
  setModelPicker?: (id: string, target: HTMLElement | null, props?: InstanceType<typeof AssistantModelPicker>['$props']) => void;
}): () => void;
