<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";
import { useI18n } from "../i18n/index";

type QuotaWindow = { remainingPercent: number; durationMinutes: number | null; resetsAt: string | null };
type QuotaBucket = { id: string; name: string | null; windows: QuotaWindow[] };

const props = defineProps<{ source?: "codex" }>();
const { isEnglish } = useI18n();
const label = (zh: string, en: string) => isEnglish.value ? en : zh;
const locale = computed(() => isEnglish.value ? "en" : "zh-CN");
const dateTime = computed(() => new Intl.DateTimeFormat(locale.value, {
  year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short"
}));
const percent = computed(() => new Intl.NumberFormat(locale.value, { style: "percent", maximumFractionDigits: 1 }));
const buckets = ref<QuotaBucket[]>([]);
const loading = ref(false);
const failed = ref(false);
let request: AbortController | undefined;

async function load() {
  if (props.source !== "codex" || request) return;
  const controller = new AbortController();
  request = controller;
  loading.value = true;
  failed.value = false;
  try {
    const response = await fetch("/api/agent/providers/codex/quota", { cache: "no-store", signal: controller.signal });
    const body = await response.json();
    if (!response.ok || body.code !== 0 || !Array.isArray(body.data?.buckets)) throw new Error("CODEX_QUOTA_UNAVAILABLE");
    if (!controller.signal.aborted) buckets.value = body.data.buckets;
  } catch {
    if (!controller.signal.aborted) failed.value = true;
  } finally {
    if (request === controller) {
      loading.value = false;
      request = undefined;
    }
  }
}

function handleToggle(event: Event) {
  if ((event.currentTarget as HTMLDetailsElement).open) void load();
}

function windowName(minutes: number | null): string {
  if (!minutes) return label("额度周期", "Quota window");
  if (minutes % 1440 === 0) return label(`${minutes / 1440} 天`, `${minutes / 1440}d`);
  if (minutes % 60 === 0) return label(`${minutes / 60} 小时`, `${minutes / 60}h`);
  return label(`${minutes} 分钟`, `${minutes}m`);
}

onBeforeUnmount(() => request?.abort());
</script>

<template>
  <details class="model-quota" @toggle="handleToggle">
    <summary>{{ label("额度", "Quota") }}</summary>
    <div class="model-quota-content">
      <p v-if="!source">{{ label("暂无可查询的额度和刷新时间。", "Quota and reset times are unavailable for this service.") }}</p>
      <template v-else>
        <p v-if="loading" role="status">{{ label("正在查询额度…", "Checking quota…") }}</p>
        <div v-else-if="failed" class="d-flex flex-wrap align-center ga-2">
          <p role="status">{{ label("暂时无法读取额度。", "Could not read quota.") }}</p>
          <v-btn variant="text" density="compact" size="small" @click="load">{{ label("重试", "Retry") }}</v-btn>
        </div>
        <p v-else-if="!buckets.length" role="status">{{ label("当前账号暂无可查询的额度。", "No quota is available for this account.") }}</p>
        <template v-else>
          <p class="model-quota-note">{{ label("Codex CLI 当前登录账号", "Signed-in Codex CLI account") }}</p>
          <section v-for="bucket in buckets" :key="bucket.id" class="model-quota-bucket">
            <h3 v-if="buckets.length > 1 || bucket.name">{{ bucket.name || (bucket.id === "codex" ? "Codex" : bucket.id) }}</h3>
            <dl v-for="(window, index) in bucket.windows" :key="index" class="model-quota-window">
              <div><dt>{{ label("周期", "Window") }}</dt><dd>{{ windowName(window.durationMinutes) }}</dd></div>
              <div><dt>{{ label("剩余", "Remaining") }}</dt><dd>{{ percent.format(window.remainingPercent / 100) }}</dd></div>
              <div><dt>{{ label("下次刷新", "Next reset") }}</dt><dd>{{ window.resetsAt ? dateTime.format(new Date(window.resetsAt)) : label("未知", "Unknown") }}</dd></div>
            </dl>
          </section>
        </template>
      </template>
    </div>
  </details>
</template>

<style scoped>
.model-quota summary { width: fit-content; cursor: pointer; font-weight: 600; }
.model-quota-content, .model-quota-bucket { display: grid; gap: 8px; }
.model-quota-content { margin-block-start: 8px; }
.model-quota p, .model-quota h3, .model-quota dl, .model-quota dd { margin: 0; }
.model-quota h3 { font-size: 14px; }
.model-quota-window { display: flex; flex-wrap: wrap; gap: 8px 20px; padding: 8px 10px; background: var(--rr-input); border-radius: 6px; }
.model-quota-window dt, .model-quota-note { font-size: 12px; color: var(--rr-muted-soft); }
.model-quota-window dd { font-weight: 600; font-variant-numeric: tabular-nums; }
</style>
