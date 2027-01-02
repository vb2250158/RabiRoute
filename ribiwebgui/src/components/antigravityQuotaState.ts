import { ref, shallowRef } from "vue";
import { readWithinDeadline } from "../readWithinDeadline";

type Bucket = { windowMinutes: number; remainingFraction: number; resetsAt: string | null };
type Group = { name: string; buckets: Bucket[] };

export function quotaGroupName(name: string, english: boolean) {
  if (name === "Gemini Models") return "Gemini";
  if (name === "Claude and GPT models") return english ? "Claude and GPT" : "Claude 和 GPT";
  return name;
}

export function quotaFormats(english: boolean) {
  const locale = english ? "en" : "zh-CN";
  return {
    percent: new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 20 }),
    reset: new Intl.DateTimeFormat(locale, {
      month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }),
    full: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "long" }),
  };
}

function validBucket(value: Bucket) {
  return Number.isSafeInteger(value?.windowMinutes) && value.windowMinutes > 0 &&
    Number.isFinite(value.remainingFraction) && value.remainingFraction >= 0 && value.remainingFraction <= 1 &&
    (value.resetsAt === null || typeof value.resetsAt === "string" && Number.isFinite(Date.parse(value.resetsAt)));
}

async function readQuota(signal: AbortSignal, force: boolean): Promise<Group[]> {
  const path = "/api/agent-adapters/antigravityCli/quota";
  const response = await fetch(force ? path + "?refresh=1" : path, { cache: "no-store", signal });
  if (!response.ok) throw new Error("ANTIGRAVITY_QUOTA_UNAVAILABLE");
  const body = await response.json();
  const groups = body?.data?.groups;
  if (body?.code !== 0 || !Array.isArray(groups) || !groups.every((group: Group) =>
    typeof group?.name === "string" && group.name.trim() && Array.isArray(group.buckets) &&
    group.buckets.length && group.buckets.every(validBucket))) throw new Error("ANTIGRAVITY_QUOTA_INVALID");
  return groups;
}

// The service row and CLI details share one read while visible. Never persist account data.
export function createAntigravityQuota() {
  const groups = shallowRef<Group[]>([]);
  const loading = ref(false);
  const failed = ref(false);
  let subscribers = 0;
  let pending: AbortController | undefined;
  let checkedAt = 0;

  async function load(force: boolean) {
    if (pending || !subscribers) return;
    const controller = pending = new AbortController();
    loading.value = true;
    failed.value = false;
    try {
      const current = await readWithinDeadline(controller.signal, 65_000, signal => readQuota(signal, force));
      if (pending !== controller) return;
      groups.value = current;
      checkedAt = Date.now();
    } catch {
      if (pending !== controller) return;
      groups.value = [];
      failed.value = true;
    } finally {
      if (pending === controller) {
        pending = undefined;
        loading.value = false;
      }
    }
  }

  function subscribe() {
    subscribers++;
    if (failed.value || !checkedAt || Date.now() - checkedAt >= 60_000) void load(false);
    return () => {
      if (--subscribers) return;
      pending?.abort();
      pending = undefined;
      checkedAt = 0;
      groups.value = [];
      loading.value = failed.value = false;
    };
  }
  return { groups, loading, failed, subscribe, refresh: () => load(true) };
}

export const antigravityQuota = createAntigravityQuota();
