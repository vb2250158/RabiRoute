import path from "node:path";
import type { DesktopPetBinding, DesktopPetWorkScope } from "../shared/desktopSettingsContract.js";

export type DesktopPetWorkCue = {
  roleId?: string;
  sessionKey: string;
  turnKey?: string;
  phase: string;
  openKey?: string;
  taskStep?: string;
};

const TURN_LIMIT = 512;
const TURN_TTL_MS = 30 * 60_000;

function workDirectory(value: string | undefined): string | undefined {
  if (!value) return;
  if (/^(?:[a-z]:[\\/]|\\\\|\/\/)/i.test(value)) {
    const normalized = value.replace(/\//g, "\\").replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\/, "");
    return path.win32.normalize(normalized).replace(/\\$/, "").toLowerCase();
  }
  if (value.startsWith("/")) return path.posix.resolve(value);
}

type MatchFields = readonly [string | undefined, string | undefined, string | undefined];

function matchFields(source: DesktopPetWorkScope): MatchFields {
  return [workDirectory(source.cwd), source.agentType?.trim().toLowerCase() || undefined, source.model?.trim() || undefined];
}

/** Routes presentation cues from an event source, never from a history or session-list scan. */
export class DesktopPetWorkRouting {
  private index?: { bound: Set<string>; all: string[]; custom: Map<string, Set<string>> };
  private readonly turns = new Map<string, { fields: MatchFields; observedAt: number }>();

  constructor(private readonly readBindings: () => Record<string, DesktopPetBinding>) {}

  invalidate(): void {
    this.index = undefined;
  }

  private getIndex() {
    if (this.index) return this.index;
    const bound = new Set<string>();
    const all: string[] = [];
    const custom = new Map<string, Set<string>>();
    for (const [roleId, binding] of Object.entries(this.readBindings())) {
      if (!binding.enabled || !(binding.workAnimationsEnabled || binding.workBubblesEnabled)) continue;
      if (binding.workScopeMode === "all") all.push(roleId);
      else if (binding.workScopeMode === "custom") {
        for (const scope of binding.workScopes ?? []) {
          const fields = matchFields(scope);
          if (!fields.some(Boolean) || (scope.cwd && !fields[0])) continue;
          const key = JSON.stringify(fields);
          let recipients = custom.get(key);
          if (!recipients) custom.set(key, recipients = new Set());
          recipients.add(roleId);
        }
      } else bound.add(roleId);
    }
    return this.index = { bound, all, custom };
  }

  recipients(cue: DesktopPetWorkCue, source: DesktopPetWorkScope, now = Date.now()): Set<string> {
    const { bound, all, custom } = this.getIndex();
    const role = cue.roleId;
    const recipients = new Set<string>();
    if (role && bound.has(role)) recipients.add(role);
    if (cue.phase === "detached") return recipients;
    for (const roleId of all) recipients.add(roleId);
    if (!custom.size) return recipients;

    const previous = cue.turnKey ? this.turns.get(cue.turnKey) : undefined;
    const seen = previous && now - previous.observedAt <= TURN_TTL_MS ? previous.fields : undefined;
    const [cwd, agentType, model] = matchFields(source);
    // Keep the initial match stable through tool and terminal hooks for the same turn.
    const fields: MatchFields = [seen?.[0] ?? cwd, seen?.[1] ?? agentType, seen?.[2] ?? model];
    if (cue.turnKey) {
      this.turns.delete(cue.turnKey);
      this.turns.set(cue.turnKey, { fields, observedAt: now });
      if (this.turns.size > TURN_LIMIT) this.turns.delete(this.turns.keys().next().value!);
    }
    // One lookup per possible subset of the three populated fields, regardless of rule count.
    const available = (fields[0] ? 1 : 0) | (fields[1] ? 2 : 0) | (fields[2] ? 4 : 0);
    for (let mask = available; mask; mask = (mask - 1) & available) {
      const key = JSON.stringify([mask & 1 ? fields[0] : null, mask & 2 ? fields[1] : null, mask & 4 ? fields[2] : null]);
      for (const roleId of custom.get(key) ?? []) recipients.add(roleId);
    }
    return recipients;
  }
}
