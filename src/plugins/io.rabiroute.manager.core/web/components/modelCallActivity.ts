import type { InjectionKey, Ref } from 'vue';

export const callHistoryClock: InjectionKey<Readonly<Ref<number>>> = Symbol('call history clock');

export type RunTiming = {
  status: string;
  kind: string;
  startedAt: string;
  executionStartedAt?: string;
  progressStage?: string;
  progressValue?: number;
  progressMax?: number;
  progressUnit?: string;
  queuePosition?: number;
};

export const isActiveCall = (status: string): boolean => status === 'queued' || status === 'running';

export function activeCallSeconds(call: RunTiming, now: number): number | undefined {
  if (!isActiveCall(call.status)) return;
  const media = call.kind === 'image' || call.kind === 'video';
  const start = call.status === 'queued' ? call.startedAt : call.executionStartedAt ?? (media ? undefined : call.startedAt);
  const time = start ? Date.parse(start) : NaN;
  return Number.isFinite(time) ? Math.max(0, Math.floor((now - time) / 1000)) : undefined;
}

export function callStageProgress(call: RunTiming) {
  const { progressValue: value, progressMax: max } = call;
  if (call.status !== 'running' || typeof value !== 'number' || typeof max !== 'number'
    || !Number.isFinite(value) || !Number.isFinite(max) || value < 0 || max <= 0) return;
  return { value: Math.min(value, max), max, percent: Math.min(value / max, 1) * 100 };
}

export function legacyMatches<T extends { source: string; kind: string; status: string; caller: string; model: string;
  provider: string; reference: string; id: string; device: string }>(row: T, filters: URLSearchParams) {
  for (const key of ['source', 'kind', 'status'] as const) {
    if (filters.has(key) && row[key] !== filters.get(key)) return false;
  }
  const search = filters.get('q')?.toLowerCase();
  return isActiveCall(row.status) && (!search ||
    [row.id, row.caller, row.model, row.provider, row.device, row.reference].join(' ').toLowerCase().includes(search));
}
