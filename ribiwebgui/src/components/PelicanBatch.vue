<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { useDisplayTime } from "../displayClock";
import { readWithinDeadline } from "../readWithinDeadline";
import { previewAccessDenied } from "../readPreviewCache";
import { useI18n } from "../i18n/index";
import type { DesktopAccountView } from "./codexDesktopAccount";
import CodexDesktopAction from "./CodexDesktopAction.vue";
import CodexDesktopNotice from "./CodexDesktopNotice.vue";
import { accountStatus, codexProxyMessage, codexRemainingPercent, type QuotaAccount } from "./modelQuotaPresentation";
import { requestApiModel } from "./apiModelCatalog";
import { pelicanLoginAccount, pelicanPrompt, pelicanTargets } from "./pelicanTest";
import { comparePelicanDuration, usePelicanJob } from "./pelicanJob";
import { confirmDialog } from "./ui/confirmDialog";
import { syncPelicanHistory, clearPelicanHistory, type PelicanRecord, type PelicanResult as Result } from "./pelicanHistory";
import CodexPlan from "./CodexPlan.vue";
import CodexQuotaSummary from "./CodexQuotaSummary.vue";
import QuotaAccountNote from "./QuotaAccountNote.vue";

const props = defineProps<{ accounts: QuotaAccount[]; desktop?: DesktopAccountView; quotaLoading: boolean; disabled?: boolean }>();
const emit = defineEmits<{ switch: [account: QuotaAccount]; signin: [id: string]; refreshDesktop: []; refreshQuota: [] }>();
const { isEnglish } = useI18n();
const t = (zh: string, en: string) => isEnglish.value ? en : zh;
const byId = computed(() => new Map(props.accounts.flatMap(a => a.id ? [[a.id, a] as const] : [])));
const quotas = computed(() => new Map(Array.from(byId.value, ([id, a]) => [id, codexRemainingPercent(a)] as const)));
const names = computed(() => new Map(Array.from(byId.value, ([id, a]) => [id, a.username || "#" + a.number])));
const history = shallowRef(new Map<string, PelicanRecord>());
const historyWarning = ref("");
const clearing = ref(false);
const reviewing = shallowRef<PelicanRecord>();
const showBatch = ref(false);
const title = computed(() => t("批量鹈鹕测试", "Batch pelican test"));
const open = ref(false);
const selection = shallowRef<AbortController>();
const loading = computed(() => !!selection.value);
const failed = ref("");
const modelAccessLost = ref(false);
const model = ref("");
const effort = ref("medium");
const levels = computed(() => [
  { title:t("低","Low"), value:"low" }, { title:t("中","Medium"), value:"medium" },
  { title:t("高","High"), value:"high" }, { title:t("极高","Extra high"), value:"xhigh" }
]);
const targets = shallowRef(new Map<string, Map<string, string>>());
const candidates = shallowRef(new Map<string, Map<string, string>>());
const succeeded = ref(new Set<string>());
const selected = ref<string[]>([]);
const choices = computed(() => props.accounts.flatMap(a => {
  if (!a.id) return [];
  const state = accountStatus(a, true);
  const listed = targets.value.get(model.value)?.get(a.id);
  const service = listed ?? candidates.value.get(model.value)?.get(a.id);
  const verified = !!service && (succeeded.value.has(service) || !!a.confirmedModels?.includes(model.value));
  const trial = !listed && !verified && !!service;
  const reason = state === "auth" ? t("需登录", "Sign in") : state === "empty" ? t("已用完", "Empty")
    : !service ? t("不可调用", "Unavailable") : trial ? t("未列出 · 可试用", "Unlisted · Try") :
      verified ? t("已实测","Verified") : "";
  return [{ last:history.value.get(a.id), id:a.id, name:a.username || "#" + a.number, service, reason, trial, verified,
    proxy:codexProxyMessage(a.quotaIssue, t), disabled:!service || state === "auth" || state === "empty" }];
}).sort((a, b) => comparePelicanDuration(a.last, b.last, quotas.value)));
const enabled = computed(() => choices.value.filter(a => !a.disabled));
const picked = computed(() => enabled.value.filter(a => selected.value.includes(a.id)));
function toolStatus(state:string) {
  return state === 'completed' ? t('已完成','Completed') : state === 'started' ? t('调用中','Calling')
    : state === 'failed' ? t('未完成','Incomplete') : t('已报告','Reported');
}
const { job, rows, running, syncing, warning, cacheError, unseen, saved, stopping, retrySupported, retryTransient, sync, stop, markViewed } =
  usePelicanJob(names, t, reason, onFrame, quotas);
const entry = computed(() => running.value ? t("查看正在进行的测试", "View running test")
  : unseen.value ? t("查看测试结果", "View test results") : title.value);
const currentService = ref("");
const results = computed(() => reviewing.value ? [reviewing.value] : showBatch.value
  ? rows.value.filter(r => byId.value.has(r.account)) : []);
const pending = computed(() => loading.value || syncing.value);
const canReview = computed(() => open.value && !showBatch.value && !pending.value && !warning.value && !modelAccessLost.value);
const canClear = computed(() => canReview.value && !failed.value && !running.value && !reviewing.value && !props.disabled);
const result = computed(() => results.value.find(r => r.service === currentService.value) ?? results.value[0]);
const resultModel = computed(() => reviewing.value?.model ?? job.value?.model);
const resultEffort = computed(() => reviewing.value?.effort ?? job.value?.reasoningEffort);
const done = computed(() => results.value.filter(r => r.html).length);
const preferenceKey = "rabiroute.codex.pelican.settings.v1";
const unavailableModel = ref("");
function chooseModel(next:string | null) {
  if (!next || next === model.value || !targets.value.has(next)) return;
  model.value = next;
  selected.value = picked.value.filter(a=>!a.trial).map(account => account.id);
  remember();
}
function remember(nextModel = model.value, nextEffort = effort.value) {
  if (!nextModel || !levels.value.some(level => level.value === nextEffort)) return;
  try {
    localStorage.setItem(preferenceKey, JSON.stringify({model:nextModel, effort:nextEffort}));
    unavailableModel.value = "";
  } catch { cacheError.value = true; }
}
// Keep the selection closed until both the current job and callable models are known.
// Cancelling this read must never stop or replay a batch.
function beginSelection() {
  selection.value?.abort();
  selection.value = new AbortController();
  failed.value = "";
  modelAccessLost.value = false;
  selected.value = [];
  targets.value = new Map();
  candidates.value = new Map();
  return selection.value;
}
function cancelSelection() {
  selection.value?.abort();
  selection.value = undefined;
}
async function refresh() {
  if (!open.value || warning.value || syncing.value || running.value) return;
  const read = beginSelection();
  try {
    const data = await readWithinDeadline(read.signal, 30_000, signal =>
      requestApiModel<{ services: Parameters<typeof pelicanTargets>[1] }>(
        "/api/model-services/shared?kind=llm", { cache: "no-store", signal }));
    if (read.signal.aborted) return;
    const missing = new Map<string, Map<string,string>>();
    const catalog = await pelicanTargets(props.accounts.flatMap(a => a.id ? [a.id] : []), data.services, missing);
    if (read.signal.aborted) return;
    candidates.value = missing;
    if (!catalog.size) throw Error();
    targets.value = catalog;
    let preferred = model.value;
    try {
      const saved = JSON.parse(localStorage.getItem(preferenceKey) || 'null');
      if (typeof saved?.model === 'string') preferred = saved.model;
      if (levels.value.some(level => level.value === saved?.effort)) effort.value = saved.effort;
    } catch { cacheError.value = true; }
    unavailableModel.value = catalog.has(preferred) ? "" : preferred;
    model.value = catalog.has(preferred) ? preferred : [...catalog].sort(([a,x],[b,y]) => y.size - x.size || b.localeCompare(a))[0]![0];
  } catch (cause) {
    if (read.signal.aborted) return;
    const status = (cause as { status?: number } | null)?.status;
    modelAccessLost.value = previewAccessDenied(status) || status === 409 ||
      (cause instanceof Error && /ACCESS_DENIED|SHARING_DISABLED|CONNECTION_CHANGED/.test(cause.message));
    failed.value = modelAccessLost.value ? t("无法访问模型列表，请检查连接和权限。", "Check your connection and access to the model list.") :
      codexProxyMessage(cause instanceof Error ? cause.message : "", t) ||
      t("没有读到可用的 Codex 模型","No callable Codex models found");
  }
  finally { if (selection.value === read) selection.value = undefined; }
}
const pinned = ref(false);
const grid = ref(true);
const resultsTop = ref<HTMLElement>();
function changeView(tiles:boolean, row?:Result) {
  if (row) selectRow(row);
  grid.value = tiles;
  void nextTick(() => {
    const panel = resultsTop.value;
    if (!panel) return;
    panel.scrollIntoView({block:'nearest'});
    panel.parentElement?.querySelector<HTMLElement>(tiles ? '.tile[aria-current="true"] .tile-details' : '.queue button[aria-pressed="true"]')?.focus();
  });
}
const quarterSecond = () => 250;
const now = useDisplayTime(() => open.value && running.value ? quarterSecond : undefined);
const source = ref<HTMLElement>();
const finished = computed(() => results.value.filter(r => r.end !== undefined).length);
const errors = computed(() => results.value.filter(r => r.phase === 'error').length);
const stopped = computed(() => results.value.filter(r => r.phase === 'stopped').length);
const elapsed = (r: Result) => Math.max(0, ((r.end ?? now.value.getTime()) - r.start) / 1000).toFixed(1) + ' s';
function status(r: Result) {
  if (r.attempt !== 2) return phaseLabel(r);
  return r.end === undefined ? t("正在重试", "Retrying") : t("已重试", "Retried") + " · " + phaseLabel(r);
}
function statusColor(r: Result) {
  if (r.phase === "retry-wait") return "text-warning";
  if (r.phase === "error") return "text-error";
  if (r.html) return "text-success";
  if (r.attempt === 2 && r.end === undefined) return "text-primary";
}
function phaseLabel(r: Result) {
  switch (r.phase) {
    case "sending": return t("正在提交","Submitting");
    case "waiting": return t("等待首字","Waiting for output");
    case "retry-wait": return t("等待自动重试", "Waiting to retry");
    case "output": return r.tools?.some(tool => tool.state === 'started') ? t("工具调用中","Calling tool") : r.text ? t("正在输出","Streaming") : t("等待正文","Waiting for text");
    case "ready": return t("可预览","Ready");
    case "css": return t("CSS 动画","CSS animation");
    case "recovered": return t("已恢复预览","Recovered preview");
    case "stopped": return t("已停止等待","Stopped waiting");
    default: return r.reason || t("请求失败","Failed");
  }
}
function reason(code:string) {
  const proxy = codexProxyMessage(code, t);
  if (proxy) return proxy;
  if (/RATE_LIMIT|QUOTA|429/.test(code)) return t("额度不足或请求受限","Quota or rate limit");
  if (/SIGNIN|LOGIN|401/.test(code)) return t("需要重新登录","Sign in again");
  if (/UNAVAILABLE/.test(code)) return t("模型不可用，请刷新账号","Model unavailable. Refresh accounts.");
  if (/TIMEOUT/.test(code)) return t("等待超过 10 分钟，已超时","Timed out after 10 minutes");
  if (/INCOMPLETE/.test(code)) return t("输出中断，未收到完整结果","Output ended early");
  if (/ACCESS_DENIED|SHARING_DISABLED/.test(code)) return t("没有此模型的调用权限","Model access denied");
  if (/CONNECTION_CHANGED/.test(code)) return t("模型连接已变化，请重新选择","Model connection changed");
  if (/HTTP_[0-9]+/.test(code)) return t("上游服务返回错误 ","Provider returned ") + code.split('_').pop();
  if (/OPERATION_FAILED/.test(code)) return t("模型调用失败，服务未返回具体原因","Model request failed without a specific reason");
  if (/OUTPUT_LIMIT/.test(code)) return t("输出超过长度限制","Output limit reached");
  return t("生成失败","Generation failed") + (code ? " · " + code.replace(/^MODEL_SERVICE_/,'') : "");
}
function selectRow(row:Result) { pinned.value = true; currentService.value = row.service; }
function onFrame(row:Result, complete:boolean) {
  if (complete) succeeded.value.add(row.service);
  if (!row.end && row === result.value && source.value) {
    const el = source.value;
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 36)
      void nextTick(() => { el.scrollTop = el.scrollHeight; });
  }
  if (row.html && done.value === 1 && !pinned.value) currentService.value = row.service;
}
const timestamp = (time:number) => new Date(time).toLocaleString(isEnglish.value ? "en" : "zh-CN", {
  month:"short", day:"numeric", hour:"2-digit", minute:"2-digit",
});
function resetView() {
  pinned.value = false;
  grid.value = true;
  currentService.value = "";
  reviewing.value = undefined;
}
let historyRevision = 0;
async function refreshHistory() {
  const revision = ++historyRevision;
  const roster = names.value;
  if (!roster.size) { history.value = new Map(); return; }
  let incomplete = false;
  const cached = await syncPelicanHistory(roster, issue => {
    if (issue === "browser") cacheError.value = true;
    else incomplete = true;
  });
  if (revision !== historyRevision) return;
  history.value = cached;
  historyWarning.value = incomplete ? t("测试记录未能与本机同步。请稍后重新打开。","Test history could not sync with this computer. Reopen to retry.") : "";
}
async function selectAccounts() {
  if (!open.value || warning.value || syncing.value || running.value) return;
  resetView();
  showBatch.value = false;
  await Promise.all([refreshHistory(), refresh()]);
}
function viewHistory(record?: PelicanRecord) {
  if (!record || !canReview.value || !byId.value.has(record.account)) return;
  reviewing.value = record;
  changeView(false, record);
}
function backToList() {
  if (reviewing.value) resetView();
  else void selectAccounts();
}
async function clearLast() {
  if (clearing.value || !canClear.value) return;
  const ids = [...history.value.keys()].filter(id => names.value.has(id));
  if (!ids.length) return;
  if (!await confirmDialog({
    title:t("清除测试缓存？", "Clear test history?"),
    message:t("这会清除当前浏览器和本机服务上这些账号的鹈鹕测试结果。账号和备注会保留。",
      "This clears these accounts’ pelican test results in this browser and on this computer. Accounts and notes are kept."),
    tone:"danger", confirmText:t("清除缓存", "Clear cache"),
  })) return;
  if (!canClear.value || clearing.value || ids.some(id => !names.value.has(id))) return;
  clearing.value = true;
  ++historyRevision;
  try {
    await clearPelicanHistory(ids);
    history.value = new Map([...history.value].filter(([id]) => !ids.includes(id)));
    historyWarning.value = "";
  } catch {
    historyWarning.value = t("未确认清除测试记录，请重新打开后核对。","Could not confirm clearing test history. Reopen to check.");
  } finally { clearing.value = false; }
}
async function show() {
  if (open.value && loading.value) return;
  const read = beginSelection();
  resetView();
  showBatch.value = false;
  open.value = true;
  try {
    await sync();
    if (read.signal.aborted) return;
    showBatch.value = unseen.value;
    if (!showBatch.value) void selectAccounts();
  } finally {
    if (selection.value === read) selection.value = undefined;
  }
}
watch(open, visible => { if (!visible) cancelSelection(); }, { flush:"sync" });
async function run() {
  if (clearing.value || running.value || syncing.value || loading.value || warning.value || !picked.value.length) return;
  remember();
  resetView();
  showBatch.value = true;
  await sync({
    ids:picked.value.map(a => a.service!),
    trials:picked.value.filter(a => candidates.value.get(model.value)?.has(a.id)).map(a => a.service!),
    model:model.value, reasoningEffort:effort.value,
  });
  if (warning.value && !unseen.value) showBatch.value = false;
}

// A background completion must remain the next destination until the finished view was visible.
function acknowledge() {
  const id = saved.value;
  if (!id || !open.value || !showBatch.value || syncing.value || document.hidden || !resultsTop.value) return;
  markViewed(id);
}
watch([open, saved, showBatch, resultsTop, syncing], () => {
  if (open.value && showBatch.value && saved.value && saved.value === job.value?.id && !results.value.length && !syncing.value && !warning.value) {
    void selectAccounts();
  } else acknowledge();
}, { flush:"post" });
watch(() => [...names.value.keys()].sort().join(","), () => {
  if (reviewing.value && !names.value.has(reviewing.value.account)) resetView();
  void refreshHistory();
}, { immediate:true });
watch(saved, id => { if (id) void refreshHistory(); });
onMounted(() => {
  document.addEventListener("visibilitychange", acknowledge);
  void sync();
});
onBeforeUnmount(() => {
  cancelSelection();
  document.removeEventListener("visibilitychange", acknowledge);
});
</script>

<template>
  <v-btn color="primary" :disabled="disabled" :prepend-icon="running ? 'mdi-progress-clock' : unseen ? 'mdi-view-grid-outline' : 'mdi-play-outline'" @click="show">{{ entry }}</v-btn>
  <v-dialog v-model="open" :max-width="results.length && grid ? 1380 : 1000" scrollable :aria-label="title">
    <v-card class="batch-panel" :title="title">
      <v-card-text>
        <p class="prompt">{{ pelicanPrompt }}</p>
        <div v-if="warning" role="alert" class="text-warning">{{ warning }}
          <v-btn variant="text" @click="show">{{ t("重试","Retry") }}</v-btn>
        </div>
        <p v-if="cacheError" class="text-warning">{{ t("无法读写本地缓存，请检查浏览器存储空间。","Cache unavailable. Check browser storage.") }}</p>
        <p v-if="historyWarning" role="status" class="text-warning">{{ historyWarning }}</p>
        <template v-if="pending || (!results.length && (showBatch || failed || warning))">
          <v-progress-linear v-if="pending" indeterminate color="primary" />
          <div v-if="showBatch && !pending && !warning" role="status">
            {{ t("没有可显示的测试结果。","No test results are available to display.") }}
            <v-btn variant="text" @click="show">{{ t("重新检查","Check again") }}</v-btn>
          </div>
          <div v-if="failed && !warning" role="alert">{{ failed }}
            <v-btn variant="text" @click="refresh">{{ t("重试","Retry") }}</v-btn>
          </div>
          <div v-if="!showBatch && !reviewing" class="choices batch-preview" :aria-busy="pending">
            <div v-for="[id, name] in names" :key="id" class="line">
              <strong>{{ name }}</strong>
              <CodexPlan :account="byId.get(id)" />
              <CodexQuotaSummary :account="byId.get(id)" />
              <v-btn v-if="canReview && history.has(id)" size="small" variant="text"
                :aria-label="t('查看上次结果','View last result') + ' · ' + name"
                @click="viewHistory(history.get(id))">{{ t("查看上次结果","View last result") }}</v-btn>
            </div>
          </div>
        </template>
        <template v-else-if="open && !results.length">
          <div class="settings">
          <v-autocomplete :model-value="model" :items="[...targets.keys()]" :label="t('测试模型','Test model')" variant="outlined"
            density="compact" hide-details @update:model-value="chooseModel" />
          <v-autocomplete v-model="effort" :items="levels" :label="t('思考强度','Reasoning effort')" variant="outlined" density="compact" hide-details @update:model-value="remember(model, $event)" />
          </div>
          <p v-if="unavailableModel" class="hint">{{ t("上次模型暂不可用","Previous model unavailable") }} · {{ unavailableModel }} → {{ model }}</p>
          <div class="tools">
            <v-btn variant="text" color="primary" @click="selected = enabled.filter(a=>!a.trial || selected.includes(a.id)).map(a => a.id)">{{ t("全选可用账号","Select available") }}</v-btn>
            <v-btn variant="text" @click="selected = []">{{ t("清空","Clear") }}</v-btn>
            <v-checkbox v-if="retrySupported" v-model="retryTransient" density="compact" color="primary" hide-details class="flex-grow-0"
              :label="t('连接或输出中断时自动重试 1 次（可能额外消耗额度）', 'Retry once if the connection or output drops (may use extra quota)')" />
            <span>{{ t("已选","Selected") }} {{ picked.length }} / {{ choices.length }}</span>
          </div>
          <p v-if="enabled.some(a=>a.trial)" class="hint mb-2">{{ t("全选会跳过未列出此模型的账号。可单独勾选试用，成功后会记住。","Select all skips unlisted accounts. Check them individually to try. Successful calls are remembered.") }}</p>
          <div class="choices">
            <div v-for="a in choices" :key="a.id" class="choice" :class="{ unavailable:a.disabled, chosen:!a.disabled && selected.includes(a.id) }">
              <div class="pick">
                <v-checkbox-btn v-model="selected" :value="a.id" :disabled="a.disabled" :aria-label="a.name" color="primary" />
              </div>
              <div class="choice-account">
                <QuotaAccountNote :account-id="a.id" :account="byId.get(a.id)" :name="a.name">
                  <template #actions>
                    <CodexDesktopAction login :desktop="desktop" :account="byId.get(a.id)" @switch="emit('switch', $event)" />
                  </template>
                </QuotaAccountNote>
                <div class="line">
                  <CodexQuotaSummary :account="byId.get(a.id)" />
                  <span v-if="a.proxy" class="text-warning text-caption">{{ a.proxy }}</span>
                  <small v-if="a.reason" :class="{'text-success':a.verified && !a.disabled,'text-warning':a.trial && !a.disabled}">{{ a.reason }}</small>
                </div>
              </div>
              <button v-if="a.last" type="button" class="last-result" :aria-label="t('查看上次结果','View last result') + ' · ' + a.name"
                @click="viewHistory(a.last)">
                <span class="last-info">
                  <span>{{ t("上次测试","Last test") }} · {{ timestamp(a.last.end!) }}</span>
                  <span>{{ a.last.model }} · {{ levels.find(l => l.value === a.last?.effort)?.title }}</span>
                  <span><b :class="{'text-success':a.last.html,'text-error':a.last.phase==='error'}">{{ status(a.last) }}</b> · {{ elapsed(a.last) }} ↗</span>
                </span>
                <span v-if="a.last.html" class="last-preview">
                  <iframe :sandbox="a.last.phase === 'css' ? '' : 'allow-scripts'" :class="{ 'css-scene': a.last.phase === 'css' }"
                    tabindex="-1" loading="lazy" referrerpolicy="no-referrer" :srcdoc="a.last.html" :title="a.name" />
                </span>
              </button>
              <span v-else class="last-result empty">{{ t("未测试","Not tested") }}</span>
            </div>
          </div>
          <p class="hint">{{ retrySupported && retryTransient
            ? t("每个勾选的账号最多发起两次请求。测试开始后可以关闭页面。","Each checked account can make up to two requests. You can close the page after starting.")
            : t("每个勾选的账号消耗一次请求额度。测试开始后可以关闭页面。","Each checked account uses one request. You can close the page after starting.") }}</p>
        </template>
        <template v-else-if="results.length">
          <div ref="resultsTop" class="summary" aria-live="polite">
            <div class="view-switch" role="group" :aria-label="t('结果视图','Result layout')">
              <v-btn size="small" :variant="grid ? 'tonal' : 'text'" color="primary" :aria-pressed="grid" @click="changeView(true)">{{ t("网格","Grid") }}</v-btn>
              <v-btn size="small" :variant="!grid ? 'tonal' : 'text'" color="primary" :aria-pressed="!grid" @click="changeView(false)">{{ t("详情","Details") }}</v-btn>
            </div>
            <span>{{ resultModel }} · {{ t("思考强度","Reasoning effort") }} {{ levels.find(l => l.value === resultEffort)?.title }}</span>
            <v-btn v-if="!running" size="small" color="primary" variant="text" prepend-icon="mdi-refresh"
              :loading="quotaLoading" :disabled="desktop?.busy" @click="emit('refreshQuota')">{{ t("刷新额度","Refresh quota") }}</v-btn>
            <strong>{{ t("已结束","Finished") }} {{ finished }} / {{ results.length }}</strong>
            <span v-if="running">{{ t("生成中","Running") }} {{ results.length - finished }}</span>
            <span class="text-success">{{ t("可预览","Ready") }} {{ done }}</span>
            <span v-if="errors" class="text-error">{{ t("失败","Failed") }} {{ errors }}</span>
            <span v-if="stopped">{{ t("已停止","Stopped") }} {{ stopped }}</span>
          </div>
          <v-progress-linear class="mb-4" :model-value="100 * finished / results.length" color="secondary" rounded height="5" />
          <div v-if="grid" class="result-grid">
            <article v-for="r in results" :key="r.service" class="tile" :aria-current="r === result">
              <div class="line tile-head">
                <strong :title="r.name">{{ r.name }}</strong><CodexPlan :account="byId.get(r.account)" />
                <div class="line tile-quota"><CodexQuotaSummary :account="byId.get(r.account)" /><time>{{ elapsed(r) }}</time></div>
              </div>
              <div class="tile-media">
                <iframe v-if="r.html" :sandbox="r.phase === 'css' ? '' : 'allow-scripts'" :class="{ 'css-scene': r.phase === 'css' }" tabindex="-1" loading="lazy"
                  referrerpolicy="no-referrer" :srcdoc="r.html" :title="r.name" />
                <pre v-else-if="r.text" dir="ltr">{{ r.text.slice(-600) }}</pre>
                <template v-else>
                  <v-progress-circular v-if="!r.end" indeterminate size="26" width="3" color="secondary" />
                  <span :class="statusColor(r)">{{ status(r) }}</span>
                </template>
              </div>
              <div class="line tile-info">
                <span v-if="r.text" :class="statusColor(r)">{{ status(r) }}</span>
                <span v-if="r.text">{{ r.text.length }} {{ t("字","chars") }}</span>
                <span v-if="r.tools?.length">{{ r.tools[r.tools.length - 1].name }} · {{ toolStatus(r.tools[r.tools.length - 1].state) }}</span>
                <div class="tile-actions">
                  <button type="button" class="tile-details" :aria-label="t('查看详情','Details') + ' · ' + r.name" @click="changeView(false,r)">{{ t("查看详情","Details") }} ↗</button>
                  <CodexDesktopAction login :desktop="desktop" :account="pelicanLoginAccount(r, byId)" @switch="emit('switch', $event)" />
                </div>
              </div>
            </article>
          </div>
          <div v-else class="review">
            <div class="queue">
              <button v-for="r in results" :key="r.service" :aria-pressed="r === result" @click="selectRow(r)">
                <strong :title="r.name">{{ r.name }}</strong><CodexPlan :account="byId.get(r.account)" />
                <CodexQuotaSummary :account="byId.get(r.account)" />
                <span class="line">
                  <v-progress-circular v-if="!r.end" indeterminate size="13" width="2" color="secondary" />
                  <span :class="statusColor(r)">{{ status(r) }}</span>
                  <span v-if="r.text">{{ r.text.length }} {{ t("字","chars") }}</span>
                  <time>{{ elapsed(r) }}</time>
                </span>
              </button>
            </div>
            <div v-if="result" class="stage">
              <div class="line">
                <strong>{{ result.name }}</strong><CodexPlan :account="byId.get(result.account)" />
                <CodexQuotaSummary :account="byId.get(result.account)" /><time>{{ elapsed(result) }}</time>
                <CodexDesktopAction login :desktop="desktop" :account="pelicanLoginAccount(result, byId)" @switch="emit('switch', $event)" />
              </div>
              <div class="tools-log">
                <strong>{{ t("工具调用","Tool calls") }}</strong>
                <span v-if="!result.tools?.length">{{ t("未收到工具调用","No tool calls reported") }}</span>
                <span v-for="tool in result.tools" :key="tool.index">{{ tool.name }} · {{ toolStatus(tool.state) }}</span>
              </div>
              <p v-if="result.phase==='retry-wait'" class="hint">{{ result.reason }}</p>
              <p v-if="result.phase==='recovered'" class="hint">{{ t("未收到完成确认，已用收到的源码恢复预览。","Completion unconfirmed. Preview restored from received source.") }}</p>
              <div v-if="result.html" :class="{ 'css-detail': result.phase === 'css' }">
                <iframe :key="result.service" :sandbox="result.phase === 'css' ? '' : 'allow-scripts'" referrerpolicy="no-referrer"
                  :srcdoc="result.html" :title="result.name" />
              </div>
              <div v-else-if="result.text" class="live">
                <div class="line"><strong :class="statusColor(result)">{{ result.phase === 'output' && !result.attempt ? t("实时输出","Live output") : status(result) }}</strong>{{ result.text.length }} {{ t("字","chars") }}</div>
                <pre ref="source" :key="result.service">{{ result.text }}</pre>
              </div>
              <div v-else class="waiting">
                <v-progress-circular v-if="!result.end" indeterminate size="36" width="3" color="secondary" />
                <strong :class="statusColor(result)">{{ status(result) }}</strong>
                <span v-if="!result.end">{{ t("收到内容后会在这里实时显示源码。","Source will appear here as output arrives.") }}</span>
                <span v-else-if="result.phase==='stopped'">{{ t("已提交的请求仍可能消耗额度。","Submitted requests may still use quota.") }}</span>
              </div>
              <details v-if="result.html && result.end" :key="result.service + '-raw'"><summary>{{ t("查看原文","View source") }}</summary><pre>{{ result.text }}</pre></details>
            </div>
          </div>
          <p v-if="running" class="hint">{{ t("关闭页面后测试会继续。","The test continues after you close the page.") }}</p>
          <p v-else-if="reviewing" class="hint">{{ t("上次测试","Last test") }} · {{ timestamp(reviewing.end!) }}</p>
        </template>
      </v-card-text>
      <v-card-actions class="flex-wrap">
        <CodexDesktopNotice v-if="!results.length || finished" :desktop="desktop" :defer-sign-in="running"
          @refresh-desktop="emit('refreshDesktop')" @signin="emit('signin', $event)" />
        <v-btn v-if="!results.length && history.size && !running" :loading="clearing" :disabled="!canClear" @click="clearLast">{{ t("清除缓存","Clear cache") }}</v-btn>
        <v-btn v-if="results.length && !running && (reviewing || saved === job?.id)" @click="backToList">{{ t("返回账号列表","Back to accounts") }}</v-btn>
        <v-spacer />
        <v-btn v-if="running" :loading="stopping" color="warning" @click="stop">{{ t("停止全部","Stop all") }}</v-btn>
        <v-btn @click="open = false">{{ t("关闭","Close") }}</v-btn>
        <v-btn v-if="!showBatch && !reviewing" color="primary" variant="flat" :disabled="clearing || syncing || loading || !!failed || !!warning || !picked.length" @click="run">{{ t("开始测试","Start test") }} ({{ picked.length }})</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<style scoped>
.settings { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,250px),1fr)); gap:12px; }
.prompt { border-inline-start:3px solid rgb(var(--v-theme-primary)); padding:10px 14px; margin-bottom:16px; background:rgba(var(--v-theme-primary),.06); }
.tools,.choice { display:flex; align-items:center; gap:8px; }
.tools { margin:10px 0; flex-wrap:wrap; }
.batch-panel { container: batch-panel / inline-size; }
.choices { display:grid; gap:8px; }
.batch-preview .line { padding-block:8px; border-bottom:1px solid var(--rr-border); }
.batch-preview strong { min-width:0; overflow-wrap:anywhere; }
.choice { display:grid; grid-template-columns:auto minmax(0,1fr) minmax(0,42%); gap:8px; border:1px solid var(--rr-border); min-height:58px; border-radius:10px; padding:10px 12px 10px 6px; overflow-wrap:anywhere; }
.last-result { display:flex; align-items:center; justify-content:flex-end; text-align:end; gap:12px; min-width:0; color:var(--rr-muted); font-size:var(--rr-text-sm); }
.last-info { display:grid; gap:3px; overflow-wrap:anywhere; }
.last-info b { color:var(--rr-accent-text); }
.last-result:is(:hover,:focus-visible) .last-info { color:var(--rr-accent-text); }
.last-preview { flex:0 0 144px; aspect-ratio:16/10; overflow:hidden; background:var(--rr-input); border:1px solid var(--rr-border); border-radius:6px; }
.last-preview iframe { width:400%; height:400%; border:0; transform:scale(.25); transform-origin:top left; pointer-events:none; }
.choice.chosen { background:rgba(var(--v-theme-secondary),.065); border-color:var(--rr-accent); }
.choice:not(.unavailable):is(:hover,:focus-within) { border-color:var(--rr-accent); }
.choice small { flex-shrink:0; }
.choice.unavailable { background:rgba(var(--v-theme-on-surface),.025); }
.tools span { margin-inline-start:auto; font-weight:600; color:var(--rr-accent); }
.tile-head { gap:6px; }
.choice-account { min-width:0; display:grid; gap:4px; }
@container batch-panel (max-width:760px) {
  .choice { grid-template-columns:auto minmax(0,1fr); }
  .last-result { grid-column:2; text-align:start; justify-content:space-between; flex-wrap:wrap; gap:6px; }
  .last-preview { flex-basis:120px; }
}
.choices .unavailable,.hint,small { color:var(--rr-muted); }
small { white-space:nowrap; }
.hint { margin-top:16px; font-size:var(--rr-text-sm); }
.summary,.line { display:flex; align-items:center; flex-wrap:wrap; gap:6px 12px; }
.summary { margin:14px 0 10px; }
.summary strong { margin-inline-start:auto; }
.view-switch { display:flex; gap:2px; }
.result-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr)); gap:14px; }
.tile { position:relative; min-width:0; border:1px solid var(--rr-border); border-radius:10px; overflow:hidden; display:flex; flex-direction:column; }
.tile:hover,.tile:focus-within { border-color:var(--rr-accent); box-shadow:inset 0 0 0 1px var(--rr-accent); }
.tile-head,.tile-info { padding:10px 12px; font-size:var(--rr-text-sm); }
.line.tile-head { gap:6px; }
.tile-quota { flex-basis:100%; }
.tile-head strong { flex:1; white-space:nowrap; text-overflow:ellipsis; overflow:hidden; }
.tile-head time,.tile-info,.tile-media { color:var(--rr-muted); }
.tile-media { display:flex; flex-direction:column; align-items:center; justify-content:center; gap:10px; background:rgba(var(--v-theme-primary),.04); height:clamp(170px,22vh,270px); text-align:center; overflow-wrap:anywhere; }
.tile-media iframe { width:100%; height:100%; border:0; pointer-events:none; }
/* CSS drawings often position the rider in fixed pixels. Give the scene a
   larger viewport and scale the whole composition into the grid cell. */
.last-preview .css-scene { width:500%; height:500%; transform:scale(.2); }
.tile-media { position:relative; overflow:hidden; }
.tile-media .css-scene { position:absolute; inset:0; width:250%; height:250%; transform-origin:top left; transform:scale(.4); }
.tile-media pre { width:100%; display:flex; flex-direction:column; justify-content:flex-end; white-space:pre-wrap; overflow:hidden; text-align:start; padding:12px; font:12px/1.5 monospace; color:var(--rr-text); }
.tile-info { margin-top:auto; }
.tile-actions { display:flex; margin-inline-start:auto; align-items:center; gap:10px; }
.tile-details { color:var(--rr-accent-text); white-space:nowrap; cursor:pointer; }
.tile-details::after { content:""; position:absolute; inset:0; }
/* Keep the login control above the card-wide Details hit area. */
.tile-actions :deep(.v-btn) { position:relative; z-index:1; }
.v-card-actions .desktop-notice { flex-basis:100%; padding:0 8px; font-size:var(--rr-text-sm); }
.line { overflow-wrap:anywhere; gap:6px; }
.line time { font-variant-numeric:tabular-nums; margin-inline-start:auto; }
.queue .line { color:var(--rr-muted); font-size:var(--rr-text-sm); margin-top:5px; }
.tools-log { display:flex; gap:6px 12px; flex-wrap:wrap; font-size:var(--rr-text-sm); color:var(--rr-muted); overflow-wrap:anywhere; }
.stage>.line,.live .line,.tools-log { padding:8px 12px; border-bottom:1px solid var(--rr-border); }
.stage { border:1px solid var(--rr-border); border-radius:8px; overflow:hidden; align-self:start; }
.waiting { display:grid; place-content:center; justify-items:center; min-height:clamp(180px,36vh,370px); gap:12px; padding:16px; color:var(--rr-muted); text-align:center; }
.live pre,.stage details { padding:12px; }
.stage .live pre { max-height:42vh; font-size:13px; line-height:1.6; background:rgba(var(--v-theme-primary),.035); }
.review { display:grid; grid-template-columns:minmax(180px,28%) minmax(0,1fr); gap:16px; }
.queue { overflow:auto; max-height:55vh; }
.queue button { width:100%; text-align:start; display:grid; padding:10px; overflow-wrap:anywhere; border-bottom:1px solid var(--rr-border); }
.queue button:hover { background:rgba(var(--v-theme-primary),.06); }
.queue button[aria-pressed=true] { color:rgb(var(--v-theme-primary)); background:rgba(var(--v-theme-primary),.13); }
.stage iframe { width:100%; height:min(52vh,460px); border:1px solid var(--rr-border); }
@media(max-width:900px),(max-height:880px) {
  .css-detail { height:clamp(230px,min(66vw,52vh),350px); overflow:hidden; }
  .css-detail iframe { width:200%; height:200%; transform-origin:top left; transform:scale(.5); }
}
.stage pre { white-space:pre-wrap; overflow-wrap:anywhere; max-height:220px; overflow:auto; }
.stage summary { cursor:pointer; }
@container batch-panel (max-width:640px){.review{grid-template-columns:minmax(0,1fr)}.queue{max-height:20vh}}
</style>
