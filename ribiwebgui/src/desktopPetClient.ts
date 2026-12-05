import type { DesktopPetBinding } from "@shared/desktopSettingsContract";
import type { DesktopPetModeAnimationSet } from "@shared/desktopPetModeAnimationSets";

export type DesktopPetPackSummary = {
  id: string;
  name: string;
  personaId: string;
  canvas?: { width: number; height: number };
  states: Record<string, DesktopPetAnimation>;
  idleBehavior?: {
    randomStates: string[];
    randomMinSeconds?: number;
    randomMaxSeconds?: number;
    sleepState?: string;
    sleepAfterSeconds?: number;
  };
  companionStates?: Record<string, string>;
  modeAnimationSets?: Record<string, DesktopPetModeAnimationSet>;
};

export type DesktopPetAnimation = {
  type: "gif" | "webp" | "png-sequence";
  assets: string[];
  fps: number;
  loop: boolean;
  next?: string;
};

async function responseData<T>(response: Response): Promise<T> {
  const payload = await response.json() as { code?: number; data?: T; message?: string };
  if (!response.ok || payload.code !== 0 || payload.data === undefined) {
    throw new Error(payload.message || `Manager 请求失败（HTTP ${response.status}）`);
  }
  return payload.data;
}

export function createDesktopPetClient(fetchImpl: typeof fetch = (...args) => fetch(...args)) {
const fetch = fetchImpl;
const desktopPetClient = {
  async binding(personaId: string): Promise<DesktopPetBinding> {
    const response = await fetch(`/api/desktop-pet/roles/${encodeURIComponent(personaId)}`);
    return (await responseData<{ personaId: string; binding: DesktopPetBinding }>(response)).binding;
  },

  async packs(personaId: string, scope?: "runtime"): Promise<{ packs: DesktopPetPackSummary[]; diagnostics: Array<{ packId: string; message: string }> }> {
    const response = await fetch(`/api/desktop-pet/roles/${encodeURIComponent(personaId)}/packs${scope ? `?scope=${scope}` : ""}`);
    return responseData(response);
  },

  async update(personaId: string, binding: Partial<DesktopPetBinding>): Promise<DesktopPetBinding> {
    const response = await fetch(`/api/desktop-pet/roles/${encodeURIComponent(personaId)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ personaId, ...binding })
    });
    return (await responseData<{ personaId: string; binding: DesktopPetBinding }>(response)).binding;
  },

  async speechDefault(personaId: string, tts?: boolean): Promise<boolean> {
    const response = await fetch(`/api/desktop-pet/roles/${encodeURIComponent(personaId)}/speech-settings`, tts === undefined ? undefined : {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tts })
    });
    return (await responseData<{ personaId: string; tts: boolean }>(response)).tts;
  },

  async importFile(personaId: string, file: File, options: { packId: string; state: string; name: string }): Promise<DesktopPetPackSummary> {
    const query = new URLSearchParams({ fileName: file.name, ...options });
    const response = await fetch(`/api/desktop-pet/roles/${encodeURIComponent(personaId)}/packs/import?${query}`, {
      method: "POST",
      headers: { "content-type": file.type || "application/octet-stream", "x-rabi-file-name": file.name },
      body: file
    });
    return (await responseData<{ personaId: string; pack: DesktopPetPackSummary }>(response)).pack;
  }
};

return desktopPetClient;
}
export const desktopPetClient = createDesktopPetClient();
