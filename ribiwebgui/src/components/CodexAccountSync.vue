<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "../i18n/index";
import { requestApiModel } from "./apiModelCatalog";
import type { QuotaAccount } from "./modelQuotaPresentation";
import { syncPelicanHistory } from "./pelicanHistory";
import PeerServerSelect from "./PeerServerSelect.vue";

type Action = "allow" | "run" | "cancel";
type Counts = { added: number; updated: number; skipped: number; notes: number; confirmed: number; results: number; conflicts: number };
type Summary = { local: Counts; remote: Counts; unverified: number };
type Identity = { applicationGenerationId: string; managerInstanceId: string };
const open = defineModel<boolean>({ required: true });
const props = defineProps<{ accounts: QuotaAccount[]; disabled?: boolean; refresh: () => Promise<boolean> }>();
const { isEnglish } = useI18n();
const t = (zh: string, en: string) => isEnglish.value ? en : zh;
const title = computed(() => t("同步 Codex 账号", "Sync Codex accounts"));
const device = ref("");
const pending = ref<Action | "refresh">();
const expiresAt = ref(0);
const error = ref("");
const notice = ref("");
const historyFailed = ref(false);
const refreshFailed = ref(false);
const summary = ref<Summary>();
const locked = computed(() => !!pending.value || props.disabled);
const fields = computed<[keyof Counts, string][]>(() => [
  ["added", t("新增账号", "Accounts added")], ["updated", t("更新授权", "Access updated")],
  ["skipped", t("跳过账号", "Accounts skipped")], ["notes", t("备注", "Notes")],
  ["confirmed", t("已实测模型", "Tested models")], ["results", t("鹈鹕结果", "Pelican results")],
  ["conflicts", t("备注冲突", "Note conflicts")],
]);
let expiry: ReturnType<typeof setTimeout> | undefined;
let request: AbortController | undefined;
onBeforeUnmount(() => { clearTimeout(expiry); request?.abort(); });

function reset() {
  summary.value = undefined;
  error.value = notice.value = "";
  historyFailed.value = refreshFailed.value = false;
}
watch(open, visible => { if (!visible && !expiresAt.value) { device.value = ""; reset(); } });
function select(id: string) {
  if (locked.value || expiresAt.value) return;
  device.value = id;
  reset();
}
function failure(cause: unknown) {
  switch (cause instanceof Error ? cause.message : "") {
    case "MODEL_SERVICE_SYNC_CONSENT_REQUIRED":
      return t("请先在另一台电脑选择本机，点击“允许本次同步”。", "On the other computer, select this one and click “Allow this sync”.");
    case "MODEL_SERVICE_SYNC_UNAVAILABLE":
      return t("请确认两台电脑都在线，并已登录同一 RabiLink 账号。", "Check that both computers are online and signed in to the same RabiLink account.");
    case "HTTP_404":
      return t("请将两台电脑的模型服务更新到支持同步的版本。", "Update model services on both computers to a version that supports sync.");
    case "MODEL_SERVICE_MANAGER_CHANGED":
      return t("本机服务已变化，请刷新页面后再选择电脑。", "Local services changed. Reload the page and select the computer again.");
    case "MODEL_SERVICE_ACCESS_DENIED":
      return t("请在两台电脑上分别用 localhost 打开控制台。", "Open the console via localhost on each computer.");
    case "MODEL_SERVICE_SYNC_UNCERTAIN":
    default:
      return t("操作结果未确认，请先核对两台电脑的账号和备注，勿重复提交。", "Result unconfirmed. Check accounts and notes on both computers before retrying.");
  }
}
async function history() {
  const names = new Map<string, string>();
  for (const account of props.accounts) {
    if (account.id) names.set(account.id, account.username || t("账号 ", "Account ") + account.number);
  }
  try { await syncPelicanHistory(names, () => { historyFailed.value = true; }); }
  catch { historyFailed.value = true; }
}
async function refresh() {
  refreshFailed.value = true;
  try {
    if (await props.refresh()) {
      refreshFailed.value = false;
      await history();
    }
  } catch { /* The sync receipt stays visible even if a follow-up read fails. */ }
}
async function refreshLocal() {
  if (locked.value) return;
  pending.value = "refresh";
  try { await refresh(); }
  finally { pending.value = undefined; }
}

async function submit(action: Action) {
  if (!open.value || locked.value || !device.value || summary.value || !!expiresAt.value !== (action === "cancel")) return;
  const deviceId = device.value;
  pending.value = action;
  reset();
  const controller = request = new AbortController();
  const { signal } = controller;
  const timeout = setTimeout(() => controller.abort(), 180_000);
  try {
    if (action !== "cancel") await history();
    const response = await fetch("/meta", { signal, cache: "no-store" });
    const target: Identity = await response.json();
    if (!response.ok || !target.applicationGenerationId || !target.managerInstanceId) throw Error("MODEL_SERVICE_MANAGER_CHANGED");
    const call = <T,>() => requestApiModel<T>("/api/model-services/codex-sync/" + action, {
      method: "POST", signal, cache: "no-store",
      headers: {
        "content-type": "application/json",
        "x-rabiroute-expected-application-generation-id": target.applicationGenerationId,
        "x-rabiroute-expected-manager-instance-id": target.managerInstanceId,
      },
      body: JSON.stringify({ deviceId }),
    });
    if (action === "allow") {
      const data = await call<{ expiresAt: number }>();
      if (!Number.isSafeInteger(data.expiresAt) || data.expiresAt <= Date.now()) throw Error("MODEL_SERVICE_SYNC_UNCERTAIN");
      expiresAt.value = data.expiresAt;
      expiry = setTimeout(() => {
        expiresAt.value = 0;
        notice.value = t("允许时间已结束。", "The consent window has closed.");
      }, data.expiresAt - Date.now());
    } else if (action === "cancel") {
      const data = await call<{ cancelled: boolean }>().catch(cause => {
        if (cause instanceof Error && cause.message === "MODEL_SERVICE_SYNC_CONSENT_REQUIRED") return { cancelled: false };
        throw cause;
      });
      clearTimeout(expiry);
      expiresAt.value = 0;
      notice.value = data.cancelled ? t("已撤销允许。", "Consent revoked.")
        : t("本次允许已失效或已使用，请核对两台电脑。", "Consent expired or was used. Check both computers.");
    } else {
      const data = await call<Summary>();
      if (![data.local, data.remote].every(row => fields.value.every(([key]) => Number.isSafeInteger(row?.[key]))) ||
        !Number.isSafeInteger(data.unverified)) throw Error("MODEL_SERVICE_SYNC_UNCERTAIN");
      summary.value = data;
      await refresh();
    }
  } catch (cause) {
    error.value = failure(cause);
  } finally {
    clearTimeout(timeout);
    pending.value = undefined;
    request = undefined;
  }
}
</script>

<template>
  <v-dialog v-model="open" max-width="560" scrollable :persistent="!!pending" :aria-label="title">
    <v-card :title="title">
      <v-card-text class="d-flex flex-column ga-3 pt-4">
        <PeerServerSelect :model-value="device" remote-only :label="t('另一台电脑', 'Other computer')"
          :disabled="locked || !!expiresAt || !!summary" @changed="select" />
        <template v-if="summary">
          <strong role="status">{{ t("双向同步完成", "Two-way sync complete") }}</strong>
          <v-table density="compact">
            <thead><tr><th>{{ t("同步内容", "Items") }}</th><th>{{ t("本机", "Here") }}</th><th>{{ t("另一台电脑", "Other computer") }}</th></tr></thead>
            <tbody>
              <tr v-for="[key, name] in fields" :key="key">
                <th scope="row">{{ name }}</th><td>{{ summary.local[key] }}</td><td>{{ summary.remote[key] }}</td>
              </tr>
            </tbody>
          </v-table>
          <p v-if="summary.unverified" class="text-warning">{{ t(`两端共有 ${summary.unverified} 次授权检查未能确认。`, `${summary.unverified} access checks were inconclusive across both computers.`) }}</p>
        </template>
        <v-alert v-else-if="expiresAt" type="info" variant="tonal" density="compact" role="status">
          {{ t("请在 5 分钟内用另一台电脑选择本机，点击“开始双向同步”。", "Within 5 minutes, select this computer on the other one and click “Start two-way sync”.") }}
          {{ t("截止时间 ", "Until ") }}{{ new Date(expiresAt).toLocaleTimeString(isEnglish ? "en" : "zh-CN") }}
        </v-alert>
        <template v-else>
          <p>{{ t("选择同一 RabiLink 账号下的电脑。一台允许本次同步，另一台在 5 分钟内开始。", "Choose a computer on the same RabiLink account. Allow on one computer and start on the other within 5 minutes.") }}</p>
          <p class="text-body-2">{{ t("双方会共享已验证的可用访问授权、私密备注、已实测模型和鹈鹕结果。各自保留续期凭据，不切换桌面账号。访问授权过期后可重新同步。", "Both computers share verified access, private notes, tested models and Pelican results. Each keeps its own refresh credentials and desktop sign-in. Sync again when access expires.") }}</p>
        </template>
        <p v-if="notice" role="status">{{ notice }}</p>
        <v-alert v-if="historyFailed" type="warning" variant="tonal" density="compact">{{ t("浏览器中的鹈鹕结果未能全部同步。", "Some Pelican results in this browser may be missing.") }}</v-alert>
        <v-alert v-if="refreshFailed && !pending" type="warning" variant="tonal" density="compact">{{ t("本机额度刷新失败。", "Local quota refresh failed.") }}</v-alert>
        <v-alert v-if="error" type="warning" variant="tonal" density="compact" role="alert">{{ error }}</v-alert>
      </v-card-text>
      <v-card-actions class="flex-wrap">
        <v-btn :disabled="!!pending" @click="open = false">{{ t("关闭", "Close") }}</v-btn>
        <v-spacer />
        <v-btn v-if="expiresAt || (refreshFailed && !pending) || error" :loading="pending === 'refresh'" :disabled="locked"
          prepend-icon="mdi-refresh" @click="refreshLocal">{{ t("刷新本机额度", "Refresh local quota") }}</v-btn>
        <v-btn v-if="expiresAt" :loading="pending === 'cancel'" :disabled="locked" @click="submit('cancel')">{{ t("撤销允许", "Revoke consent") }}</v-btn>
        <template v-else-if="!summary">
          <v-btn color="primary" variant="tonal" :loading="pending === 'allow'" :disabled="!device || locked"
            @click="submit('allow')">{{ t("允许本次同步", "Allow this sync") }}</v-btn>
          <v-btn color="primary" variant="flat" :loading="pending === 'run'" :disabled="!device || locked"
            @click="submit('run')">{{ t("开始双向同步", "Start two-way sync") }}</v-btn>
        </template>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>
