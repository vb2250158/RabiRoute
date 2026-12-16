<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useI18n } from "../i18n";
import { actions, applyPlan, loadView, noteSummary, ongoing, pinnedUpdates, requestUpdate, scopes, size, summary, total, updateLocation,
  type Plan, type Scope, type Settings, type Summary, type UpdateJob, type UpdateView } from "./client";
import UpdateArt from "./UpdateArt.vue";
import UpdateList from "./UpdateList.vue";
import UpdateDetail from "./UpdateDetail.vue";
import UpdateOptions from "./UpdateOptions.vue";
const RuleEditor = defineAsyncComponent(() => import("./RuleEditor.vue"));
type Panel = "history" | "settings" | "details" | "author" | "review" | "rollback";
const route = useRoute();
const router = useRouter();
const { t, locale } = useI18n();
const view = shallowRef<UpdateView>();
const job = shallowRef<UpdateJob>();
const review = shallowRef<Plan>();
const panel = ref<Panel>();
const working = ref("");
const trouble = ref("");
const selected = ref("");
const notice = ref("");
const lastSeen = ref(Date.now());
const controller = new AbortController();
let timer: number | undefined;
let triedRoute = false;
let active = true;
let polling = false;
const row = computed(() => view.value?.rows.find(item => item.id === selected.value));
const busy = computed(() => ongoing(job.value));
const locked = computed(() => !!working.value || busy.value || !!view.value?.readOnly);
const title = computed(() => panel.value === "details" ? t(row.value?.name || "RabiRoute 宿主") :
  panel.value === "author" ? t("发布者视图 · 兼容规则") : panel.value === "settings" ? t("自动更新") :
  panel.value === "history" ? t("更新记录") : panel.value === "rollback" ? t("恢复上次更新") : t("确认更新"));
const checked = computed(() => {
  const time = view.value?.checked;
  if (!time) return t("尚未检查");
  if (lastSeen.value - time < 60000) return t("刚刚检查");
  return new Date(time).toLocaleString(locale.value, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
});
const progress = computed(() => job.value?.plan.bytes ? Math.min(100, Math.round(job.value.received / job.value.plan.bytes * 100)) : 0);
const newerPins = computed(() => pinnedUpdates(view.value));
const heading = computed(() => {
  if (busy.value) return t(job.value?.phase === "waiting" ? "等待任务结束" : job.value?.phase === "restoring" ? "正在恢复原版" : "正在更新");
  if (working.value === "check") return t("正在检查更新");
  if (!view.value?.valid) return t(view.value?.error ? "暂时无法检查更新" : "检查可用更新");
  if (view.value.count) return t("有 {n} 项更新").replace("{n}", String(view.value.count));
  if (view.value.plans.all.reasons.host) return t("当前没有可用更新");
  if (newerPins.value) return t("已保留固定版本");
  if (view.value.rows.some(r => r.reason && !r.pinned && r.enabled)) return t("当前没有可用更新");
  return t("已是最新兼容版本");
});
const caption = computed(() => {
  const data = view.value;
  if (busy.value) return t(job.value?.message || "");
  if (!data) return "";
  if (data.readOnly) return t("请在本机 RabiRoute 中管理更新");
  if (!data.valid) return t(data.error || "从 GitHub 检查宿主和插件的兼容版本。");
  if (data.plans.all.releaseId) return t("{n} 个插件和 1 个宿主。空闲时将重启一次 RabiRoute。").replace("{n}", String(data.plans.all.changes.length));
  if (data.plans.all.reasons.host) return t(data.plans.all.reasons.host);
  if (data.pluginRestriction) return t(data.pluginRestriction);
  if (data.count) return t("保留当前宿主，插件将在空闲时自动安装并生效。");
  if (newerPins.value) return t("{n} 个已固定的插件有新版。").replace("{n}", String(newerPins.value)) + " " +
    t("如需更新，在「已固定」中打开插件，关闭「固定当前版本」。");
  return t("宿主") + " " + data.host + " · " + data.rows.length + " " + t("个插件") + " · " + t("签名已验证");
});
function open(next: Panel) {
  trouble.value = "";
  notice.value = "";
  panel.value = next;
}
function details(id: string) {
  selected.value = id;
  open("details");
}
function close() {
  panel.value = undefined;
  notice.value = "";
  if (route.query.plugin || route.query.review) void router.replace(updateLocation);
}
function setView(data: UpdateView) {
  if (!active) return;
  view.value = data;
  job.value = data.job;
  lastSeen.value = Date.now();
  noteSummary(data);
  if (!triedRoute) {
    triedRoute = true;
    const id = route.query.plugin;
    if (typeof id === "string" && data.rows.some(item => item.id === id)) details(id);
    const scope = route.query.review as Scope;
    if (!busy.value && data.valid && scopes.includes(scope) && total(data.plans[scope])) {
      review.value = data.plans[scope];
      open("review");
    }
  }
  if (busy.value) schedule();
}
async function perform(name: string, fn: () => Promise<void>) {
  if (working.value || !active) return;
  working.value = name;
  trouble.value = "";
  notice.value = "";
  try { await fn(); }
  catch (error) {
    if (!active) return;
    trouble.value = t((error as Error).message);
    if (["apply", "rollback", "cancel", "pin", "settings"].includes(name)) {
      // Read the accepted receipt after an interrupted request. Never replay a mutation.
      try {
        const data = await loadView(false, controller.signal);
        setView(data);
        if (busy.value) { close(); trouble.value = ""; }
      } catch { schedule(); }
    }
  } finally { working.value = ""; }
}
function load(refresh = false) {
  return perform(refresh ? "check" : "status", async () => {
    const data = await loadView(refresh, controller.signal);
    setView(data);
    if (!refresh && !busy.value && !data.checked && !data.error && !data.readOnly && data.settings.strategy !== "manual") {
      working.value = "check";
      setView(await loadView(true, controller.signal));
    }
  });
}
function schedule(ms = 1600) {
  if (!active) return;
  window.clearTimeout(timer);
  timer = window.setTimeout(poll, ms);
}
async function poll() {
  if (!active || polling) return;
  if (document.hidden || working.value) { schedule(4000); return; }
  polling = true;
  try {
    const latest = await requestUpdate<Summary>("summary", undefined, controller.signal);
    if (!active) return;
    trouble.value = "";
    noteSummary(latest);
    job.value = latest.job;
    if (busy.value) schedule();
    else setView(await loadView(false, controller.signal));
  } catch {
    if (!active) return;
    trouble.value = t(job.value?.plan.releaseId ? "宿主切换中，正在重新连接。也可以从托盘打开更新中心查看结果。" : "连接中断，正在核对原任务进度。");
    schedule(5000);
  } finally { polling = false; }
}
function receive(next: UpdateJob) {
  job.value = next;
  noteSummary({ ...summary.value, job: next });
  close();
  schedule(300);
}
function start(plan: Plan, confirmed = false) {
  if (locked.value || !view.value?.valid || plan.blocked || !total(plan)) return;
  if (!confirmed && plan.attention.length) { review.value = plan; open("review"); return; }
  void perform("apply", async () => receive(await applyPlan(plan, confirmed)));
}
async function individual() {
  if (!row.value) { if (view.value) start(view.value.plans.host); return; }
  const id = row.value.id;
  await perform("preview", async () => {
    const result = await requestUpdate<Plan>("preview", { instanceId: id }, controller.signal);
    if (!total(result)) { notice.value = t(result.blocked || result.reasons[id] || "当前没有可用更新"); return; }
    review.value = result;
    open("review");
  });
}
function cancel() {
  void perform("cancel", async () => {
    await requestUpdate("cancel", { jobId: job.value!.id });
    schedule(200);
  });
}
function pin() {
  const current = row.value;
  if (!current || locked.value) return;
  void perform("pin", async () => setView(await requestUpdate<UpdateView>("pin", {
    instanceId: current.id, revision: view.value!.revision, fixed: !current.pinned
  })));
}
function save(settings: Settings) {
  void perform("settings", async () => {
    const changed = settings.channel !== view.value?.settings.channel;
    setView(await requestUpdate<UpdateView>("settings", settings));
    close();
    if (changed && settings.strategy !== "manual") {
      working.value = "check";
      setView(await loadView(true, controller.signal));
    }
  });
}
function restore() {
  if (!view.value?.rollback || locked.value) return;
  void perform("rollback", async () => receive(await requestUpdate<UpdateJob>("rollback", { jobId: view.value!.rollback })));
}
function onVisible() {
  if (document.hidden) return;
  lastSeen.value = Date.now();
  if (busy.value) schedule(100);
  else if (view.value && !panel.value && !working.value) void load();
}
watch(summary, current => {
  if (!view.value || polling || working.value || !active) return;
  if (current.job?.updated !== job.value?.updated || current.checked !== view.value.checked) schedule(250);
});
onMounted(() => { void load(); document.addEventListener("visibilitychange", onVisible); });
onBeforeUnmount(() => {
  active = false;
  document.removeEventListener("visibilitychange", onVisible);
  window.clearTimeout(timer);
  controller.abort();
});
</script>

<template>
  <div class="update-center">
    <Teleport to="#update-tools">
      <div class="update-tools">
        <v-btn size="small" variant="text" prepend-icon="mdi-history" :disabled="!view" @click="open('history')">{{ t("更新记录") }}</v-btn>
        <v-btn size="small" variant="text" prepend-icon="mdi-cog-outline" :disabled="!view" @click="open('settings')">{{ t("自动更新") }}</v-btn>
        <v-btn size="small" variant="text" icon="mdi-refresh" :aria-label="t('检查更新')" v-rr-tip="t('检查更新')" :disabled="locked" :loading="working === 'check'" @click="load(true)" />
      </div>
    </Teleport>
    <v-alert v-if="trouble && !panel" type="warning" variant="tonal" class="mb-3" role="alert">
      {{ trouble }}
      <v-btn v-if="!busy" variant="text" size="small" @click="load()">{{ t("重新读取") }}</v-btn>
    </v-alert>
    <v-progress-linear v-if="!view && working" indeterminate color="primary" :aria-label="t('正在读取更新信息')" />
    <template v-if="view">
      <header class="update-hero">
        <UpdateArt class="hero-art" />
        <div class="hero-body">
          <div class="meta">
            <span :title="view.machine"><v-icon icon="mdi-monitor" size="16" /> {{ t("这台电脑") }}</span>
            <span>GitHub {{ t(view.settings.channel === 'stable' ? "稳定版" : "预览版") }}</span>
            <time :title="view.checked ? new Date(view.checked).toLocaleString(locale) : undefined">{{ checked }}</time>
          </div>
          <h2 aria-live="polite">{{ heading }}</h2>
          <p>{{ caption }}</p>
          <div v-if="busy && job" class="job">
            <v-progress-linear :indeterminate="job.phase !== 'downloading' || !job.plan.bytes" :model-value="progress" rounded color="primary" height="6" :aria-label="t('安装进度')" />
            <small v-if="job.phase === 'downloading' && job.plan.bytes">{{ size(job.received) }} / {{ size(job.plan.bytes) }}</small>
            <v-btn v-if="['downloading', 'waiting'].includes(job.phase)" variant="text" size="small" :disabled="!!working" @click="cancel">{{ t("取消更新") }}</v-btn>
          </div>
          <div v-else-if="view.valid && (view.count || total(view.plans.plugins) || total(view.plans.host))" class="actions">
            <v-btn v-for="scope in scopes" :key="scope" :variant="scope === 'all' ? 'flat' : 'outlined'"
              :prepend-icon="scope === 'all' ? 'mdi-cloud-download-outline' : undefined"
              :disabled="locked || !total(view.plans[scope]) || !!view.plans[scope].blocked"
              :title="view.plans[scope].blocked || (total(view.plans[scope]) ? size(view.plans[scope].bytes) : t('当前没有可用更新'))"
              @click="start(view.plans[scope])">
              {{ t(actions[scope]) }} <b v-if="scope === 'plugins' && total(view.plans.plugins)">{{ total(view.plans.plugins) }}</b>
            </v-btn>
          </div>
          <div v-else-if="!view.readOnly" class="actions">
            <v-btn variant="flat" prepend-icon="mdi-refresh" :disabled="locked" :loading="working === 'check'" @click="load(true)">{{ t("检查更新") }}</v-btn>
            <v-btn variant="outlined" prepend-icon="mdi-cog-outline" @click="open('settings')">{{ t("自动更新") }}</v-btn>
          </div>
        </div>
      </header>
      <div v-if="job && !busy" class="last-job" :class="{ attention: job.failures.length }" role="status">
        <span><v-icon :icon="job.phase === 'done' ? 'mdi-check-circle-outline' : 'mdi-history'" size="17" /> {{ t(job.message) }}</span>
        <v-btn variant="text" size="small" @click="open('history')">{{ t("查看记录") }}</v-btn>
      </div>
      <UpdateList :view="view" @open="details" />
      <v-dialog :model-value="!!panel" :max-width="panel === 'author' ? 640 : 580" scrollable
        :persistent="!!working" aria-labelledby="update-dialog-heading" @update:model-value="!$event && close()">
        <v-card v-if="panel" class="uc-dialog" rounded="xl">
          <v-card-title>
            <h2 id="update-dialog-heading">{{ title }}</h2>
            <v-btn icon="mdi-close" variant="text" size="small" :aria-label="t('关闭')" :disabled="!!working" @click="close" />
          </v-card-title>
          <v-alert v-if="trouble || notice" variant="tonal" :type="trouble ? 'warning' : 'info'" class="mx-5 my-2" role="status">{{ trouble || notice }}</v-alert>
          <UpdateDetail v-if="panel === 'details'" :view="view" :row="row" :disabled="locked" :pending="!!working"
            @close="close" @pin="pin" @author="open('author')" @update="individual" />
          <RuleEditor v-else-if="panel === 'author' && row" :row="row" :view="view" @back="open('details')" />
          <UpdateOptions v-else-if="panel !== 'author'" :key="panel" :view="view" :mode="panel" :review="review"
            :disabled="locked" :working="!!working" @close="close" @review="start($event, true)" @save="save" @rollback="open('rollback')" @restore="restore" />
        </v-card>
      </v-dialog>
    </template>
  </div>
</template>

<style scoped src="./center.css"></style>
