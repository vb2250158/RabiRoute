<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import { useI18n } from "../i18n/index";
import { requestApiModel } from "./apiModelCatalog";

type Account = { id: string; username: string | null; authorizationRequired: boolean };
type Roster = {
  accounts: Account[];
  available: Account[];
  writable: boolean;
  identity: { applicationGenerationId: string; managerInstanceId: string };
};

const emit = defineEmits<{ close: []; changed: [removed: boolean] }>();
const { isEnglish } = useI18n();
const label = (zh: string, en: string) => isEnglish.value ? en : zh;
const accountName = (account: Account) => account.username || label("用户名未提供", "Username unavailable");
const path = "/api/model-services/codex-subscription-accounts";
const controller = new AbortController();
const roster = ref<Roster>();
const adding = ref(false);
const removing = ref<Account>();
const loading = ref(false);
const pending = ref("");
const needsReadback = ref(false);
const error = ref("");
const status = ref("");

async function load() {
  if (loading.value || pending.value) return;
  loading.value = true;
  error.value = "";
  try {
    const next = await requestApiModel<Roster>(path, { signal: controller.signal, cache: "no-store" });
    if (controller.signal.aborted) return;
    if (needsReadback.value) emit("changed", true);
    roster.value = next;
    needsReadback.value = false;
  } catch (cause) {
    if (!controller.signal.aborted) {
      if (["HTTP_401", "HTTP_403", "HTTP_404", "MODEL_SERVICE_ACCESS_DENIED"].includes(errorCode(cause))) roster.value = undefined;
      error.value = message(cause);
    }
  } finally {
    loading.value = false;
  }
}

function errorCode(cause: unknown) {
  return cause instanceof Error ? cause.message : "";
}

function message(cause: unknown) {
  const copy: Record<string, string> = {
    HTTP_401: label("请先登录 RabiRoute。", "Sign in to RabiRoute first."),
    HTTP_404: label("当前运行版本尚未启用 Codex 账号管理。", "Codex account management is unavailable in the running version."),
    MODEL_SERVICE_ACCESS_DENIED: label("当前连接没有管理 Codex 账号的权限。", "This connection cannot manage Codex accounts."),
    MODEL_SERVICE_MANAGER_CHANGED: label("模型服务已重启。刷新账号列表后重试。", "Model services restarted. Refresh the account list and try again."),
    MODEL_SERVICE_SUBSCRIPTION_ACCOUNT_NOT_FOUND: label("DSH 中已找不到该账号。刷新列表后重试。", "This account is no longer available in DSH. Refresh the list and try again."),
    MODEL_SERVICE_SUBSCRIPTION_SIGNIN_REQUIRED: label("请先在 DSH 中重新登录该账号。", "Sign in to this account again in DSH first."),
    MODEL_SERVICE_SUBSCRIPTION_MANAGEMENT_UNAVAILABLE: label("当前服务暂时无法保存账号设置。", "The current service cannot save accounts."),
  };
  return copy[errorCode(cause)] ?? label("暂时无法读取 Codex 账号，请重试。", "Could not read Codex accounts. Try again.");
}

async function update(account: Account, remove = false) {
  const current = roster.value;
  if (!current?.writable || needsReadback.value || loading.value || pending.value) return;
  const { applicationGenerationId, managerInstanceId } = current.identity;
  pending.value = account.id;
  error.value = "";
  status.value = "";
  try {
    const next = await requestApiModel<Roster>(remove ? path + "/" + account.id : path, {
      method: remove ? "DELETE" : "POST",
      signal: controller.signal,
      headers: {
        "x-rabiroute-expected-application-generation-id": applicationGenerationId,
        "x-rabiroute-expected-manager-instance-id": managerInstanceId,
        ...(!remove ? { "content-type": "application/json" } : {}),
      },
      ...(!remove ? { body: JSON.stringify({ id: account.id }) } : {}),
    });
    if (controller.signal.aborted) return;
    roster.value = next;
    removing.value = undefined;
    status.value = remove ? label(`已移除 ${accountName(account)}`, `Removed ${accountName(account)}`)
      : label(`已添加 ${accountName(account)}`, `Added ${accountName(account)}`);
    emit("changed", remove);
  } catch (cause) {
    if (!controller.signal.aborted) {
      needsReadback.value = true;
      const code = errorCode(cause);
      error.value = code.startsWith("MODEL_SERVICE_") ? message(cause)
        : label("暂时无法确认操作结果。请刷新账号列表查看。", "Could not confirm the change. Refresh the account list to check.");
    }
  } finally {
    pending.value = "";
  }
}

onMounted(load);
onBeforeUnmount(() => controller.abort());
</script>

<template>
  <v-dialog :model-value="true" :persistent="Boolean(pending)" max-width="560" scrollable
    :aria-label="label('Codex API 账号', 'Codex API accounts')"
    @update:model-value="open => { if (!open && !pending) emit('close') }">
    <v-card :title="label('Codex API 账号', 'Codex API accounts')">
      <v-card-text class="codex-accounts" :aria-busy="loading || Boolean(pending)">
        <v-progress-linear v-if="loading" indeterminate color="primary" />
        <v-alert v-if="error" type="error" density="compact" variant="tonal">
          {{ error }}
          <v-btn size="small" variant="text" @click="load">{{ label('刷新列表', 'Refresh list') }}</v-btn>
        </v-alert>
        <p v-if="status" class="codex-account-note" role="status">{{ status }}</p>
        <template v-if="roster">
          <div class="codex-account-heading">
            <h3>{{ label('已连接账号', 'Connected accounts') }}</h3>
            <v-btn v-if="roster.writable" size="small" variant="tonal" color="primary" prepend-icon="mdi-plus"
              :aria-expanded="adding" :disabled="loading || Boolean(pending) || needsReadback"
              @click="adding = !adding; removing = undefined">{{ label('添加账号', 'Add account') }}</v-btn>
          </div>
          <p v-if="!roster.writable" class="codex-account-note">{{ label('当前服务只支持查看账号。', 'Accounts are read-only on this service.') }}</p>
          <p v-if="!roster.accounts.length" class="codex-account-note">{{ label('还没有连接 Codex 账号。', 'No Codex accounts connected yet.') }}</p>
          <ul v-else class="codex-account-list">
            <li v-for="account in roster.accounts" :key="account.id">
              <div class="codex-account-row">
                <div class="codex-account-name">
                  <strong>{{ accountName(account) }}</strong>
                  <div v-if="account.authorizationRequired" class="codex-account-note">{{ label('请在 DSH 中重新登录', 'Sign in again in DSH') }}</div>
                </div>
                <v-btn v-if="roster.writable && removing?.id !== account.id" size="small" variant="text"
                  :aria-label="label(`移除 ${accountName(account)}`, `Remove ${accountName(account)}`)"
                  :disabled="Boolean(pending) || needsReadback || loading" @click="removing = account">
                  {{ label('移除', 'Remove') }}
                </v-btn>
              </div>
              <div v-if="removing?.id === account.id" class="codex-account-confirm">
                <p>{{ label('移除后，RabiRoute 将停止使用此账号及其模型。之后可以重新添加。', 'Removing this account makes its models unavailable in RabiRoute. You can add it again later.') }}</p>
                <div class="codex-account-heading">
                  <v-spacer />
                  <v-btn size="small" variant="text" :disabled="Boolean(pending)" @click="removing = undefined">{{ label('取消', 'Cancel') }}</v-btn>
                  <v-btn size="small" color="error" variant="tonal" :disabled="needsReadback || loading"
                    :loading="pending === account.id" @click="update(account, true)">{{ label('确认移除', 'Remove account') }}</v-btn>
                </div>
              </div>
            </li>
          </ul>
          <section v-if="adding" class="codex-account-add">
            <div class="codex-account-heading">
              <h3>{{ label('可添加账号', 'Available accounts') }}</h3>
              <v-btn size="small" variant="text" prepend-icon="mdi-refresh" :disabled="loading || Boolean(pending)"
                @click="load">{{ label('刷新列表', 'Refresh list') }}</v-btn>
            </div>
            <p class="codex-account-note">
              {{ label('添加新账号时，先在这台电脑的 DSH「设置 → 订阅 → Codex」完成登录，再刷新此列表。', 'For a new account, sign in under DSH Settings → Subscriptions → Codex on this computer, then refresh this list.') }}
            </p>
            <ul v-if="roster.available.length" class="codex-account-list">
              <li v-for="account in roster.available" :key="account.id" class="codex-account-row">
                <div class="codex-account-name">
                  <strong>{{ accountName(account) }}</strong>
                  <div v-if="account.authorizationRequired" class="codex-account-note">{{ label('请在 DSH 中重新登录', 'Sign in again in DSH') }}</div>
                </div>
                <v-btn size="small" color="primary" variant="tonal"
                  :aria-label="label(`添加 ${accountName(account)}`, `Add ${accountName(account)}`)"
                  :loading="pending === account.id" :disabled="Boolean(pending) || needsReadback || loading || account.authorizationRequired"
                  @click="update(account)">{{ label('添加', 'Add') }}</v-btn>
              </li>
            </ul>
            <p v-else class="codex-account-note">{{ label('暂无可添加的账号。', 'No accounts available to add yet.') }}</p>
          </section>
        </template>
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn variant="text" :disabled="Boolean(pending)" @click="emit('close')">{{ label('关闭', 'Close') }}</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<style scoped>
.codex-accounts { display: flex; flex-direction: column; gap: 12px; }
.codex-account-heading, .codex-account-row { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
.codex-account-heading h3 { font-size: 1rem; }
.codex-account-list { list-style: none; padding: 0; margin: 0; border: 1px solid rgba(var(--v-border-color), var(--v-border-opacity)); border-radius: 8px; }
.codex-account-list li + li, .codex-account-add { border-top: 1px solid rgba(var(--v-border-color), var(--v-border-opacity)); }
.codex-account-row, .codex-account-confirm { padding: 8px 12px; min-height: 48px; }
.codex-account-name { min-width: 0; overflow-wrap: anywhere; }
.codex-account-note { color: rgba(var(--v-theme-on-surface), var(--v-medium-emphasis-opacity)); font-size: .875rem; }
.codex-account-confirm { background: rgba(var(--v-theme-error), .07); }
.codex-account-add { display: grid; gap: 8px; padding-top: 12px; }
</style>
