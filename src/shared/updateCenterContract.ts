import type { Compatibility, Scope, Channel, Settings } from "../manager/updates/contract.js";
import type { Relation } from "../manager/updates/relations.js";
export type { Compatibility, Scope, Channel, Settings, Relation };
export type Change = {
  instanceId: string; pluginId: string; name: string; from?: string; to: string;
  bytes: number; permissions: string[]; group: number; install: boolean;
};
export type Plan = {
  id: string; scope: Scope; target?: string; host: string; releaseId?: string; bytes: number;
  bundled?: { pluginId: string; version: string; revision: string }[];
  localBuilds?: string[];
  changes: Change[]; reasons: Record<string, string>; attention: string[]; blocked?: string; components?: string[];
};
export type Phase = "downloading" | "waiting" | "applying" | "checking" | "restoring" | "done" | "partial" | "restored" | "failed" | "cancelled";
export const finished = (phase: Phase) => ["done", "partial", "restored", "failed", "cancelled"].includes(phase);
export type UpdateJob = {
  id: string; plan: Plan; phase: Phase; message: string; channel: Channel; sequence: number;
  created: number; updated: number; received: number; automatic: boolean;
  previousRelease?: string; previousHost: string; rollbackOf?: string;
  applied: string[]; reverted: string[]; failures: string[]; activeGroup?: number;
};
export type UpdateRow = {
  id: string; pluginId: string; name: string; icon?: string; description?: string; enabled: boolean; pinned: boolean;
  status?: string; running?: string; current: string; latest?: string; notes?: string; reason?: string;
  rules: Compatibility; latestRules?: Compatibility; targetRules?: Compatibility;
  requires: readonly string[]; optional: readonly string[]; provides: readonly string[];
  relations: Relation[]; latestRelations?: Relation[];
};
export type Summary = { count: number; checked?: number; error?: string; job?: UpdateJob };
export type UpdateView = Summary & {
  machine: string; settings: Settings; revision: string; valid: boolean; readOnly: boolean;
  host: string; latest?: string; releaseId?: string; hostRestriction?: string; pluginRestriction?: string;
  components: Record<string, string>; availableComponents: string[];
  plans: Record<Scope, Plan>; rows: UpdateRow[]; rollback?: string;
};
