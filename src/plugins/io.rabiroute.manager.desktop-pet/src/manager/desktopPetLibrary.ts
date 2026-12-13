import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { ApiOperationResult } from "@rabiroute/host-api/manager/apiOperationContract";
import { normalizeDesktopPetBinding, type DesktopPetBinding } from "@rabiroute/host-api/shared/desktopSettingsContract";
import { atomicWriteFileSync, withFileLockSync } from "@rabiroute/host-api/shared/filePersistence";
import { recordDataMutationAudit } from "@rabiroute/host-api/observability/dataMutationAudit";
import { readDesktopPetArchiveEntries } from "./desktopPetPackImport.js";
import type { DesktopPetPackPresentation, DesktopPetStateAsset } from "./desktopPetRoutes.js";

/**
 * One directory holds every animation of a role; one config file describes how they are configured.
 * This module owns the stored file: validation, atomic writes, the catalog projection and the binding
 * projection. A local animations directory never touches the immutable legacy pack directories.
 */
export const DESKTOP_PET_LIBRARY_WORK_PHASES = ["thinking", "working", "reviewing", "waiting", "completed", "failed"] as const;
export type DesktopPetLibraryWorkPhase = typeof DESKTOP_PET_LIBRARY_WORK_PHASES[number];
export const DESKTOP_PET_LIBRARY_MODES = ["work", "watch", "play", "quiet", "other", "uncertain"] as const;
export type DesktopPetLibraryMode = typeof DESKTOP_PET_LIBRARY_MODES[number];

export type DesktopPetLibraryAnimation = {
  type: "gif" | "webp" | "png-sequence";
  /** Path relative to the role's animations directory. */
  source: string;
  pattern?: string;
  fps: number;
  loop: boolean;
  next?: string;
  name?: string;
};

export type DesktopPetLibraryRandomRule = {
  enabled: boolean;
  unit: "seconds" | "loops" | "rotate";
  min: number;
  max: number;
  animations: string[];
};

export type DesktopPetLibraryModeRandomRule = {
  enabled: boolean;
  unit: "seconds" | "loops";
  min: number;
  max: number;
  animations: string[];
};

export type DesktopPetLibraryModeRule = {
  idle: string;
  random?: DesktopPetLibraryModeRandomRule;
  click?: string[];
};

export type DesktopPetLibraryRules = {
  daily: {
    random: DesktopPetLibraryRandomRule;
    click: { animations: string[] };
    sleep: { enabled: boolean; animation: string; afterSeconds: number };
  };
  work: { enabled: boolean; phases: Record<DesktopPetLibraryWorkPhase, string[]> };
  modes: Partial<Record<DesktopPetLibraryMode, DesktopPetLibraryModeRule>>;
};

export type DesktopPetLibraryConfig = {
  schemaVersion: 1;
  personaId: string;
  name: string;
  canvas: { width: number; height: number; anchorX: number; anchorY: number };
  defaults: { fps: number; scale: number; loop: boolean };
  sourceFacing: "left" | "right";
  animations: Record<string, DesktopPetLibraryAnimation>;
  rules: DesktopPetLibraryRules;
};

export type DesktopPetLibraryState = DesktopPetStateAsset & { name: string };
export type DesktopPetLibraryPackSummary = { id: string; name: string; states: number };

export type DesktopPetLibrarySnapshot = {
  personaId: string;
  exists: boolean;
  revision: string | null;
  config: DesktopPetLibraryConfig | null;
  states: Record<string, DesktopPetLibraryState>;
  diagnostics: Array<{ message: string }>;
  packs: DesktopPetLibraryPackSummary[];
};

export type DesktopPetLibraryWriteResult = DesktopPetLibrarySnapshot & { binding: DesktopPetBinding };

export class DesktopPetLibraryError extends Error {
  constructor(message: string, readonly status: number) { super(message); this.name = "DesktopPetLibraryError"; }
}

const CONFIG_BYTES = 64 * 1024;
const ASSET_BYTES = 64 * 1024 * 1024;
const MAX_FRAMES = 600;
const MAX_POOL = 128;
const MAX_MODE_POOL = 12;
const MAX_WORK_POOL = 32;
const ANIMATION_ID = /^[a-z][a-z0-9_-]{0,39}$/i;
const IMAGE_TYPES = new Map([[".gif", "image/gif"], [".png", "image/png"], [".webp", "image/webp"]]);
const DEFAULT_LIBRARY_DEFAULTS: DesktopPetLibraryConfig["defaults"] = { fps: 12, scale: 0.5, loop: true };
const DEFAULT_SLEEP_SECONDS = 900;
const DEFAULT_RANDOM_SECONDS = { min: 75, max: 180 };

type JsonObject = Record<string, unknown>;

export function desktopPetLibraryConfigPath(roleDir: string): string {
  return path.join(roleDir, "desktop-pet", "animations.json");
}

export function desktopPetLibraryRoot(roleDir: string): string {
  return path.join(roleDir, "desktop-pet", "animations");
}

export function desktopPetLibraryExists(roleDir: string): boolean {
  return fs.existsSync(desktopPetLibraryConfigPath(roleDir));
}

function objectValue(value: unknown): JsonObject | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : undefined;
}

function reject(message: string): never {
  throw new DesktopPetLibraryError(message, 400);
}

function conflict(message: string): never {
  throw new DesktopPetLibraryError(message, 409);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function codeOf(error: unknown): string {
  return error && typeof error === "object" && "code" in error ? String((error as { code?: unknown }).code) : "";
}

function inside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function resolveInside(root: string, relativePath: string): string | undefined {
  if (!relativePath || path.isAbsolute(relativePath)) return undefined;
  const candidate = path.resolve(root, relativePath);
  return inside(path.resolve(root), candidate) ? candidate : undefined;
}

function naturalCompare(left: string, right: string): number {
  return left.localeCompare(right, undefined, { numeric: true, sensitivity: "base" });
}

function patternMatcher(pattern: string): (fileName: string) => boolean {
  const normalized = path.basename(pattern || "*.png");
  const escaped = normalized.replace(/[.+^$(){}|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  const expression = new RegExp("^" + escaped + "$", "i");
  return (fileName: string) => expression.test(fileName);
}

function frameFiles(directory: string, pattern: string): string[] {
  const matches = patternMatcher(pattern);
  return fs.readdirSync(directory, { withFileTypes: true })
    .filter(entry => entry.isFile() && path.extname(entry.name).toLowerCase() === ".png" && matches(entry.name))
    .map(entry => entry.name)
    .sort(naturalCompare);
}

function assetUrl(roleId: string, relativePath: string): string {
  const encodedPath = relativePath.split(/[\\/]+/).map(segment => encodeURIComponent(segment)).join("/");
  return "/api/desktop-pet/roles/" + encodeURIComponent(roleId) + "/library/assets/" + encodedPath;
}

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function boundedText(value: unknown, limit: number, field: string): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) reject(field + " must be a non-empty string.");
  if (text.length > limit) reject(field + " must be at most " + limit + " characters.");
  return text;
}

function numberIn(value: unknown, min: number, max: number, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
    reject(field + " must be a number from " + min + " to " + max + ".");
  }
  return value;
}

function integerIn(value: unknown, min: number, max: number, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    reject(field + " must be an integer from " + min + " to " + max + ".");
  }
  return value;
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(min, Math.min(max, parsed)) : fallback;
}

function clampWhole(value: unknown, min: number, max: number, fallback: number): number {
  return Math.round(clampNumber(value, min, max, fallback));
}

function isModeId(value: string): value is DesktopPetLibraryMode {
  return (DESKTOP_PET_LIBRARY_MODES as readonly string[]).includes(value);
}

function isAnimationId(value: string): boolean {
  return ANIMATION_ID.test(value);
}

/** A one-shot animation that returns to the ordinary idle; the only kind random and click pools accept. */
export function isDesktopPetLibraryGesture(animations: Record<string, DesktopPetLibraryAnimation>, id: string): boolean {
  const animation = animations[id];
  return Boolean(animation) && id !== "idle" && animation.loop === false && (animation.next ?? "idle") === "idle";
}

function modeOneShot(animations: Record<string, DesktopPetLibraryAnimation>, id: string, idle: string): boolean {
  const animation = animations[id];
  return Boolean(animation) && id !== idle && animation.loop === false && animation.next === idle;
}

function uniqueIds(values: readonly string[]): string[] {
  const ids: string[] = [];
  for (const value of values) if (!ids.includes(value)) ids.push(value);
  return ids;
}

function validateCanvas(value: unknown): DesktopPetLibraryConfig["canvas"] {
  const row = objectValue(value);
  if (!row) reject("canvas must be an object.");
  return {
    width: integerIn(row.width, 1, 2048, "canvas.width"),
    height: integerIn(row.height, 1, 2048, "canvas.height"),
    anchorX: numberIn(row.anchorX, 0, 1, "canvas.anchorX"),
    anchorY: numberIn(row.anchorY, 0, 1, "canvas.anchorY")
  };
}

function validateDefaults(value: unknown): DesktopPetLibraryConfig["defaults"] {
  const row = objectValue(value);
  if (!row) reject("defaults must be an object.");
  if (typeof row.loop !== "boolean") reject("defaults.loop must be a boolean.");
  return { fps: numberIn(row.fps, 1, 24, "defaults.fps"), scale: numberIn(row.scale, 0.1, 2, "defaults.scale"), loop: row.loop };
}

function assertAnimationSource(root: string, id: string, type: DesktopPetLibraryAnimation["type"], source: string, pattern: string): void {
  const resolved = resolveInside(root, source);
  if (!resolved || !fs.existsSync(resolved)) reject("animations." + id + ".source must resolve to an existing path inside the animations directory.");
  const realRoot = fs.realpathSync(root);
  const realSource = fs.realpathSync(resolved);
  if (!inside(realRoot, realSource)) reject("animations." + id + ".source must stay inside the animations directory.");
  const stat = fs.statSync(realSource);
  if (type === "png-sequence") {
    if (!stat.isDirectory()) reject("animations." + id + ".source must be a directory for a png-sequence.");
    const frames = frameFiles(realSource, pattern);
    if (frames.length === 0 || frames.length > MAX_FRAMES) {
      reject("animations." + id + ".source must contain 1 to " + MAX_FRAMES + " matching PNG frames.");
    }
    return;
  }
  if (!stat.isFile() || path.extname(realSource).toLowerCase() !== "." + type) {
    reject("animations." + id + ".source must be a ." + type + " file.");
  }
}

function validateAnimation(
  root: string,
  id: string,
  value: unknown,
  defaults: DesktopPetLibraryConfig["defaults"],
  requireSources: boolean
): DesktopPetLibraryAnimation {
  const row = objectValue(value);
  if (!row) reject("animations." + id + " must be an object.");
  const type = row.type;
  if (type !== "gif" && type !== "webp" && type !== "png-sequence") reject("animations." + id + ".type must be gif, webp or png-sequence.");
  const source = typeof row.source === "string" ? row.source.trim() : "";
  if (!source) reject("animations." + id + ".source must be a relative path inside the animations directory.");
  const fps = row.fps === undefined ? defaults.fps : numberIn(row.fps, 1, 24, "animations." + id + ".fps");
  const loop = row.loop === undefined ? defaults.loop : row.loop;
  if (typeof loop !== "boolean") reject("animations." + id + ".loop must be a boolean.");
  const next = row.next === undefined ? "" : boundedText(row.next, 40, "animations." + id + ".next");
  const name = row.name === undefined ? "" : boundedText(row.name, 40, "animations." + id + ".name");
  const pattern = type === "png-sequence" ? (row.pattern === undefined ? id + "_*.png" : boundedText(row.pattern, 200, "animations." + id + ".pattern")) : "";
  if (requireSources) assertAnimationSource(root, id, type, source, pattern || id + "_*.png");
  return {
    type,
    source,
    ...(pattern ? { pattern } : {}),
    fps,
    loop,
    ...(next ? { next } : {}),
    ...(name ? { name } : {})
  };
}

function validateAnimations(
  roleDir: string,
  value: unknown,
  defaults: DesktopPetLibraryConfig["defaults"],
  requireSources: boolean
): Record<string, DesktopPetLibraryAnimation> {
  const row = objectValue(value);
  if (!row || Object.keys(row).length === 0) reject("animations must contain at least one animation.");
  const root = path.resolve(desktopPetLibraryRoot(roleDir));
  const animations: Record<string, DesktopPetLibraryAnimation> = {};
  for (const [id, raw] of Object.entries(row)) {
    if (!isAnimationId(id)) reject("Animation id \"" + id + "\" must match ^[a-z][a-z0-9_-]{0,39}$.");
    const animation = validateAnimation(root, id, raw, defaults, requireSources);
    if (animation.next !== undefined && !Object.hasOwn(row, animation.next)) {
      reject("animations." + id + ".next must name an existing animation.");
    }
    animations[id] = animation;
  }
  if (!Object.hasOwn(animations, "idle")) reject("animations must include an idle animation.");
  for (const [id, animation] of Object.entries(animations)) {
    const chain = new Set<string>([id]);
    let cursor = animation.next;
    while (cursor) {
      if (chain.has(cursor)) reject("animations." + id + ".next must not revisit an animation already in its chain.");
      chain.add(cursor);
      cursor = animations[cursor]?.next;
    }
  }
  return animations;
}

function gesturePool(field: string, value: unknown, animations: Record<string, DesktopPetLibraryAnimation>, limit: number): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) reject(field + " must be a list of animation ids.");
  if (value.length > limit) reject(field + " must contain at most " + limit + " animation ids.");
  const ids: string[] = [];
  for (const raw of value) {
    const id = typeof raw === "string" ? raw.trim() : "";
    if (!isDesktopPetLibraryGesture(animations, id)) reject(field + " accepts only one-shot animations that return to idle.");
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

function animationPool(field: string, value: unknown, animations: Record<string, DesktopPetLibraryAnimation>, limit: number): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) reject(field + " must be a list of animation ids.");
  if (value.length > limit) reject(field + " must contain at most " + limit + " animation ids.");
  const ids: string[] = [];
  for (const raw of value) {
    const id = typeof raw === "string" ? raw.trim() : "";
    if (!Object.hasOwn(animations, id)) reject(field + " may only reference existing animations.");
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

function modePool(field: string, value: unknown, animations: Record<string, DesktopPetLibraryAnimation>, idle: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) reject(field + " must be a list of animation ids.");
  if (value.length > MAX_MODE_POOL) reject(field + " must contain at most " + MAX_MODE_POOL + " animation ids.");
  const ids: string[] = [];
  for (const raw of value) {
    const id = typeof raw === "string" ? raw.trim() : "";
    if (!modeOneShot(animations, id, idle)) reject(field + " accepts only one-shot animations that return to " + idle + ".");
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

function intervalBounds(field: string, unit: "seconds" | "loops", row: JsonObject): { min: number; max: number } {
  const min = unit === "loops" ? integerIn(row.min, 1, 3600, field + ".min") : numberIn(row.min, 5, 3600, field + ".min");
  const max = unit === "loops" ? integerIn(row.max, min, 3600, field + ".max") : numberIn(row.max, min, 3600, field + ".max");
  return { min, max };
}

function validateDailyRandom(value: unknown, animations: Record<string, DesktopPetLibraryAnimation>): DesktopPetLibraryRandomRule {
  const field = "rules.daily.random";
  const row = objectValue(value);
  if (!row) reject(field + " must be an object.");
  if (typeof row.enabled !== "boolean") reject(field + ".enabled must be a boolean.");
  const unit = row.unit;
  if (unit !== "seconds" && unit !== "loops" && unit !== "rotate") reject(field + ".unit must be seconds, loops or rotate.");
  const animationsField = gesturePool(field + ".animations", row.animations, animations, MAX_POOL);
  if (unit === "rotate") return { enabled: row.enabled, unit, min: 1, max: 3, animations: animationsField };
  const bounds = intervalBounds(field, unit, row);
  return { enabled: row.enabled, unit, min: bounds.min, max: bounds.max, animations: animationsField };
}

function validateModeRandom(
  field: string,
  value: unknown,
  animations: Record<string, DesktopPetLibraryAnimation>,
  idle: string
): DesktopPetLibraryModeRandomRule {
  const row = objectValue(value);
  if (!row) reject(field + " must be an object.");
  if (typeof row.enabled !== "boolean") reject(field + ".enabled must be a boolean.");
  const unit = row.unit;
  if (unit !== "seconds" && unit !== "loops") reject(field + ".unit must be seconds or loops.");
  const bounds = intervalBounds(field, unit, row);
  return { enabled: row.enabled, unit, min: bounds.min, max: bounds.max, animations: modePool(field + ".animations", row.animations, animations, idle) };
}

function validateSleep(value: unknown, animations: Record<string, DesktopPetLibraryAnimation>): DesktopPetLibraryRules["daily"]["sleep"] {
  const field = "rules.daily.sleep";
  const row = objectValue(value);
  if (!row) reject(field + " must be an object.");
  if (typeof row.enabled !== "boolean") reject(field + ".enabled must be a boolean.");
  const animation = row.animation === undefined ? "" : typeof row.animation === "string" ? row.animation.trim() : reject(field + ".animation must be an animation id or an empty string.");
  if (animation && !(animation !== "idle" && Object.hasOwn(animations, animation) && animations[animation]!.loop === true)) {
    reject(field + ".animation must be an empty string or an existing looping animation other than idle.");
  }
  return { enabled: row.enabled, animation, afterSeconds: numberIn(row.afterSeconds, 60, 86400, field + ".afterSeconds") };
}

function validateWork(value: unknown, animations: Record<string, DesktopPetLibraryAnimation>): DesktopPetLibraryRules["work"] {
  const row = objectValue(value);
  if (!row) reject("rules.work must be an object.");
  if (typeof row.enabled !== "boolean") reject("rules.work.enabled must be a boolean.");
  const phasesRow = objectValue(row.phases);
  if (!phasesRow) reject("rules.work.phases must be an object.");
  const unknownPhase = Object.keys(phasesRow).find(key => !(DESKTOP_PET_LIBRARY_WORK_PHASES as readonly string[]).includes(key));
  if (unknownPhase) reject("rules.work.phases must contain only " + DESKTOP_PET_LIBRARY_WORK_PHASES.join(", ") + ".");
  const missingPhase = DESKTOP_PET_LIBRARY_WORK_PHASES.find(phase => !Object.hasOwn(phasesRow, phase));
  if (missingPhase) reject("rules.work.phases must contain exactly " + DESKTOP_PET_LIBRARY_WORK_PHASES.join(", ") + ".");
  const phases = {} as Record<DesktopPetLibraryWorkPhase, string[]>;
  for (const phase of DESKTOP_PET_LIBRARY_WORK_PHASES) {
    phases[phase] = animationPool("rules.work.phases." + phase, phasesRow[phase], animations, MAX_WORK_POOL);
  }
  return { enabled: row.enabled, phases };
}

function validateModes(value: unknown, animations: Record<string, DesktopPetLibraryAnimation>): DesktopPetLibraryRules["modes"] {
  if (value === undefined) return {};
  const row = objectValue(value);
  if (!row) reject("rules.modes must be an object.");
  const modes: Partial<Record<DesktopPetLibraryMode, DesktopPetLibraryModeRule>> = {};
  for (const [modeId, raw] of Object.entries(row)) {
    if (!isModeId(modeId)) reject("rules.modes may only contain " + DESKTOP_PET_LIBRARY_MODES.join(", ") + ".");
    const field = "rules.modes." + modeId;
    const rule = objectValue(raw);
    if (!rule) reject(field + " must be an object.");
    const idle = typeof rule.idle === "string" ? rule.idle.trim() : "";
    if (!idle || !Object.hasOwn(animations, idle) || animations[idle]!.loop !== true) reject(field + ".idle must be an existing looping animation.");
    const random = rule.random === undefined ? undefined : validateModeRandom(field + ".random", rule.random, animations, idle);
    const click = rule.click === undefined ? undefined : modePool(field + ".click", rule.click, animations, idle);
    modes[modeId] = { idle, ...(random ? { random } : {}), ...(click ? { click } : {}) };
  }
  return modes;
}

function validateRules(value: unknown, animations: Record<string, DesktopPetLibraryAnimation>): DesktopPetLibraryRules {
  const row = objectValue(value);
  if (!row) reject("rules must be an object.");
  const daily = objectValue(row.daily);
  if (!daily) reject("rules.daily must be an object.");
  const clickRow = objectValue(daily.click);
  if (!clickRow) reject("rules.daily.click must be an object.");
  return {
    daily: {
      random: validateDailyRandom(daily.random, animations),
      click: { animations: gesturePool("rules.daily.click.animations", clickRow.animations, animations, MAX_POOL) },
      sleep: validateSleep(daily.sleep, animations)
    },
    work: validateWork(row.work, animations),
    modes: validateModes(row.modes, animations)
  };
}

/** Validate one stored config. Reads tolerate missing sources so the editor still sees the rest of the library. */
export function validateDesktopPetLibraryConfig(
  roleId: string,
  roleDir: string,
  value: unknown,
  options: { requireSources?: boolean } = {}
): DesktopPetLibraryConfig {
  const row = objectValue(value);
  if (!row) reject("The animation library config must be a JSON object.");
  if (row.schemaVersion !== 1) reject("schemaVersion must be 1.");
  if (row.personaId !== roleId) reject("personaId must match the role.");
  const name = boundedText(row.name, 120, "name");
  const canvas = validateCanvas(row.canvas);
  const defaults = validateDefaults(row.defaults);
  const sourceFacing = row.sourceFacing === "left" || row.sourceFacing === "right" ? row.sourceFacing : reject("sourceFacing must be left or right.");
  const animations = validateAnimations(roleDir, row.animations, defaults, options.requireSources !== false);
  return { schemaVersion: 1, personaId: roleId, name, canvas, defaults, sourceFacing, animations, rules: validateRules(row.rules, animations) };
}

function serializeLibraryConfig(config: DesktopPetLibraryConfig): string {
  const payload = JSON.stringify(config, null, 2) + "\n";
  if (Buffer.byteLength(payload, "utf8") > CONFIG_BYTES) reject("The animation library config must stay within 64 KiB.");
  return payload;
}

export function resolveDesktopPetLibraryStates(
  roleId: string,
  roleDir: string,
  config: DesktopPetLibraryConfig
): { states: Record<string, DesktopPetLibraryState>; diagnostics: Array<{ message: string }> } {
  const root = path.resolve(desktopPetLibraryRoot(roleDir));
  const states: Record<string, DesktopPetLibraryState> = {};
  const diagnostics: Array<{ message: string }> = [];
  for (const [id, animation] of Object.entries(config.animations)) {
    try {
      const resolved = resolveInside(root, animation.source);
      if (!resolved || !fs.existsSync(resolved)) {
        diagnostics.push({ message: "Animation \"" + id + "\" is missing its source \"" + animation.source + "\"." });
        continue;
      }
      const realRoot = fs.realpathSync(root);
      const realSource = fs.realpathSync(resolved);
      if (!inside(realRoot, realSource)) {
        diagnostics.push({ message: "Animation \"" + id + "\" points outside the animations directory." });
        continue;
      }
      const stat = fs.statSync(realSource);
      let files: string[];
      if (animation.type === "png-sequence") {
        if (!stat.isDirectory()) {
          diagnostics.push({ message: "Animation \"" + id + "\" needs a directory of PNG frames." });
          continue;
        }
        const frames = frameFiles(realSource, animation.pattern ?? id + "_*.png");
        if (frames.length === 0 || frames.length > MAX_FRAMES) {
          diagnostics.push({ message: "Animation \"" + id + "\" has no usable PNG frames." });
          continue;
        }
        files = frames.map(name => path.relative(root, path.join(realSource, name)));
      } else {
        if (!stat.isFile() || path.extname(realSource).toLowerCase() !== "." + animation.type) {
          diagnostics.push({ message: "Animation \"" + id + "\" does not point at a ." + animation.type + " file." });
          continue;
        }
        files = [path.relative(root, realSource)];
      }
      states[id] = {
        type: animation.type,
        assets: files.map(file => assetUrl(roleId, file)),
        fps: animation.fps,
        loop: animation.loop,
        ...(animation.next ? { next: animation.next } : animation.loop === false ? { next: "idle" } : {}),
        name: animation.name ?? id
      };
    } catch (error) {
      diagnostics.push({ message: "Animation \"" + id + "\" is unavailable: " + messageOf(error) });
    }
  }
  return { states, diagnostics };
}

function sortPackSummaries(packs: DesktopPetLibraryPackSummary[]): DesktopPetLibraryPackSummary[] {
  return [...packs].sort((left, right) => naturalCompare(left.id, right.id));
}

export function readDesktopPetLibrarySnapshot(
  roleId: string,
  roleDir: string,
  legacyPacks: () => DesktopPetLibraryPackSummary[]
): DesktopPetLibrarySnapshot {
  const configPath = desktopPetLibraryConfigPath(roleDir);
  let raw: Buffer;
  try {
    raw = fs.readFileSync(configPath);
  } catch (error) {
    if (codeOf(error) === "ENOENT") {
      return { personaId: roleId, exists: false, revision: null, config: null, states: {}, diagnostics: [], packs: sortPackSummaries(legacyPacks()) };
    }
    return { personaId: roleId, exists: true, revision: null, config: null, states: {}, packs: [],
      diagnostics: [{ message: "The animation library config could not be read: " + messageOf(error) }] };
  }
  const revision = sha256(raw);
  const invalid = (message: string): DesktopPetLibrarySnapshot => ({ personaId: roleId, exists: true, revision, config: null, states: {}, diagnostics: [{ message }], packs: [] });
  if (raw.length > CONFIG_BYTES) return invalid("The animation library config must stay within 64 KiB.");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString("utf8").replace(/^\uFEFF/, ""));
  } catch (error) {
    return invalid("The animation library config is not valid JSON: " + messageOf(error));
  }
  let config: DesktopPetLibraryConfig;
  try {
    config = validateDesktopPetLibraryConfig(roleId, roleDir, parsed, { requireSources: false });
  } catch (error) {
    return invalid(messageOf(error));
  }
  const resolved = resolveDesktopPetLibraryStates(roleId, roleDir, config);
  return { personaId: roleId, exists: true, revision, config, states: resolved.states, diagnostics: resolved.diagnostics, packs: [] };
}

export function readDesktopPetLibraryPack(
  roleId: string,
  roleDir: string
): { exists: boolean; pack?: DesktopPetPackPresentation; diagnostics: string[] } {
  if (!desktopPetLibraryExists(roleDir)) return { exists: false, diagnostics: [] };
  const snapshot = readDesktopPetLibrarySnapshot(roleId, roleDir, () => []);
  const diagnostics = snapshot.diagnostics.map(item => item.message);
  if (!snapshot.config) return { exists: true, diagnostics };
  if (!snapshot.states.idle) {
    return { exists: true, diagnostics: [...diagnostics, "The animation library has no runnable idle animation."] };
  }
  return { exists: true, pack: libraryPack(roleId, snapshot.config, snapshot.states), diagnostics };
}

function libraryPack(
  roleId: string,
  config: DesktopPetLibraryConfig,
  states: Record<string, DesktopPetLibraryState>
): DesktopPetPackPresentation {
  const daily = config.rules.daily;
  const randomStates = [...daily.random.animations];
  const sleepAnimation = daily.sleep.animation;
  const sleepState = sleepAnimation && sleepAnimation !== "idle" && states[sleepAnimation]?.loop === true ? sleepAnimation : "";
  const seconds = daily.random.unit === "seconds";
  const idleBehavior = randomStates.length || sleepState ? {
    randomMinSeconds: seconds ? daily.random.min : DEFAULT_RANDOM_SECONDS.min,
    randomMaxSeconds: seconds ? daily.random.max : DEFAULT_RANDOM_SECONDS.max,
    randomStates,
    ...(sleepState ? { sleepState, sleepAfterSeconds: daily.sleep.afterSeconds } : {})
  } : undefined;
  const companionStates: Record<string, string> = {};
  const modeAnimationSets: Record<string, { idleState: string; randomMinSeconds: number; randomMaxSeconds: number; randomStates: string[]; clickStates: string[] }> = {};
  for (const [modeId, rule] of Object.entries(config.rules.modes)) {
    if (!rule) continue;
    const pools = Boolean(rule.random || rule.click?.length);
    if (!pools) { companionStates[modeId] = rule.idle; continue; }
    modeAnimationSets[modeId] = {
      idleState: rule.idle,
      randomMinSeconds: rule.random ? rule.random.min : DEFAULT_RANDOM_SECONDS.min,
      randomMaxSeconds: rule.random ? rule.random.max : DEFAULT_RANDOM_SECONDS.max,
      randomStates: rule.random ? [...rule.random.animations] : [],
      clickStates: rule.click ? [...rule.click] : []
    };
  }
  return {
    id: "library",
    name: config.name,
    personaId: roleId,
    canvas: config.canvas,
    scale: config.defaults.scale,
    sourceFacing: config.sourceFacing,
    states,
    ...(idleBehavior ? { idleBehavior } : {}),
    ...(Object.keys(companionStates).length ? { companionStates } : {}),
    ...(Object.keys(modeAnimationSets).length ? { modeAnimationSets } : {})
  };
}

function recordLibraryMutation(roleId: string, result: string, config: DesktopPetLibraryConfig): void {
  recordDataMutationAudit({
    group: "config.desktop", event: "desktop_pet_library_updated", owner: "desktop-pet", action: "write",
    target: { type: "persona", id: roleId },
    dataSource: { kind: "file", id: "desktop-pet/animations.json" },
    outcome: "committed",
    result,
    changes: [{ field: "animations", to: Object.keys(config.animations).length }]
  });
}

/** Merge the latest stored binding with the library rules; every other binding field is preserved. */
export function projectDesktopPetLibraryBinding(
  roleId: string,
  config: DesktopPetLibraryConfig,
  current: DesktopPetBinding
): DesktopPetBinding {
  const daily = config.rules.daily;
  const intervals: DesktopPetBinding["randomIdleIntervals"] = {};
  for (const [scene, interval] of Object.entries(current.randomIdleIntervals ?? {})) {
    if (scene === "daily" || scene.startsWith("mode:")) continue;
    intervals[scene] = interval;
  }
  if (daily.random.unit !== "rotate") intervals.daily = { unit: daily.random.unit, min: daily.random.min, max: daily.random.max };
  for (const [modeId, rule] of Object.entries(config.rules.modes)) {
    if (!rule?.random) continue;
    intervals["mode:" + modeId] = { unit: rule.random.unit, min: rule.random.min, max: rule.random.max };
  }
  const workAnimations: Record<string, string[]> = {};
  for (const phase of DESKTOP_PET_LIBRARY_WORK_PHASES) {
    const ids = config.rules.work.phases[phase];
    if (ids.length) workAnimations[phase] = [...ids];
  }
  return normalizeDesktopPetBinding({
    ...current,
    packId: "library",
    randomIdleEnabled: daily.random.enabled,
    idleRotationEnabled: daily.random.unit === "rotate",
    idleAnimations: [...daily.random.animations],
    clickAnimations: [...daily.click.animations],
    autoSleepEnabled: daily.sleep.enabled && Boolean(daily.sleep.animation),
    randomIdleIntervals: intervals,
    workAnimationsEnabled: config.rules.work.enabled,
    workAnimations
  });
}

export type DesktopPetLibraryCommit = {
  config: DesktopPetLibraryConfig;
  /** Put the previous config bytes back when a later step of the same request fails. */
  rollback(): void;
};

function restoreLibraryConfig(configPath: string, previous: { exists: boolean; raw?: Buffer }): void {
  try {
    if (previous.exists && previous.raw) atomicWriteFileSync(configPath, previous.raw);
    else fs.rmSync(configPath, { force: true });
  } catch { /* the original failure stays authoritative */ }
}

function readConfigFile(configPath: string): Buffer {
  try {
    return fs.readFileSync(configPath);
  } catch (error) {
    if (codeOf(error) === "ENOENT") throw new DesktopPetLibraryError("This role does not have an animation library yet.", 404);
    throw new DesktopPetLibraryError("The animation library config could not be read: " + messageOf(error), 400);
  }
}

export function writeDesktopPetLibrary(roleId: string, roleDir: string, revision: unknown, value: unknown): DesktopPetLibraryCommit {
  if (typeof revision !== "string" || !/^[0-9a-f]{64}$/.test(revision)) {
    reject("revision must be the lowercase SHA-256 reported by the library snapshot.");
  }
  const configPath = desktopPetLibraryConfigPath(roleDir);
  if (!desktopPetLibraryExists(roleDir)) throw new DesktopPetLibraryError("This role does not have an animation library yet.", 404);
  const previous = readConfigFile(configPath);
  if (sha256(previous) !== revision) conflict("The animation library changed since it was read.");
  const config = validateDesktopPetLibraryConfig(roleId, roleDir, value);
  const payload = serializeLibraryConfig(config);
  withFileLockSync(configPath + ".lock", () => {
    if (sha256(readConfigFile(configPath)) !== revision) {
      conflict("The animation library changed since it was read.");
    }
    atomicWriteFileSync(configPath, payload);
  });
  recordLibraryMutation(roleId, "update", config);
  return { config, rollback: () => restoreLibraryConfig(configPath, { exists: true, raw: previous }) };
}

function createEmptyLibraryConfig(roleId: string): DesktopPetLibraryConfig {
  return {
    schemaVersion: 1,
    personaId: roleId,
    name: roleId,
    canvas: { width: 512, height: 512, anchorX: 0.5, anchorY: 0.96 },
    defaults: { ...DEFAULT_LIBRARY_DEFAULTS },
    sourceFacing: "right",
    animations: {},
    rules: {
      daily: {
        random: { enabled: false, unit: "seconds", min: DEFAULT_RANDOM_SECONDS.min, max: DEFAULT_RANDOM_SECONDS.max, animations: [] },
        click: { animations: [] },
        sleep: { enabled: false, animation: "", afterSeconds: DEFAULT_SLEEP_SECONDS }
      },
      work: { enabled: false, phases: { thinking: [], working: [], reviewing: [], waiting: [], completed: [], failed: [] } },
      modes: {}
    }
  };
}

function readConfigForMutation(
  roleId: string,
  roleDir: string
): { exists: boolean; raw?: Buffer; config?: DesktopPetLibraryConfig } {
  const configPath = desktopPetLibraryConfigPath(roleDir);
  let raw: Buffer;
  try {
    raw = fs.readFileSync(configPath);
  } catch (error) {
    if (codeOf(error) === "ENOENT") return { exists: false };
    throw new DesktopPetLibraryError("The animation library config could not be read: " + messageOf(error), 400);
  }
  if (raw.length > CONFIG_BYTES) reject("The animation library config must stay within 64 KiB.");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString("utf8").replace(/^\uFEFF/, ""));
  } catch (error) {
    throw new DesktopPetLibraryError("The animation library config is not valid JSON: " + messageOf(error), 400);
  }
  return { exists: true, raw, config: validateDesktopPetLibraryConfig(roleId, roleDir, parsed, { requireSources: false }) };
}

type StagedEntry = { from: string; to: string; directory: boolean };

function ensureParentDirectories(root: string, directory: string, created: string[]): void {
  const missing: string[] = [];
  let current = directory;
  while (current !== root && inside(root, current) && !fs.existsSync(current)) {
    missing.unshift(current);
    current = path.dirname(current);
  }
  for (const target of missing) { fs.mkdirSync(target); created.push(target); }
}

function applyStagedEntries(animationsRoot: string, entries: StagedEntry[], created: string[]): void {
  if (!fs.existsSync(animationsRoot)) { fs.mkdirSync(animationsRoot, { recursive: true }); created.push(animationsRoot); }
  for (const entry of entries) {
    const destination = path.resolve(animationsRoot, entry.to);
    if (!inside(path.resolve(animationsRoot), destination)) reject("An imported animation escaped the animations directory.");
    ensureParentDirectories(path.resolve(animationsRoot), path.dirname(destination), created);
    if (fs.existsSync(destination)) conflict("The animations directory already contains \"" + entry.to + "\".");
    if (entry.directory) fs.cpSync(entry.from, destination, { recursive: true, errorOnExist: true, force: false });
    else fs.copyFileSync(entry.from, destination, fs.constants.COPYFILE_EXCL);
    created.push(destination);
  }
}

function rollbackLibraryMutation(
  roleDir: string,
  created: readonly string[],
  previous: { exists: boolean; raw?: Buffer }
): void {
  for (const target of [...created].reverse()) {
    try { fs.rmSync(target, { recursive: true, force: true }); } catch { /* keep the original failure */ }
  }
  restoreLibraryConfig(desktopPetLibraryConfigPath(roleDir), previous);
}

function importKind(fileName: string, contentType: string): "gif" | "png" | "webp" | "zip" | undefined {
  const extension = path.extname(fileName).toLowerCase();
  if (contentType.includes("zip") || extension === ".zip") return "zip";
  if (contentType.includes("gif") || extension === ".gif") return "gif";
  if (contentType.includes("webp") || extension === ".webp") return "webp";
  if (contentType.includes("png") || extension === ".png") return "png";
  return undefined;
}

function assertImageSignature(kind: "gif" | "png" | "webp", payload: Buffer): void {
  if (kind === "gif") {
    const header = payload.subarray(0, 6).toString("ascii");
    if (header !== "GIF87a" && header !== "GIF89a") reject("Desktop pet GIF signature is invalid.");
    return;
  }
  if (kind === "png") {
    if (!payload.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) reject("Desktop pet PNG signature is invalid.");
    return;
  }
  if (payload.length < 12 || payload.subarray(0, 4).toString("ascii") !== "RIFF" || payload.subarray(8, 12).toString("ascii") !== "WEBP") {
    reject("Desktop pet WebP signature is invalid.");
  }
}

function stageImageImport(input: {
  animationsRoot: string;
  staging: string;
  kind: "gif" | "png" | "webp";
  payload: Buffer;
  options: { state?: unknown; name?: unknown };
  config?: DesktopPetLibraryConfig;
}): { animations: Record<string, DesktopPetLibraryAnimation>; entries: StagedEntry[] } {
  const state = typeof input.options.state === "string" ? input.options.state.trim() : "";
  if (!isAnimationId(state)) reject("A state matching ^[a-z][a-z0-9_-]{0,39}$ is required for a single image import.");
  if (input.config && Object.hasOwn(input.config.animations, state)) conflict("Animation \"" + state + "\" already exists in the library.");
  assertImageSignature(input.kind, input.payload);
  const requestedName = typeof input.options.name === "string" ? input.options.name.trim().slice(0, 40) : "";
  const fps = input.config?.defaults.fps ?? DEFAULT_LIBRARY_DEFAULTS.fps;
  const relativePath = input.kind === "png" ? state + "/" + state + "_0001.png" : state + "/" + state + "." + input.kind;
  const stagedFile = path.join(input.staging, "files", state, path.basename(relativePath));
  fs.mkdirSync(path.dirname(stagedFile), { recursive: true });
  fs.writeFileSync(stagedFile, input.payload);
  const animation: DesktopPetLibraryAnimation = input.kind === "png"
    ? { type: "png-sequence", source: state, pattern: state + "_*.png", fps, loop: true, ...(requestedName ? { name: requestedName } : {}) }
    : { type: input.kind, source: relativePath, fps, loop: true, ...(requestedName ? { name: requestedName } : {}) };
  return { animations: { [state]: animation }, entries: [{ from: stagedFile, to: relativePath, directory: false }] };
}

function parseManifest(bytes: Buffer): JsonObject {
  let value: unknown;
  try {
    value = JSON.parse(bytes.toString("utf8").replace(/^\uFEFF/, ""));
  } catch (error) {
    reject("The animation library manifest is not valid JSON: " + messageOf(error));
  }
  const row = objectValue(value);
  if (!row) reject("The animation library manifest must be a JSON object.");
  return row;
}

function patternOf(raw: JsonObject, id: string): string {
  const pattern = typeof raw.pattern === "string" ? path.basename(raw.pattern.trim()) : "";
  return pattern || id + "_*.png";
}

function stageArchiveImport(input: {
  roleId: string;
  animationsRoot: string;
  staging: string;
  payload: Buffer;
  config?: DesktopPetLibraryConfig;
}): { animations: Record<string, DesktopPetLibraryAnimation>; entries: StagedEntry[] } {
  const archiveRoot = path.join(input.staging, "archive");
  fs.mkdirSync(archiveRoot, { recursive: true });
  const entries = readDesktopPetArchiveEntries(input.payload);
  for (const entry of entries) {
    const target = path.resolve(archiveRoot, entry.name);
    if (!inside(path.resolve(archiveRoot), target)) reject("An archive entry escaped the import directory.");
    if (entry.directory) { fs.mkdirSync(target, { recursive: true }); continue; }
    if (!new Set([".json", ".gif", ".png", ".webp"]).has(path.extname(target).toLowerCase())) {
      reject("Unsupported desktop pet archive file: " + entry.name);
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    // Decompress and persist one entry at a time; the reader keeps the archive metadata only.
    fs.writeFileSync(target, entry.read());
  }
  const manifests = entries.filter(entry => !entry.directory && path.basename(entry.name).toLowerCase() === "pet-pack.json");
  if (manifests.length !== 1) reject("A desktop pet ZIP must contain exactly one pet-pack.json.");
  const manifestPath = path.join(archiveRoot, manifests[0]!.name);
  const manifest = parseManifest(fs.readFileSync(manifestPath));
  if (manifest.personaId !== input.roleId) reject("The pet-pack.json personaId must match the role.");
  const states = objectValue(manifest.states);
  if (!states || !Object.keys(states).length) reject("The pet-pack.json must describe at least one state.");
  const manifestDir = path.dirname(manifestPath);
  const realManifestDir = fs.realpathSync(manifestDir);
  const defaults = input.config?.defaults ?? DEFAULT_LIBRARY_DEFAULTS;
  const animations: Record<string, DesktopPetLibraryAnimation> = {};
  const entries2: StagedEntry[] = [];
  const stagedTargets = new Set<string>();
  const basenameOwners = new Map<string, string>();
  const conflicts: string[] = [];
  for (const [id, raw] of Object.entries(states)) {
    if (!isAnimationId(id)) reject("State \"" + id + "\" must match ^[a-z][a-z0-9_-]{0,39}$.");
    const row = objectValue(raw);
    if (!row) reject("State \"" + id + "\" must be an object.");
    const type = row.type;
    if (type !== "gif" && type !== "webp" && type !== "png-sequence") reject("State \"" + id + "\" must declare gif, webp or png-sequence.");
    const source = typeof row.source === "string" ? row.source.trim() : "";
    const resolved = resolveInside(manifestDir, source);
    if (!source || !resolved || !fs.existsSync(resolved)) reject("State \"" + id + "\" is missing its source inside the archive.");
    const realSource = fs.realpathSync(resolved);
    if (!inside(realManifestDir, realSource)) reject("State \"" + id + "\" points outside the archive.");
    const basename = path.basename(realSource);
    const owner = basenameOwners.get(basename);
    if (owner && owner !== realSource) reject("Two archive sources share the base name \"" + basename + "\".");
    basenameOwners.set(basename, realSource);
    const stat = fs.statSync(realSource);
    if (type === "png-sequence" ? !stat.isDirectory() : !stat.isFile()) reject("State \"" + id + "\" has the wrong source form for its type.");
    if (input.config && Object.hasOwn(input.config.animations, id)) { conflicts.push(id); continue; }
    if (fs.existsSync(path.join(input.animationsRoot, basename))) conflict("The animations directory already contains \"" + basename + "\".");
    if (!stagedTargets.has(basename)) {
      stagedTargets.add(basename);
      entries2.push({ from: realSource, to: basename, directory: stat.isDirectory() });
    }
    const fps = clampNumber(row.fps, 1, 24, defaults.fps);
    const loop = typeof row.loop === "boolean" ? row.loop : defaults.loop;
    const next = typeof row.next === "string" && row.next.trim() && Object.hasOwn(states, row.next.trim()) ? row.next.trim() : undefined;
    animations[id] = {
      type,
      source: basename,
      ...(type === "png-sequence" ? { pattern: patternOf(row, id) } : {}),
      fps,
      loop,
      ...(next ? { next } : {})
    };
  }
  if (conflicts.length) conflict("Animation ids already exist in the library: " + conflicts.sort(naturalCompare).join(", ") + ".");
  return { animations, entries: entries2 };
}

export type DesktopPetLibraryImportOptions = { state?: unknown; name?: unknown };

export function importDesktopPetLibrary(input: {
  roleId: string;
  roleDir: string;
  fileName: string;
  contentType: string;
  payload: Buffer;
  options?: DesktopPetLibraryImportOptions;
}): DesktopPetLibraryCommit {
  if (!input.payload.length) reject("Desktop pet import is empty.");
  const kind = importKind(input.fileName, input.contentType);
  if (!kind) reject("Only GIF, PNG, WebP, or ZIP animation imports are supported.");
  const current = readConfigForMutation(input.roleId, input.roleDir);
  const animationsRoot = path.resolve(desktopPetLibraryRoot(input.roleDir));
  const importsRoot = path.join(path.dirname(animationsRoot), ".imports");
  const importsExisted = fs.existsSync(importsRoot);
  const staging = path.join(importsRoot, "library-" + randomUUID());
  fs.mkdirSync(staging, { recursive: true });
  const created: string[] = [];
  try {
    const prepared = kind === "zip"
      ? stageArchiveImport({ roleId: input.roleId, animationsRoot, staging, payload: input.payload, config: current.config })
      : stageImageImport({ animationsRoot, staging, kind, payload: input.payload, options: input.options ?? {}, config: current.config });
    applyStagedEntries(animationsRoot, prepared.entries, created);
    const base = current.config ?? createEmptyLibraryConfig(input.roleId);
    const merged: DesktopPetLibraryConfig = { ...base, animations: { ...base.animations, ...prepared.animations } };
    const config = validateDesktopPetLibraryConfig(input.roleId, input.roleDir, merged);
    const payload = serializeLibraryConfig(config);
    const configPath = desktopPetLibraryConfigPath(input.roleDir);
    withFileLockSync(configPath + ".lock", () => atomicWriteFileSync(configPath, payload));
    recordLibraryMutation(input.roleId, "import", config);
    return { config, rollback: () => restoreLibraryConfig(configPath, current) };
  } catch (error) {
    rollbackLibraryMutation(input.roleDir, created, current);
    throw error;
  } finally {
    try { fs.rmSync(staging, { recursive: true, force: true }); } catch { /* staging is disposable */ }
    if (!importsExisted) { try { fs.rmdirSync(importsRoot); } catch { /* another request may be staging here */ } }
  }
}

export type DesktopPetLibraryMigrationInput = {
  roleId: string;
  roleDir: string;
  packDir: string;
  pack: DesktopPetPackPresentation;
  binding: DesktopPetBinding;
};

function packSourcePath(packDir: string, source: string): string | undefined {
  const resolved = resolveInside(packDir, source);
  return resolved && fs.existsSync(resolved) ? resolved : undefined;
}

function migrationDefaults(manifest: JsonObject, pack: DesktopPetPackPresentation): DesktopPetLibraryConfig["defaults"] {
  const row = objectValue(manifest.defaults) ?? {};
  return {
    fps: clampNumber(row.fps, 1, 24, DEFAULT_LIBRARY_DEFAULTS.fps),
    scale: pack.scale,
    loop: typeof row.loop === "boolean" ? row.loop : DEFAULT_LIBRARY_DEFAULTS.loop
  };
}

function migrationRandom(
  binding: DesktopPetBinding,
  behavior: DesktopPetPackPresentation["idleBehavior"],
  animations: Record<string, DesktopPetLibraryAnimation>,
  idle: DesktopPetStateAsset | undefined
): DesktopPetLibraryRandomRule {
  const bindingPool = uniqueIds(binding.idleAnimations ?? []).filter(id => isDesktopPetLibraryGesture(animations, id));
  const behaviorPool = uniqueIds(behavior?.randomStates ?? []).filter(id => isDesktopPetLibraryGesture(animations, id));
  const pool = (bindingPool.length ? bindingPool : behaviorPool).slice(0, MAX_POOL);
  const interval = binding.randomIdleIntervals?.daily;
  // The runtime picks after every idle loop while idle rotation is on and no interval is stored; keep that behaviour.
  if (!interval && binding.idleRotationEnabled !== false && idle?.loop === true
    && (idle.type !== "png-sequence" || idle.assets.length > 1)) {
    return { enabled: binding.randomIdleEnabled === true, unit: "rotate", min: 1, max: 3, animations: pool };
  }
  const unit: "seconds" | "loops" = interval?.unit === "loops" ? "loops" : "seconds";
  const fallbackMin = unit === "loops" ? 1 : (behavior?.randomMinSeconds ?? DEFAULT_RANDOM_SECONDS.min);
  const fallbackMax = unit === "loops" ? 3 : (behavior?.randomMaxSeconds ?? DEFAULT_RANDOM_SECONDS.max);
  const min = unit === "loops" ? clampWhole(interval?.min, 1, 3600, fallbackMin) : clampNumber(interval?.min, 5, 3600, fallbackMin);
  const max = unit === "loops" ? clampWhole(interval?.max, min, 3600, Math.max(min, fallbackMax)) : clampNumber(interval?.max, min, 3600, Math.max(min, fallbackMax));
  return { enabled: binding.randomIdleEnabled === true, unit, min, max, animations: pool };
}

function migrationClick(binding: DesktopPetBinding, animations: Record<string, DesktopPetLibraryAnimation>): string[] {
  const bound = uniqueIds(binding.clickAnimations ?? []).filter(id => isDesktopPetLibraryGesture(animations, id));
  if (bound.length) return bound.slice(0, MAX_POOL);
  const defaults = ["attention", "idle-wave", "idle-pout", "idle-cover-mouth"].filter(id => isDesktopPetLibraryGesture(animations, id));
  if (defaults.length) return defaults;
  return isDesktopPetLibraryGesture(animations, "attention") ? ["attention"] : [];
}

function migrationSleep(
  binding: DesktopPetBinding,
  behavior: DesktopPetPackPresentation["idleBehavior"],
  animations: Record<string, DesktopPetLibraryAnimation>
): DesktopPetLibraryRules["daily"]["sleep"] {
  const requested = behavior?.sleepState ?? "";
  const animation = requested && requested !== "idle" && animations[requested]?.loop === true ? requested : "";
  return {
    enabled: binding.autoSleepEnabled === true && Boolean(animation),
    animation,
    afterSeconds: clampNumber(behavior?.sleepAfterSeconds, 60, 86400, DEFAULT_SLEEP_SECONDS)
  };
}

function migrationWork(binding: DesktopPetBinding, animations: Record<string, DesktopPetLibraryAnimation>): DesktopPetLibraryRules["work"] {
  const defaults: Record<DesktopPetLibraryWorkPhase, string[]> = {
    thinking: ["thinking"],
    working: ["working", "thinking", "idle-reading"],
    reviewing: ["reviewing", "idle-reading"],
    waiting: ["waiting", "attention"],
    completed: ["success"],
    failed: ["concerned"]
  };
  const phases = {} as Record<DesktopPetLibraryWorkPhase, string[]>;
  const configured = binding.workAnimations ?? {};
  for (const phase of DESKTOP_PET_LIBRARY_WORK_PHASES) {
    const bound = uniqueIds(configured[phase] ?? []).filter(id => Object.hasOwn(animations, id));
    const fallback = uniqueIds(defaults[phase]).filter(id => Object.hasOwn(animations, id));
    phases[phase] = (bound.length ? bound : fallback).slice(0, MAX_WORK_POOL);
  }
  return { enabled: binding.workAnimationsEnabled === true, phases };
}

function migrationModes(pack: DesktopPetPackPresentation, animations: Record<string, DesktopPetLibraryAnimation>): DesktopPetLibraryRules["modes"] {
  const modes: Partial<Record<DesktopPetLibraryMode, DesktopPetLibraryModeRule>> = {};
  for (const [modeId, set] of Object.entries(pack.modeAnimationSets ?? {})) {
    if (!isModeId(modeId) || !set) continue;
    if (animations[set.idleState]?.loop !== true) continue;
    const randomStates = uniqueIds(set.randomStates).filter(id => modeOneShot(animations, id, set.idleState)).slice(0, MAX_MODE_POOL);
    const clickStates = uniqueIds(set.clickStates).filter(id => modeOneShot(animations, id, set.idleState)).slice(0, MAX_MODE_POOL);
    const min = clampNumber(set.randomMinSeconds, 5, 3600, DEFAULT_RANDOM_SECONDS.min);
    const max = clampNumber(set.randomMaxSeconds, min, 3600, Math.max(min, DEFAULT_RANDOM_SECONDS.max));
    modes[modeId] = {
      idle: set.idleState,
      ...(randomStates.length ? { random: { enabled: true, unit: "seconds" as const, min, max, animations: randomStates } } : {}),
      ...(clickStates.length ? { click: clickStates } : {})
    };
  }
  for (const [kind, state] of Object.entries(pack.companionStates ?? {})) {
    if (!isModeId(kind) || modes[kind]) continue;
    if (typeof state !== "string" || animations[state]?.loop !== true) continue;
    modes[kind] = { idle: state };
  }
  if (!modes.work) {
    const idle = ["thinking", "idle"].find(id => animations[id]?.loop === true);
    if (idle) modes.work = { idle };
  }
  return modes;
}

export function migrateDesktopPetLibrary(input: DesktopPetLibraryMigrationInput): DesktopPetLibraryCommit {
  const configPath = desktopPetLibraryConfigPath(input.roleDir);
  if (desktopPetLibraryExists(input.roleDir)) conflict("This role already has an animation library.");
  const animationsRoot = path.resolve(desktopPetLibraryRoot(input.roleDir));
  const directoryExisted = fs.existsSync(animationsRoot);
  const manifest = parseManifest(fs.readFileSync(path.join(input.packDir, "pet-pack.json")));
  const rawStates = objectValue(manifest.states) ?? {};
  const defaults = migrationDefaults(manifest, input.pack);
  const animations: Record<string, DesktopPetLibraryAnimation> = {};
  const sources = new Map<string, { path: string; basename: string; directory: boolean }>();
  const basenameOwners = new Map<string, string>();
  for (const id of Object.keys(input.pack.states)) {
    const state = input.pack.states[id]!;
    const raw = objectValue(rawStates[id]) ?? {};
    const source = typeof raw.source === "string" ? raw.source.trim() : "";
    const resolved = packSourcePath(input.packDir, source);
    if (!resolved) reject("State \"" + id + "\" is missing its source in the pet pack.");
    const realSource = fs.realpathSync(resolved);
    if (!inside(fs.realpathSync(input.packDir), realSource)) reject("State \"" + id + "\" points outside its pet pack.");
    const basename = path.basename(realSource);
    const owner = basenameOwners.get(basename);
    if (owner && owner !== realSource) reject("Two pet-pack sources share the base name \"" + basename + "\".");
    basenameOwners.set(basename, realSource);
    if (!sources.has(realSource)) {
      sources.set(realSource, { path: realSource, basename, directory: fs.statSync(realSource).isDirectory() });
    }
    const next = state.next && Object.hasOwn(input.pack.states, state.next) ? state.next : undefined;
    animations[id] = {
      type: state.type,
      source: basename,
      ...(state.type === "png-sequence" ? { pattern: patternOf(raw, id) } : {}),
      fps: state.fps,
      loop: state.loop,
      ...(next ? { next } : {})
    };
  }
  if (!animations.idle) reject("The pet pack has no runnable idle state.");
  const config: DesktopPetLibraryConfig = {
    schemaVersion: 1,
    personaId: input.roleId,
    name: input.pack.name,
    canvas: input.pack.canvas,
    defaults,
    sourceFacing: input.pack.sourceFacing,
    animations,
    rules: {
      daily: {
        random: migrationRandom(input.binding, input.pack.idleBehavior, animations, input.pack.states.idle),
        click: { animations: migrationClick(input.binding, animations) },
        sleep: migrationSleep(input.binding, input.pack.idleBehavior, animations)
      },
      work: migrationWork(input.binding, animations),
      modes: migrationModes(input.pack, animations)
    }
  };
  // An animations directory without its config is unrecoverable for the owner; keep it, never delete it.
  let orphanTarget: string | undefined;
  if (directoryExisted && fs.readdirSync(animationsRoot).length > 0) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    orphanTarget = path.join(path.dirname(animationsRoot), "animations.orphan-" + stamp);
    if (fs.existsSync(orphanTarget)) orphanTarget = orphanTarget + "-" + randomUUID().slice(0, 8);
    fs.renameSync(animationsRoot, orphanTarget);
  }
  const rollback = (): void => {
    try { fs.rmSync(animationsRoot, { recursive: true, force: true }); } catch { /* keep the original failure */ }
    if (orphanTarget) { try { fs.renameSync(orphanTarget, animationsRoot); } catch { /* keep the original failure */ } }
    else if (directoryExisted) { try { fs.mkdirSync(animationsRoot, { recursive: true }); } catch { /* keep the original failure */ } }
    try { fs.rmSync(configPath, { force: true }); } catch { /* keep the original failure */ }
  };
  const importsRoot = path.join(path.dirname(animationsRoot), ".imports");
  const importsExisted = fs.existsSync(importsRoot);
  const staging = path.join(importsRoot, "migrate-" + randomUUID());
  const stagedAnimations = path.join(staging, "animations");
  fs.mkdirSync(stagedAnimations, { recursive: true });
  try {
    for (const source of sources.values()) {
      const target = path.join(stagedAnimations, source.basename);
      if (source.directory) fs.cpSync(source.path, target, { recursive: true, errorOnExist: true, force: false });
      else fs.copyFileSync(source.path, target, fs.constants.COPYFILE_EXCL);
    }
    if (fs.existsSync(animationsRoot)) fs.rmdirSync(animationsRoot);
    fs.renameSync(stagedAnimations, animationsRoot);
    const validated = validateDesktopPetLibraryConfig(input.roleId, input.roleDir, config);
    const payload = serializeLibraryConfig(validated);
    withFileLockSync(configPath + ".lock", () => atomicWriteFileSync(configPath, payload));
    recordLibraryMutation(input.roleId, "migrate", validated);
    return { config: validated, rollback };
  } catch (error) {
    rollback();
    throw error;
  } finally {
    try { fs.rmSync(staging, { recursive: true, force: true }); } catch { /* staging is disposable */ }
    if (!importsExisted) { try { fs.rmdirSync(importsRoot); } catch { /* another request may be staging here */ } }
  }
}

export async function readDesktopPetLibraryAsset(roleDir: string, assetPath: string): Promise<ApiOperationResult> {
  const root = path.resolve(desktopPetLibraryRoot(roleDir));
  const candidate = resolveInside(root, assetPath);
  if (!candidate || !IMAGE_TYPES.has(path.extname(candidate).toLowerCase())) throw new Error("Invalid desktop pet library asset path.");
  const realRoot = await fs.promises.realpath(root);
  const realCandidate = await fs.promises.realpath(candidate);
  if (!inside(realRoot, realCandidate)) throw new Error("Desktop pet library asset escapes the animations directory.");
  const stat = await fs.promises.stat(realCandidate);
  if (!stat.isFile() || stat.size > ASSET_BYTES) throw new Error("Desktop pet library asset is unavailable or too large.");
  const payload = await fs.promises.readFile(realCandidate);
  if (payload.length > ASSET_BYTES) throw new Error("Desktop pet library asset is too large.");
  return { status: 200, body: payload, headers: {
    "content-type": IMAGE_TYPES.get(path.extname(candidate).toLowerCase())!,
    "content-length": String(payload.length), "cache-control": "private, max-age=3600", "x-content-type-options": "nosniff"
  } };
}
