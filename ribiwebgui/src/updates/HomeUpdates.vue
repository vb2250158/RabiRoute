<script setup lang="ts">
import { ref, shallowRef, watch } from "vue";
import { useRouter } from "vue-router";
import { useI18n } from "../i18n";
import { actions, applyPlan, loadView, noteSummary, ongoing, pinnedUpdates, scopes, summary, total, updateLocation, type Scope, type UpdateView } from "./client";

const { t } = useI18n();
const router = useRouter();
const open = ref(false);
const working = ref(false);
const error = ref("");
const view = shallowRef<UpdateView>();
let busy: AbortController | undefined;

async function read(refresh: boolean) {
  busy?.abort();
  const request = busy = new AbortController();
  working.value = true;
  error.value = "";
  try {
    const data = await loadView(refresh, request.signal);
    if (request.signal.aborted) return;
    view.value = data;
    noteSummary(data);
  } catch (e) {
    if (!request.signal.aborted) error.value = (e as Error).message;
  } finally { if (request === busy) working.value = false; }
}
watch(open, active => {
  if (active) void read(false);
  else busy?.abort();
});
async function install(scope: Scope) {
  const plan = view.value?.plans[scope];
  if (!plan || working.value || !view.value?.valid || view.value?.readOnly || !total(plan)) return;
  if (plan.attention.length) {
    open.value = false;
    await router.push({ ...updateLocation, query: { ...updateLocation.query, review: scope } });
    return;
  }
  working.value = true;
  try {
    const job = await applyPlan(plan);
    noteSummary({ ...summary.value, job });
    open.value = false;
    await router.push(updateLocation);
  } catch {
    // The Manager may have accepted the request before the connection closed.
    // Read back the job. Do not submit it again.
    await read(false);
    if (!ongoing(view.value?.job)) error.value ||= t("请在更新中心核对更新记录");
  } finally { working.value = false; }
}
</script>

<template>
  <v-menu v-model="open" location="bottom end" :close-on-content-click="false" :offset="8">
    <template #activator="{ props }">
      <button type="button" v-bind="props" v-rr-tip="t('更新中心')" :aria-label="t('更新中心')" class="home-update">
        <v-icon icon="mdi-cloud-download-outline" />
        <span v-if="summary.count" class="update-number">{{ summary.count }}</span>
      </button>
    </template>
    <v-card width="318" max-width="calc(100vw - 32px)" class="quick-update pa-4" rounded="lg">
      <div class="d-flex align-center justify-space-between">
        <strong>{{ t("更新中心") }}</strong>
        <v-btn size="small" variant="text" icon="mdi-refresh" :aria-label="t('检查更新')" v-rr-tip="t('检查更新')" :loading="working" :disabled="view?.readOnly || ongoing(view?.job)" @click="read(true)" />
      </div>
      <p v-if="error || view?.error" role="alert">{{ t(error || view?.error || "") }}</p>
      <template v-else-if="view">
        <p v-if="ongoing(view.job)">{{ t(view.job?.message || "") }}</p>
        <p v-else-if="!view.valid">{{ t("尚未检查更新") }}</p>
        <p v-else-if="!view.count && pinnedUpdates(view)">{{ t("{n} 个已固定的插件有新版。").replace("{n}", String(pinnedUpdates(view))) }}</p>
        <p v-else-if="!view.count">{{ t("当前没有可用更新") }}</p>
        <template v-else>
          <p>{{ t(view.plans.all.releaseId ? "空闲时重启 RabiRoute" : "插件将在空闲时生效") }}</p>
          <template v-for="scope in scopes" :key="scope">
            <v-btn v-if="total(view.plans[scope]) && !view.plans[scope].blocked" block :color="scope === 'all' ? 'primary' : undefined"
              :variant="scope === 'all' ? 'flat' : 'tonal'" class="mb-2" :disabled="working || view.readOnly" @click="install(scope)">
              {{ t(actions[scope]) }} · {{ total(view.plans[scope]) }}
            </v-btn>
          </template>
        </template>
      </template>
      <v-btn v-if="!view?.valid && !view?.readOnly && !ongoing(view?.job)" block variant="tonal" color="primary" :loading="working" @click="read(true)">{{ t("检查更新") }}</v-btn>
      <v-btn :to="updateLocation" block variant="text" append-icon="mdi-chevron-right" class="mt-1" @click="open = false">{{ t("打开更新中心") }}</v-btn>
    </v-card>
  </v-menu>
</template>

<style scoped>
.home-update { position: relative; }
.update-number { position: absolute; min-width: 16px; padding: 0 4px; top: -4px; right: -4px; border-radius: 10px; font-size: 11px; line-height: 16px; font-weight: 700; color: var(--rr-on-accent-strong); background: var(--rr-accent-strong); }
.quick-update p { margin: 8px 0 14px; color: var(--rr-muted); font-size: .875rem; }
</style>
