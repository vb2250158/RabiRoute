import { sanitizeRoleId } from "./routeIdentity.js";
export const DEFAULT_SCREENSHOT_SHORTCUT = "Ctrl+Shift+S";
// Function keys are common game controls. Keep a safer default, while allowing
// an explicit user choice such as F3 to remain usable.
export const DEFAULT_SCREENSHOT_CLIPBOARD_SHORTCUT = "Ctrl+Alt+V";

import {
  isInterfaceThemeId,
  normalizeCustomInterfaceThemes,
  type CustomInterfaceTheme,
  type InterfaceThemeId
} from "./interfaceThemeContract.js";

export const DEFAULT_SCREENSHOT_TEXT_STYLE = {
  fontSize: 20, color: "#D92035", bold: true, outline: true, shadow: false
};
export type ScreenshotTextStyle = typeof DEFAULT_SCREENSHOT_TEXT_STYLE;

export function normalizeScreenshotTextStyle(value: unknown): ScreenshotTextStyle {
  const input = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const defaults = DEFAULT_SCREENSHOT_TEXT_STYLE;
  return {
    fontSize: Math.round(boundedNumber(input.fontSize, defaults.fontSize, 14, 28)),
    color: typeof input.color === "string" && /^#[0-9a-f]{6}$/i.test(input.color) ? input.color.toUpperCase() : defaults.color,
    bold: input.bold !== false,
    outline: input.outline !== false,
    shadow: input.shadow === true
  };
}

export type DesktopScreenshotSettings = {
  textStyle?: ScreenshotTextStyle;
  enabled: boolean;
  shortcut: string;
  clipboardShortcut: string;
  autoCopy: boolean;
};

export type DesktopTheme = InterfaceThemeId;

export type DesktopPetPlacement = {
  screen: string;
  xRatio: number;
  yRatio: number;
};

export type DesktopPetBubbleStyle = {
  skin: "cat-paw" | "plain";
  fontFamily: string;
  fontSize: number;
  textColor: string;
  backgroundColor: string;
  borderColor: string;
  maxWidth: number;
  opacity: number;
  displaySeconds: number;
  maxVisible?: number;
};

export const DEFAULT_DESKTOP_PET_BUBBLE_STYLE: Required<DesktopPetBubbleStyle> = {
  skin: "cat-paw", fontFamily: "", fontSize: 14, textColor: "#504650",
  backgroundColor: "#fffaf3", borderColor: "#a58b98", maxWidth: 320,
  opacity: 1, displaySeconds: 12, maxVisible: 3
};

export function normalizeDesktopPetBubbleStyle(value: unknown): DesktopPetBubbleStyle {
  const row = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const defaults = DEFAULT_DESKTOP_PET_BUBBLE_STYLE;
  const color = (key: "textColor" | "backgroundColor" | "borderColor") =>
    typeof row[key] === "string" && /^#[0-9a-fA-F]{6}$/.test(row[key]) ? row[key].toLowerCase() : defaults[key];
  return {
    skin: row.skin === "plain" ? "plain" : "cat-paw",
    fontFamily: typeof row.fontFamily === "string" ? row.fontFamily.replace(/[\x00-\x1f\x7f]/g, "").trim().slice(0, 80) : "",
    fontSize: Math.round(boundedNumber(row.fontSize, defaults.fontSize, 12, 24)),
    textColor: color("textColor"), backgroundColor: color("backgroundColor"), borderColor: color("borderColor"),
    maxWidth: Math.round(boundedNumber(row.maxWidth, defaults.maxWidth, 220, 480)),
    opacity: boundedNumber(row.opacity, defaults.opacity, 0.5, 1),
    displaySeconds: boundedNumber(row.displaySeconds, defaults.displaySeconds, 2, 30),
    maxVisible: Math.round(boundedNumber(row.maxVisible, defaults.maxVisible, 1, 6))
  };
}

export const DESKTOP_PET_WORK_PHASES = [
  { id: "thinking", label: "正在思考" },
  { id: "working", label: "正在动手" },
  { id: "reviewing", label: "正在整理结果" },
  { id: "waiting", label: "等待你的输入" },
  { id: "completed", label: "本轮结束" },
  { id: "failed", label: "本轮失败" }
] as const;

type DesktopPetWorkAnimations = Partial<Record<typeof DESKTOP_PET_WORK_PHASES[number]["id"], string[]>>;

export type DesktopPetWorkScope = { cwd?: string; agentType?: string; model?: string };
export const MAX_DESKTOP_PET_WORK_SCOPES = 32;

export const DESKTOP_PET_BASE_HEIGHT_PX = 512;

export type DesktopPetBinding = {
  enabled: boolean;
  packId: string;
  placement: DesktopPetPlacement | null;
  scale: number;
  displayHeightPx?: number | null;
  opacity: number;
  alwaysOnTop: boolean;
  clickThrough: boolean;
  locked: boolean;
  hideOnFullscreen: boolean;
  bubbleEnabled: boolean;
  conversationBubblesEnabled: boolean;
  companionBubblesEnabled: boolean;
  systemBubblesEnabled: boolean;
  bubbleStyle: DesktopPetBubbleStyle;
  fpsCap: 6 | 12 | 15 | 24;
  randomIdleEnabled: boolean;
  randomIdleIntervals: Record<string, { unit?: "seconds" | "loops"; min: number; max: number }>;
  idleRotationEnabled: boolean;
  idleAnimations: string[];
  clickAnimations: string[];
  workAnimationsEnabled: boolean;
  workScopeMode?: "bound" | "all" | "custom";
  workScopes?: DesktopPetWorkScope[];
  workBubblesEnabled: boolean;
  workBubbleProgress: "step" | "phase" | "hidden";
  workBubbleResultSeconds: number;
  workBubbleOpenSession: boolean;
  workAnimations: DesktopPetWorkAnimations;
  autoSleepEnabled: boolean;
  // Unconfigured and legacy bindings can omit these. The settings store normalizes both to 100%.
  walkSpeedPercent?: number;
  runSpeedPercent?: number;
  wanderEnabled: boolean;
  wanderToActiveWindow: boolean;
  wanderCorners: DesktopPetCorner[];
  wanderWaitMinSeconds: number;
  wanderWaitMaxSeconds: number;
};

export const DESKTOP_PET_CORNERS = [
  { id: "bottom-right", label: "右下角" },
  { id: "bottom-left", label: "左下角" },
  { id: "top-right", label: "右上角" },
  { id: "top-left", label: "左上角" }
] as const;
export type DesktopPetCorner = typeof DESKTOP_PET_CORNERS[number]["id"];

export type DesktopRoleSelection = { roleId: string; sourceDeviceId: string };

export type ScreenshotDeliverySelection = { kind: "role"; gatewayId: string }
  | { kind: "agent"; provider: string; threadId: string; cwd: string };
export type ScreenshotComposerSettings = { voiceInputEnabled: boolean; lastTarget: ScreenshotDeliverySelection | null };

export function normalizeScreenshotComposerSettings(value: unknown): ScreenshotComposerSettings {
  const row = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const raw = row.lastTarget && typeof row.lastTarget === "object" ? row.lastTarget as Record<string, unknown> : {};
  const id = (key: string, limit = 512) => typeof raw[key] === "string" && raw[key].length <= limit && !/[\u0000-\u001f\u007f]/.test(raw[key]) ? raw[key].trim() : "";
  let lastTarget: ScreenshotDeliverySelection | null = null;
  if (raw.kind === "role" && id("gatewayId")) lastTarget = { kind: "role", gatewayId: id("gatewayId") };
  if (raw.kind === "agent" && /^[A-Za-z][A-Za-z0-9_.-]*$/.test(id("provider", 80)) && id("threadId", 4096)) {
    lastTarget = { kind: "agent", provider: id("provider", 80), threadId: id("threadId", 4096), cwd: id("cwd", 32768) };
  }
  return { voiceInputEnabled: row.voiceInputEnabled === true, lastTarget };
}

export type DesktopSettings = {
  screenshotComposer: ScreenshotComposerSettings;
  lastRoleSelection: DesktopRoleSelection | null;
  screenshot: DesktopScreenshotSettings;
  autostart: boolean;
  theme: DesktopTheme;
  webTheme: string;
  customThemes: CustomInterfaceTheme[];
  pets: Record<string, DesktopPetBinding>;
};

export const DEFAULT_DESKTOP_PET_BINDING: DesktopPetBinding = {
  enabled: false,
  packId: "",
  placement: null,
  scale: 0.5,
  displayHeightPx: null,
  opacity: 1,
  alwaysOnTop: true,
  clickThrough: false,
  locked: false,
  hideOnFullscreen: true,
  bubbleEnabled: true,
  conversationBubblesEnabled: true,
  companionBubblesEnabled: true,
  systemBubblesEnabled: true,
  bubbleStyle: { ...DEFAULT_DESKTOP_PET_BUBBLE_STYLE },
  fpsCap: 15,
  randomIdleEnabled: true,
  randomIdleIntervals: {},
  idleRotationEnabled: true,
  idleAnimations: [],
  clickAnimations: [],
  workAnimationsEnabled: true,
  workScopeMode: "bound",
  workScopes: [],
  workBubblesEnabled: true,
  workBubbleProgress: "step",
  workBubbleResultSeconds: 10,
  workBubbleOpenSession: true,
  workAnimations: {},
  autoSleepEnabled: true,
  wanderEnabled: false,
  wanderToActiveWindow: false,
  wanderCorners: ["bottom-right", "bottom-left"],
  wanderWaitMinSeconds: 45,
  wanderWaitMaxSeconds: 90
};

export const DEFAULT_DESKTOP_SETTINGS: DesktopSettings = {
  screenshotComposer: { voiceInputEnabled: false, lastTarget: null },
  lastRoleSelection: null,
  screenshot: {
    enabled: false,
    shortcut: DEFAULT_SCREENSHOT_SHORTCUT,
    clipboardShortcut: DEFAULT_SCREENSHOT_CLIPBOARD_SHORTCUT,
    autoCopy: true,
    textStyle: { ...DEFAULT_SCREENSHOT_TEXT_STYLE }
  },
  autostart: false,
  theme: "system",
  webTheme: "system",
  customThemes: [],
  pets: {}
};

function text(value: unknown): string {
  return typeof value === "string" ? value.trim().slice(0, 80) : "";
}

function webThemePreference(value: unknown, fallback: DesktopTheme): string {
  const normalized = text(value);
  if (!normalized || !/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(normalized)) return fallback;
  return normalized;
}

function boundedNumber(value: unknown, fallback: number, minimum: number, maximum: number): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(minimum, Math.min(maximum, value))
    : fallback;
}

export function normalizeDesktopPetBinding(value: unknown): DesktopPetBinding {
  const row = value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  const rawPlacement = row.placement && typeof row.placement === "object" && !Array.isArray(row.placement)
    ? row.placement as Record<string, unknown>
    : undefined;
  const placement = rawPlacement && typeof rawPlacement.screen === "string" && rawPlacement.screen.trim()
    ? {
        screen: rawPlacement.screen.trim().slice(0, 200),
        xRatio: boundedNumber(rawPlacement.xRatio, 1, 0, 1),
        yRatio: boundedNumber(rawPlacement.yRatio, 1, 0, 1)
      }
    : null;
  const fps = [6, 12, 15, 24].includes(Number(row.fpsCap)) ? Number(row.fpsCap) as 6 | 12 | 15 | 24 : 15;
  const packId = typeof row.packId === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(row.packId.trim())
    ? row.packId.trim()
    : "";
  const wanderWaitMinSeconds = boundedNumber(row.wanderWaitMinSeconds, 45, 5, 3600);
  const rawWork = row.workAnimations && typeof row.workAnimations === "object" && !Array.isArray(row.workAnimations)
    ? row.workAnimations as Record<string, unknown> : {};
  const workAnimations: DesktopPetWorkAnimations = {};
  for (const { id } of DESKTOP_PET_WORK_PHASES) {
    const states = desktopPetAnimationIds(rawWork[id], 32);
    if (states.length) workAnimations[id] = states;
  }
  const randomIdleIntervals: DesktopPetBinding["randomIdleIntervals"] = {};
  if (row.randomIdleIntervals && typeof row.randomIdleIntervals === "object" && !Array.isArray(row.randomIdleIntervals)) {
    for (const [scene, interval] of Object.entries(row.randomIdleIntervals)) {
      if (Object.keys(randomIdleIntervals).length >= 128) break;
      if (!/^(daily|mode:[a-z][a-z0-9_-]{0,79})$/i.test(scene) || !interval || typeof interval !== "object") continue;
      const unit = interval.unit;
      if (unit !== undefined && unit !== "loops" && unit !== "seconds") continue;
      const min = boundedNumber(interval.min, NaN, unit === "loops" ? 1 : 5, 3600);
      const max = boundedNumber(interval.max, NaN, min, 3600);
      if (!Number.isFinite(min) || !Number.isFinite(max)) continue;
      randomIdleIntervals[scene] = unit === "loops"
        ? { unit, min: Math.round(min), max: Math.round(max) }
        : { ...(unit ? { unit } : {}), min, max };
    }
  }
  return {
    enabled: row.enabled === true && Boolean(packId),
    packId,
    placement,
    scale: boundedNumber(row.scale, DEFAULT_DESKTOP_PET_BINDING.scale, 0.1, 2),
    displayHeightPx: typeof row.displayHeightPx === "number" && Number.isFinite(row.displayHeightPx)
      ? boundedNumber(row.displayHeightPx, DESKTOP_PET_BASE_HEIGHT_PX / 2, 1, DESKTOP_PET_BASE_HEIGHT_PX * 2)
      : null,
    opacity: boundedNumber(row.opacity, DEFAULT_DESKTOP_PET_BINDING.opacity, 0.2, 1),
    alwaysOnTop: row.alwaysOnTop !== false,
    clickThrough: row.clickThrough === true,
    locked: row.locked === true,
    hideOnFullscreen: row.hideOnFullscreen !== false,
    bubbleEnabled: row.bubbleEnabled !== false,
    conversationBubblesEnabled: row.conversationBubblesEnabled !== false,
    companionBubblesEnabled: row.companionBubblesEnabled !== false,
    systemBubblesEnabled: row.systemBubblesEnabled !== false,
    bubbleStyle: normalizeDesktopPetBubbleStyle(row.bubbleStyle),
    fpsCap: fps,
    randomIdleEnabled: row.randomIdleEnabled !== false,
    randomIdleIntervals,
    idleRotationEnabled: row.idleRotationEnabled !== false,
    idleAnimations: desktopPetAnimationIds(row.idleAnimations, 128),
    clickAnimations: desktopPetAnimationIds(row.clickAnimations, 128),
    workAnimationsEnabled: row.workAnimationsEnabled !== false,
    workScopeMode: row.workScopeMode === "all" || row.workScopeMode === "custom" ? row.workScopeMode : "bound",
    workScopes: normalizeDesktopPetWorkScopes(row.workScopes),
    workBubblesEnabled: row.workBubblesEnabled !== false,
    workBubbleProgress: row.workBubbleProgress === "hidden" || row.workBubbleProgress === "phase" ? row.workBubbleProgress : "step",
    workBubbleResultSeconds: Math.round(boundedNumber(row.workBubbleResultSeconds, 10, 0, 60)),
    workBubbleOpenSession: row.workBubbleOpenSession !== false,
    workAnimations,
    autoSleepEnabled: row.autoSleepEnabled !== false,
    walkSpeedPercent: boundedNumber(row.walkSpeedPercent, 100, 25, 400),
    runSpeedPercent: boundedNumber(row.runSpeedPercent, 100, 25, 400),
    wanderEnabled: row.wanderEnabled === true,
    wanderToActiveWindow: row.wanderToActiveWindow === true,
    wanderCorners: Array.isArray(row.wanderCorners)
      ? DESKTOP_PET_CORNERS.filter(corner => (row.wanderCorners as unknown[]).includes(corner.id)).map(corner => corner.id)
      : [...DEFAULT_DESKTOP_PET_BINDING.wanderCorners],
    wanderWaitMinSeconds,
    wanderWaitMaxSeconds: boundedNumber(row.wanderWaitMaxSeconds, 90, wanderWaitMinSeconds, 3600)
  };
}

export function normalizeDesktopPetWorkScopes(value: unknown): DesktopPetWorkScope[] {
  if (!Array.isArray(value)) return [];
  const scopes: DesktopPetWorkScope[] = [];
  for (const candidate of value.slice(0, MAX_DESKTOP_PET_WORK_SCOPES)) {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) continue;
    const scope: DesktopPetWorkScope = {};
    let valid = true;
    for (const [field, limit] of [["cwd", 32768], ["agentType", 80], ["model", 256]] as const) {
      const input: unknown = candidate[field];
      if (input == null || input === "") continue;
      if (typeof input !== "string" || input.length > limit || /[\u0000-\u001f\u007f]/.test(input)) {
        valid = false;
        break;
      }
      const text = input.trim();
      if (text) scope[field] = text;
    }
    if (valid && Object.keys(scope).length) scopes.push(scope);
  }
  return scopes;
}

function desktopPetAnimationIds(value: unknown, limit: number): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((state): state is string =>
    typeof state === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(state)))].slice(0, limit);
}

function normalizeDesktopPets(value: unknown): Record<string, DesktopPetBinding> {
  const rows = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  return Object.fromEntries(Object.entries(rows)
    .filter(([personaId]) => /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(personaId))
    .slice(0, 32)
    .map(([personaId, binding]) => [personaId, normalizeDesktopPetBinding(binding)]));
}

export function normalizeDesktopSettings(value: unknown): DesktopSettings {
  const row = value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  const screenshot = row.screenshot && typeof row.screenshot === "object" && !Array.isArray(row.screenshot)
    ? row.screenshot as Record<string, unknown>
    : {};
  const customThemes = normalizeCustomInterfaceThemes(row.customThemes);
  const selectedTheme = isInterfaceThemeId(row.theme) ? row.theme : "system";
  const theme = selectedTheme.startsWith("custom:") && !customThemes.some(item => item.id === selectedTheme)
    ? "system"
    : selectedTheme;
  const selectedWebTheme = webThemePreference(row.webTheme, theme);
  const webTheme = selectedWebTheme.startsWith("custom:") && !customThemes.some(item => item.id === selectedWebTheme)
    ? theme
    : selectedWebTheme;
  const selection = row.lastRoleSelection && typeof row.lastRoleSelection === "object" && !Array.isArray(row.lastRoleSelection)
    ? row.lastRoleSelection as Record<string, unknown> : {};
  const roleId = typeof selection.roleId === "string" ? sanitizeRoleId(selection.roleId) : "";
  const sourceDeviceId = typeof selection.sourceDeviceId === "string" && selection.sourceDeviceId.length <= 256 && !/[\u0000-\u001f\u007f]/.test(selection.sourceDeviceId)
    ? selection.sourceDeviceId : null;
  return {
    screenshotComposer: normalizeScreenshotComposerSettings(row.screenshotComposer),
    lastRoleSelection: roleId && roleId === selection.roleId && sourceDeviceId !== null ? { roleId, sourceDeviceId } : null,
    screenshot: {
      enabled: screenshot.enabled === true,
      shortcut: text(screenshot.shortcut) || DEFAULT_SCREENSHOT_SHORTCUT,
      clipboardShortcut: text(screenshot.clipboardShortcut) || DEFAULT_SCREENSHOT_CLIPBOARD_SHORTCUT,
      autoCopy: screenshot.autoCopy !== false,
      textStyle: normalizeScreenshotTextStyle(screenshot.textStyle)
    },
    autostart: row.autostart === true,
    theme,
    webTheme,
    customThemes,
    pets: normalizeDesktopPets(row.pets)
  };
}
