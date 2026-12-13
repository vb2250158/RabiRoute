import type { DesktopPetBinding } from "@shared/desktopSettingsContract";

/**
 * One directory holds every animation of a role; one config file describes how they are configured.
 * The Manager validates and owns the file; this module is the shared contract for the web editor.
 */
export const DESKTOP_PET_WORK_PHASE_IDS = ["thinking", "working", "reviewing", "waiting", "completed", "failed"] as const;
export type DesktopPetWorkPhaseId = typeof DESKTOP_PET_WORK_PHASE_IDS[number];

export const DESKTOP_PET_MODE_IDS = ["work", "watch", "play", "quiet", "other", "uncertain"] as const;
export type DesktopPetModeId = typeof DESKTOP_PET_MODE_IDS[number];

export type DesktopPetLibraryAnimation = {
  type: "gif" | "webp" | "png-sequence";
  /** Path relative to the role's animations directory. */
  source: string;
  /** File glob for png-sequence sources. */
  pattern?: string;
  fps: number;
  loop: boolean;
  /** Animation played after a one-shot animation ends. */
  next?: string;
  /** Optional display name; the editor falls back to its own label for known ids. */
  name?: string;
};

export type DesktopPetLibraryRandomRule = {
  enabled: boolean;
  unit: "seconds" | "loops" | "rotate";
  min: number;
  max: number;
  animations: string[];
};

export type DesktopPetLibraryModeRandomRule = Omit<DesktopPetLibraryRandomRule, "unit"> & { unit: "seconds" | "loops" };

export type DesktopPetLibraryModeRule = {
  /** Looping animation shown while the mode is active. */
  idle: string;
  /** Present only when the mode has its own random pool. */
  random?: DesktopPetLibraryModeRandomRule;
  /** Present only when the mode has its own click pool. */
  click?: string[];
};

export type DesktopPetLibraryConfig = {
  schemaVersion: 1;
  personaId: string;
  name: string;
  canvas: { width: number; height: number; anchorX: number; anchorY: number };
  defaults: { fps: number; scale: number; loop: boolean };
  sourceFacing: "left" | "right";
  animations: Record<string, DesktopPetLibraryAnimation>;
  rules: {
    daily: {
      random: DesktopPetLibraryRandomRule;
      click: { animations: string[] };
      sleep: { enabled: boolean; animation: string; afterSeconds: number };
    };
    work: { enabled: boolean; phases: Record<DesktopPetWorkPhaseId, string[]> };
    modes: Partial<Record<DesktopPetModeId, DesktopPetLibraryModeRule>>;
  };
};

export type DesktopPetLibraryState = {
  type: "gif" | "webp" | "png-sequence";
  assets: string[];
  fps: number;
  loop: boolean;
  next?: string;
  name: string;
};

export type DesktopPetLibraryPackSummary = { id: string; name: string; states: number };

export type DesktopPetLibrarySnapshot = {
  personaId: string;
  exists: boolean;
  /** SHA-256 of the config file; null before the library exists. */
  revision: string | null;
  config: DesktopPetLibraryConfig | null;
  states: Record<string, DesktopPetLibraryState>;
  diagnostics: Array<{ message: string }>;
  /** Legacy packs offered for migration; empty once the library exists. */
  packs: DesktopPetLibraryPackSummary[];
};

export type DesktopPetLibraryWriteResult = DesktopPetLibrarySnapshot & { binding: DesktopPetBinding };

export class DesktopPetLibraryError extends Error {
  constructor(message: string, readonly status: number) { super(message); this.name = "DesktopPetLibraryError"; }
}

async function responseData<T>(response: Response): Promise<T> {
  const payload = await response.json() as { code?: number; data?: T; message?: string };
  if (!response.ok || payload.code !== 0 || payload.data === undefined) {
    throw new DesktopPetLibraryError(payload.message || `Manager 请求失败（HTTP ${response.status}）`, response.status);
  }
  return payload.data;
}

export function createDesktopPetLibraryClient(fetchImpl: typeof fetch = (...args) => fetch(...args)) {
  const base = (personaId: string) => `/api/desktop-pet/roles/${encodeURIComponent(personaId)}/library`;
  return {
    async read(personaId: string): Promise<DesktopPetLibrarySnapshot> {
      return responseData<DesktopPetLibrarySnapshot>(await fetchImpl(base(personaId), { cache: "no-store" }));
    },

    async write(personaId: string, revision: string, config: DesktopPetLibraryConfig): Promise<DesktopPetLibraryWriteResult> {
      return responseData<DesktopPetLibraryWriteResult>(await fetchImpl(base(personaId), {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ revision, config })
      }));
    },

    async importFile(personaId: string, file: File, options: { state: string; name?: string }): Promise<DesktopPetLibraryWriteResult> {
      const query = new URLSearchParams({ fileName: file.name, state: options.state, ...(options.name ? { name: options.name } : {}) });
      return responseData<DesktopPetLibraryWriteResult>(await fetchImpl(`${base(personaId)}/import?${query}`, {
        method: "POST",
        headers: { "content-type": file.type || "application/octet-stream", "x-rabi-file-name": file.name },
        body: file
      }));
    },

    async migrate(personaId: string, packId?: string): Promise<DesktopPetLibraryWriteResult> {
      return responseData<DesktopPetLibraryWriteResult>(await fetchImpl(`${base(personaId)}/migrate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(packId ? { packId } : {})
      }));
    }
  };
}

/** A one-shot animation that returns to the ordinary idle; the only kind random and click pools accept. */
export function isLibraryGesture(config: DesktopPetLibraryConfig, id: string): boolean {
  const animation = config.animations[id];
  return Boolean(animation) && id !== "idle" && animation.loop === false && (animation.next ?? "idle") === "idle";
}

/** The runtime falls back to these when the click pool is empty. */
export function libraryDefaultClick(config: DesktopPetLibraryConfig): string[] {
  const defaults = ["attention", "idle-wave", "idle-pout", "idle-cover-mouth"].filter(id => isLibraryGesture(config, id));
  return defaults.length ? defaults : (isLibraryGesture(config, "attention") ? ["attention"] : []);
}

const workDefaults: Record<DesktopPetWorkPhaseId, string[]> = {
  thinking: ["thinking"],
  working: ["working", "thinking", "idle-reading"],
  reviewing: ["reviewing", "idle-reading"],
  waiting: ["waiting", "attention"],
  completed: ["success"],
  failed: ["concerned"]
};

/** The runtime falls back to these when a work phase has no configured animations. */
export function libraryWorkDefaults(config: DesktopPetLibraryConfig): Record<DesktopPetWorkPhaseId, string[]> {
  return Object.fromEntries(DESKTOP_PET_WORK_PHASE_IDS.map(phase =>
    [phase, workDefaults[phase].filter(id => Boolean(config.animations[id]))])) as Record<DesktopPetWorkPhaseId, string[]>;
}
