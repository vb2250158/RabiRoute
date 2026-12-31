<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, toRef, watch } from "vue";
import { useI18n } from "../i18n/index";
import { completedSource, moveAccount, useCodexDesktopAutoSwitch, type AutoSwitchRule } from "./codexDesktopAutoSwitch";
import type { QuotaAccount } from "./modelQuotaPresentation";
import CodexPlan from "./CodexPlan.vue";
import RrStatusBadge from "./ui/RrStatusBadge.vue";

const props = defineProps<{ accounts: QuotaAccount[]; currentId?: string | null; busy?: boolean }>();
const emit = defineEmits<{ refreshDesktop: []; quotaStale: [sourceId: string] }>();
const { isEnglish } = useI18n();
const t = (zh: string, en: string) => isEnglish.value ? en : zh;
const title = computed(() => t("低额度时自动切换账号", "Switch accounts when quota is low"));
const { rule, order, selected, resume, rows, source, targetIds, canEnable, canSaveOrder,
  thresholdInput, thresholdPercent, mayRestart,
  loading, saving, repairing, error, refresh, save, repair } = useCodexDesktopAutoSwitch(toRef(props, "accounts"), t);
const open = ref(false);
const query = ref("");
const dragging = ref("");
const over = ref("");
const list = ref<HTMLOListElement>();
const locked = computed(() => !!saving.value || loading.value || repairing.value || props.busy || rule.value?.status === "switching");
const needsRepair = computed(() => resume.value && rule.value?.recoveryReady === false);
const trigger = computed(() => {
  const n = thresholdPercent.value;
  if (n === null) return t("请输入 0 到 99 之间的整数。", "Enter a whole number from 0 to 99.");
  if (n === 0) return t("主额度用完才切换，按顺序选首个有余量的勾选账号。",
    "When the main quota runs out, use the first selected account with quota.");
  return t(`主额度剩余 ≤ ${n}% 时，按顺序选首个剩余 > ${n}% 的勾选账号。`,
    `At ≤ ${n}% main quota, use the first selected account above ${n}%.`);
});
const visible = computed(() => {
  const text = (query.value || "").trim().toLowerCase();
  return text ? rows.value.filter(row => [row.name, row.account.plan?.replace(/[_-]/g, " ")].join(" ").toLowerCase().includes(text)) : rows.value;
});
const first = computed(() => rows.value.find(row => row.id === targetIds.value[0]));
const outcome = computed(() => {
  const current = rule.value;
  if (!current || !["switching", "switched", "unconfirmed", "failed"].includes(current.status)) return "";
  const name = (id: string | null) => rows.value.find(row => row.id === id)?.name || t("未收录账号", "Unlisted account");
  return name(current.sourceId) + " → " + name(current.targetId);
});
const status = computed(() => {
  const labels: Record<AutoSwitchRule["status"], string> = {
    off: t("未启用", "Off"), watching: t("已启用", "Enabled"), checking: t("核对额度中", "Checking quota"),
    waiting: t("等待复查", "Waiting to recheck"), target_unavailable: t("目标暂不可用", "No available target"),
    source_changed: t("登录已变化", "Sign-in changed"), switching: t("正在切换", "Switching"),
    switched: t("已切换", "Switched"), unconfirmed: t("结果待确认", "Unconfirmed"), failed: t("切换失败", "Switch failed"),
  };
  return rule.value && labels[rule.value.status];
});
const warning = computed(() => rule.value && ["failed", "unconfirmed", "source_changed", "target_unavailable"].includes(rule.value.status));
function time(value: number) {
  return new Date(value).toLocaleString(isEnglish.value ? "en" : "zh-CN", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}
function quota(row: typeof rows.value[number]) {
  if (row.status === "auth") return t("需登录", "Sign in");
  if (row.account.desktopLoginRequired) return t("需授权桌面登录", "Authorize desktop sign-in first");
  if (row.status === "empty") return t("已用完", "Exhausted");
  if (row.status !== "remaining") return t("切换前复查", "Check before switching");
  return t("剩余 ", "") + row.remaining + t("%", "% left") +
    (row.low && !row.current ? t(" · 未超过阈值", " · At or below threshold") : "");
}
function toggle(id: string) {
  if (locked.value) return;
  if (selected.value.has(id)) selected.value.delete(id);
  else selected.value.add(id);
}
function dragEnd() { dragging.value = ""; over.value = ""; }
function move(from: string, to: string) {
  dragEnd();
  if (locked.value || !from || !to) return;
  order.value = moveAccount(rows.value.map(row => row.id), visible.value.map(row => row.id), from, to);
  void nextTick(() => list.value?.children[visible.value.findIndex(row => row.id === from)]?.scrollIntoView({ block: "nearest" }));
}
function show() {
  query.value = "";
  dragEnd();
  open.value = true;
  void refresh();
}
async function submit(enable: boolean) {
  if (!props.busy && await save(enable)) open.value = false;
}
async function repairConnection() {
  if (await repair(() => open.value && !props.busy)) emit("refreshDesktop");
}
function refreshActive() {
  if (!loading.value && (open.value || rule.value?.enabled || rule.value?.status === "switching")) void refresh(open.value);
}
let watching: AutoSwitchRule | undefined;
watch(rule, value => {
  if (value) {
    const id = completedSource(watching, value);
    if (id) emit("quotaStale", id);
    if (value.status !== "switching") watching = value.enabled ? value : undefined;
  }
  if (value && props.currentId !== undefined && value.currentId !== props.currentId && value.status !== "switching" && !props.busy) {
    emit("refreshDesktop");
  }
});
watch(() => props.currentId, id => {
  if (!loading.value && (!rule.value || rule.value.currentId !== id)) void refresh(open.value);
}, { immediate: true });
watch(() => props.accounts, refreshActive);
onMounted(() => window.addEventListener("focus", refreshActive));
onUnmounted(() => window.removeEventListener("focus", refreshActive));
</script>

<template>
  <v-btn v-if="accounts.length > 1 || rule?.enabled" :color="rule?.enabled ? 'success' : 'primary'" prepend-icon="mdi-swap-horizontal"
    :size="accounts.length > 1 ? 'default' : 'small'" variant="text" :disabled="busy" @click="show">
    {{ t("自动切换账号", "Auto-switch accounts") }}
    <span v-if="rule?.enabled" class="ms-1">{{ t("已启用", "On") }}</span>
  </v-btn>
  <v-dialog v-model="open" :persistent="!!saving || repairing" :max-width="680" scrollable :aria-label="title">
    <v-card class="switch-rule">
      <v-card-title class="rule-title">
        <span>{{ title }}</span>
        <RrStatusBadge v-if="rule && status" :label="status" :tone="warning ? 'warning' : rule.enabled ? 'success' : 'neutral'" />
        <v-spacer />
        <v-btn icon="mdi-refresh" size="small" variant="text" :loading="loading" :disabled="!!saving || repairing"
          :aria-label="t('重新读取设置','Reload settings')" @click="refresh(true)" />
      </v-card-title>
      <v-card-text class="rule-content">
        <v-alert v-if="error" variant="tonal" type="warning" density="compact" role="alert">{{ error }}</v-alert>
        <template v-if="rule">
          <div class="pair" aria-live="polite">
            <div>
              <span>{{ t("当前登录", "Signed in") }}</span>
              <strong>{{ source?.name || t("未匹配已保存账号", "No saved account matches") }}</strong>
            </div>
            <v-icon icon="mdi-arrow-right" size="18" />
            <div>
              <span>{{ t("首选账号", "First choice") }}</span>
              <strong>{{ first?.name || t("请在下方勾选", "Select below") }}</strong>
            </div>
          </div>
          <p v-if="!rule.supported || !source" class="notice">{{ !rule.supported
            ? t("当前服务无法启用自动切换。", "Automatic switching is unavailable.")
            : t("请先将当前登录添加到本机账号列表。", "Save the current sign-in on this computer first.") }}</p>
          <p class="hint" aria-live="polite">
            <span :class="{ notice: thresholdPercent === null }">{{ trigger }}</span>
            <template v-if="thresholdPercent !== null">
              {{ t("切换后自动停用。", "Switching turns off after one use.") }}
              <strong v-if="mayRestart" class="notice">{{ t("保存并启用后可能立即重启 Codex，任务可能中断。",
                "Saving and enabling may restart Codex immediately and interrupt tasks.") }}</strong>
              <template v-else>{{ t("重启 Codex 可能中断任务。", "Restarting Codex may interrupt tasks.") }}</template>
            </template>
          </p>
          <div class="fields">
            <v-text-field v-model="query" :label="t('搜索账号或方案','Search accounts or plans')" prepend-inner-icon="mdi-magnify"
              density="compact" variant="outlined" clearable hide-details @click:clear="query = ''" />
            <v-text-field v-model="thresholdInput" :label="t('触发阈值','Threshold')" type="number" inputmode="numeric"
              min="0" max="99" step="1" suffix="%" :error="thresholdPercent === null" :disabled="locked"
              density="compact" variant="outlined" hide-details />
          </div>
          <div class="list-label">
            <span>{{ t("拖动或用箭头排序", "Drag or use arrows to reorder") }}</span>
            <span>{{ t("已选 ", "Selected ") }}{{ targetIds.length }}</span>
          </div>
          <ol ref="list" class="rule-list" :class="{ compact: needsRepair }">
            <li v-for="(row,index) in visible" :key="row.id" :class="{ chosen: row.eligible && selected.has(row.id), hovered: over === row.id }"
              @dragover.prevent="dragging && (over = row.id)" @drop.prevent="move(dragging, row.id)">
              <span class="drag" :draggable="!locked" :title="t('拖动排序', 'Drag to reorder')"
                :aria-label="t('拖动排序 · ', 'Drag to reorder · ') + row.name"
                @dragstart="dragging = row.id; $event.dataTransfer?.setData('text/plain', String(row.rank))" @dragend="dragEnd">
                <v-icon icon="mdi-drag-vertical" size="18" />{{ row.rank }}
              </span>
              <v-checkbox-btn color="primary" density="compact" :model-value="row.eligible && selected.has(row.id)"
                :aria-label="t('参与切换 · ', 'Include · ') + row.name" :disabled="locked || !row.eligible" @update:model-value="toggle(row.id)" />
              <div class="account">
                <strong>{{ row.name }}</strong>
                <div>
                  <CodexPlan :account="row.account" />
                  <span v-if="row.current" class="priority">{{ t("当前登录", "Signed in") }}</span>
                  <span v-else-if="row.id === first?.id" class="priority">{{ t("首选", "First") }}</span>
                  <span :class="{ notice: row.low || row.status === 'auth' }">{{ quota(row) }}</span>
                </div>
              </div>
              <v-btn icon="mdi-arrow-up" variant="text" size="small" :aria-label="t('上移 · ', 'Move up · ') + row.name"
                :disabled="locked || !index" @click="move(row.id, visible[index - 1]?.id)" />
              <v-btn icon="mdi-arrow-down" variant="text" size="small" :aria-label="t('下移 · ', 'Move down · ') + row.name"
                :disabled="locked || index === visible.length - 1" @click="move(row.id, visible[index + 1]?.id)" />
            </li>
            <li v-if="!visible.length">{{ t("没有匹配的账号", "No matching accounts") }}</li>
          </ol>
          <v-checkbox v-model="resume" :disabled="locked" density="compact" color="primary" hide-details
            :label="t('尝试恢复中断的会话', 'Try to resume interrupted sessions')" />
          <div v-if="resume" class="hint recovery">
            <span v-if="rule.recoveryReady === true" class="priority">{{ t("直连已就绪。", "Connection ready. ") }}</span>
            {{ t("只恢复可安全继续的会话。目标账号将使用原会话上下文。",
              "Only safe sessions can resume. The new account will use the previous conversation context.") }}
            <div v-if="needsRepair" class="repair">
              <span>{{ t("当前仅能等待 Codex 自行恢复。修复直连后可自动补发“继续”。",
                "Only Codex can resume sessions now. Repair the connection to send “Continue” automatically.") }}</span>
              <v-btn size="small" color="primary" variant="tonal" prepend-icon="mdi-wrench-outline"
                :loading="repairing" :disabled="locked || !canSaveOrder" @click="repairConnection">{{ t("修复直连", "Repair connection") }}</v-btn>
            </div>
          </div>
          <div v-if="outcome || rule.checkedAt || rule.lastEventAt || rule.resumed != null || rule.pending != null" class="history">
            <span v-if="outcome">{{ status }} · {{ outcome }}</span>
            <span v-if="rule.checkedAt">{{ t("上次检查 ", "Last checked ") + time(rule.checkedAt) }}
              {{ rule.remainingPercent == null ? "" : t(" · 剩余 ", " · Remaining ") + rule.remainingPercent + "%" }}</span>
            <span v-if="rule.lastEventAt">{{ t("额度事件 ", "Quota event ") + time(rule.lastEventAt) }}</span>
            <span v-if="rule.resumed != null">{{ t("已恢复 ", "Resumed ") }}{{ rule.resumed }}</span>
            <span v-if="rule.pending != null">{{ t("待确认 ", "Unconfirmed ") }}{{ rule.pending }}</span>
          </div>
        </template>
      </v-card-text>
      <v-card-actions class="flex-wrap">
        <v-btn v-if="rule" :disabled="locked || !canSaveOrder" :loading="saving === 'disable'" :color="rule.enabled ? 'error' : 'primary'"
          @click="submit(false)">{{ rule.enabled ? t("停用", "Turn off") : t("仅保存排序", "Save order only") }}</v-btn>
        <v-spacer />
        <v-btn :disabled="!!saving || repairing" @click="open = false">{{ t("取消", "Cancel") }}</v-btn>
        <v-btn v-if="rule" color="primary" variant="flat" :disabled="locked || !canEnable" :loading="saving === 'enable'"
          @click="submit(true)">{{ rule.enabled ? t("保存更改", "Save changes") : t("保存并启用", "Save and enable") }}</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<style scoped>
.rule-title, .list-label, .history, .account > div { display:flex; align-items:center; flex-wrap:wrap; gap:6px 10px; }
.rule-title { white-space:normal; }
.switch-rule { container: switch-rule / inline-size; }
.switch-rule .v-card-text { overscroll-behavior:contain; }
.switch-rule .v-card-text > * + * { margin-top:12px; }
.pair { display:grid; grid-template-columns:minmax(0,1fr) auto minmax(0,1fr); align-items:center; gap:12px; }
.pair strong, .account strong { display:block; font-size:var(--rr-text-sm); overflow-wrap:anywhere; color:var(--rr-text); }
.pair, .list-label, .history, .rule-list, .hint { font-size:var(--rr-text-xs, 12px); color:var(--rr-muted); line-height:1.55; }
.notice { color:var(--rr-warning-text); }
.priority { color:var(--rr-accent-text); font-weight:600; }
.list-label { justify-content:space-between; }
.fields { display:grid; grid-template-columns:minmax(0,1fr) 116px; align-items:center; gap:10px; }
.history { overflow-wrap:anywhere; }
.switch-rule .v-card-text .recovery { margin-top:4px; }
.repair { display:flex; align-items:center; gap:8px; margin-top:6px; color:var(--rr-warning-text); }
.switch-rule .v-card-text .rule-list { padding:0; margin-top:5px; max-height:min(36vh,320px); overflow-y:auto; border:1px solid var(--rr-border); border-radius:8px; }
.rule-list li { display:flex; align-items:center; padding:9px 8px; gap:3px; }
.rule-list li + li { margin-top:0; border-top:1px solid var(--rr-border); }
.rule-list li.chosen { background:rgba(var(--v-theme-primary), .06); }
.rule-list li.hovered { box-shadow:inset 0 2px var(--rr-accent); }
.rule-list .v-selection-control { flex:0 0 auto; }
.drag { display:flex; align-items:center; cursor:grab; width:36px; user-select:none; font-variant-numeric:tabular-nums; }
.account { min-width:0; flex:1; }
.account > div { margin-top:4px; gap:4px 8px; }
@container switch-rule (max-width:480px) {
  .rule-title { font-size:16px; }
  .switch-rule.v-card > .v-card-text.rule-content { padding:8px 12px 12px; }
  .pair { grid-template-columns:minmax(0,1fr); gap:6px; }
  .pair > .v-icon { display:none; }
  .pair > div { display:flex; align-items:baseline; gap:8px; }
  .pair > div > span { flex-shrink:0; }
  .rule-list li { gap:0; padding-inline:2px; }
  .drag { width:29px; }
  .switch-rule .v-card-text .rule-list.compact { max-height:clamp(125px, calc(100dvh - 570px), 265px); }
  .repair { flex-wrap:wrap; gap:4px; }
}
@container switch-rule (max-width:360px) {
  .fields { grid-template-columns:minmax(0,1fr) 100px; gap:6px; }
  .switch-rule .rule-title { font-size:15px; gap:5px; padding-inline:9px; }
  .rule-title .v-spacer { display:none; }
  .rule-title .v-btn { margin-inline-start:auto; }
  .switch-rule .v-card-text > * + * { margin-top:8px; }
  .switch-rule .v-card-text .rule-list { max-height:clamp(145px, calc(100dvh - 490px), 275px); }
  .rule-list .v-btn { width:36px; height:36px; }
}
</style>
