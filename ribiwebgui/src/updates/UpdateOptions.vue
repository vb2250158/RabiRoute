<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from "vue";
import { useI18n } from "../i18n";
import { actions, requestUpdate, size, type Plan, type Settings, type UpdateView, type UpdateJob, type Phase } from "./client";
const props = defineProps<{
  mode: "settings" | "review" | "history" | "rollback"; view: UpdateView; review?: Plan; disabled: boolean; working: boolean
}>();
const emit = defineEmits<{ close: []; review: [plan: Plan]; save: [settings: Settings]; rollback: []; restore: [] }>();
const { t, locale } = useI18n();
const draft = ref<Settings>({ ...props.view.settings });
const strategies = [
  ["manual", "手动检查", "只在点击检查时访问 GitHub。"],
  ["notify", "自动检查，仅提醒", "有新版本时，首页和侧栏会显示数量。"],
  ["plugins", "自动更新兼容插件", "保留宿主，选择每个插件可用的最新版本。"],
  ["all", "自动更新全部", "空闲时安装兼容组合，必要时重启 RabiRoute。"]
];
const channels = computed(() => [
  { title: "GitHub · " + t("稳定版"), value: "stable" },
  { title: "GitHub · " + t("预览版"), value: "main" }
]);
const phases: Record<Phase, string> = {
  downloading: "下载中", waiting: "等待空闲", applying: "正在安装", checking: "正在验证", restoring: "正在恢复",
  done: "已完成", partial: "部分完成", restored: "已自动恢复", failed: "未完成", cancelled: "已取消"
};
const jobs = shallowRef<UpdateJob[]>();
const error = ref("");
const controller = new AbortController();
const plan = computed(() => props.mode === "rollback" ? props.view.job?.plan : props.review);
onMounted(async () => {
  if (props.mode !== "history") return;
  try { jobs.value = (await requestUpdate<{ jobs: UpdateJob[] }>("history", undefined, controller.signal)).jobs; }
  catch (e) { if (!controller.signal.aborted) error.value = (e as Error).message; }
});
onBeforeUnmount(() => controller.abort());
</script>
<template>
  <v-card-text class="options">
    <template v-if="mode === 'settings'">
      <v-autocomplete v-model="draft.channel" variant="outlined" density="compact" class="mt-2" hide-details :items="channels" :label="t('发布渠道')" :disabled="disabled" />
      <p class="hint">{{ t(draft.channel === "stable" ? "只接收经过签名的正式版。" : "只接收从主分支通过验证的签名预览包。首批预览包发布后可用。") }}</p>
      <v-radio-group v-model="draft.strategy" hide-details :disabled="disabled" color="primary">
        <v-radio v-for="[value, name, help] in strategies" :key="value" :value="value">
          <template #label><span><strong>{{ t(name) }}</strong><small>{{ t(help) }}</small></span></template>
        </v-radio>
      </v-radio-group>
      <p class="policy"><v-icon icon="mdi-shield-check-outline" size="18" /> {{ t("自动检查间隔为 6 小时。固定版本会保留，补装依赖和新增权限需要你确认。") }}</p>
    </template>
    <template v-else-if="mode === 'history'">
      <p v-if="error" role="alert">{{ t(error) }}</p>
      <v-progress-linear v-else-if="!jobs" color="primary" indeterminate />
      <p v-else-if="!jobs.length">{{ t("还没有更新记录") }}</p>
      <article v-for="job in jobs" :key="job.id">
        <div class="line"><strong>{{ t(job.rollbackOf ? "恢复上次更新" : actions[job.plan.scope]) }}</strong><b>{{ t(phases[job.phase]) }}</b></div>
        <small>{{ new Date(job.created).toLocaleString(locale) }} · {{ t(job.automatic ? "自动" : "手动") }}</small>
        <p>{{ t(job.message) }}</p>
        <details v-if="job.plan.releaseId || job.plan.changes.length">
          <summary>{{ t("版本详情") }}</summary>
          <div v-if="job.plan.releaseId" class="line"><span>{{ t("宿主") }}</span><span>{{ job.previousHost }} → {{ job.plan.host }}</span></div>
          <div v-for="c in job.plan.changes" :key="c.instanceId" class="line">
            <span>{{ t(c.name) }}</span>
            <span>{{ c.from || t("未安装") }} → {{ t(c.to) }} · {{ t(job.applied.includes(c.instanceId) ? "已生效" : job.reverted.includes(c.instanceId) ? "已恢复" : "未应用") }}</span>
          </div>
        </details>
        <p v-for="(reason, i) in job.failures" :key="i" class="issue">{{ t(reason) }}</p>
        <v-btn v-if="view.rollback === job.id" variant="tonal" size="small" prepend-icon="mdi-undo" class="mt-3" :disabled="disabled" @click="emit('rollback')">{{ t("恢复上次更新") }}</v-btn>
      </article>
    </template>
    <template v-else-if="plan">
      <p v-if="mode === 'rollback'">{{ t("将恢复下面的版本，保留你的设置和数据。") }}</p>
      <template v-else>
        <p>{{ t(actions[plan.scope]) }} · {{ size(plan.bytes) }}</p>
        <ul v-if="plan.attention.length" class="policy"><li v-for="line in plan.attention" :key="line">{{ t(line) }}</li></ul>
        <details v-if="plan.localBuilds?.length" class="local-builds">
          <summary>{{ t("核对本地包") }} · {{ plan.localBuilds.length }}</summary>
          <div v-for="id in plan.localBuilds" :key="id" class="line">
            <strong>{{ t(view.rows.find(row => row.id === id)?.name || id) }}</strong><small>{{ id }}</small>
          </div>
        </details>
      </template>
      <div v-if="plan.releaseId" class="line">
        <strong>{{ t("宿主") }}</strong>
        <span>{{ view.host }} → {{ mode === "rollback" ? view.job?.previousHost : plan.host }}</span>
      </div>
      <div v-for="c in plan.changes" :key="c.instanceId" class="line">
        <strong>{{ t(c.name) }}</strong>
        <span>{{ mode === "rollback" ? c.to + " → " + (c.from || t("未安装")) : (c.from || t("未安装")) + " → " + c.to }}</span>
      </div>
      <p class="hint">{{ t(plan.releaseId ? "空闲时重启 RabiRoute" : "插件将在空闲时生效") }}</p>
    </template>
  </v-card-text>
  <v-card-actions>
    <v-spacer />
    <v-btn variant="text" :disabled="working" @click="emit('close')">{{ t(mode === "history" ? "关闭" : "取消") }}</v-btn>
    <v-btn v-if="mode === 'settings'" variant="flat" color="primary" :disabled="disabled" :loading="working" @click="emit('save', draft)">{{ t("保存") }}</v-btn>
    <v-btn v-if="mode === 'review' && review" variant="flat" color="primary" :disabled="disabled" :loading="working" @click="emit('review', review)">{{ t("确认安装") }}</v-btn>
    <v-btn v-if="mode === 'rollback'" variant="flat" color="primary" :disabled="disabled" :loading="working" @click="emit('restore')">{{ t("确认恢复") }}</v-btn>
  </v-card-actions>
</template>

<style scoped>
.options { font-size: .89rem; line-height: 1.65; overflow-wrap: anywhere; }
.options strong { color: var(--rr-heading); }
.options b, .options summary { color: var(--rr-accent-text); }
.options summary { cursor: pointer; }
.options small, .hint { display: block; font-size: .81rem; color: var(--rr-muted); }
.options :deep(.v-radio) { padding-block: 8px; }
.options :deep(.v-label) { opacity: 1; font-size: .9rem; }
.policy { margin-top: 14px; padding: 12px 15px; background: var(--rr-accent-surface); color: var(--rr-accent-text); border-radius: 12px; }
ul.policy { padding-inline-start: 30px; }
.hint { margin: 10px 0; }
.options article { padding: 12px 0; }
.options article + article { border-top: 1px solid var(--rr-border-soft); }
.options article p { margin-top: 6px; }
.line { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; padding: 5px 0; gap: 4px 14px; font-variant-numeric: tabular-nums; }
.issue { color: var(--rr-warning-text); }
</style>
