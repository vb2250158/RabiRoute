<script setup lang="ts">
import { computed, ref, onMounted, onBeforeUnmount, watch } from "vue";
import { useI18n } from "../i18n/index";
import CodexPlan from "./CodexPlan.vue";
import type { QuotaAccount } from "./modelQuotaPresentation";
import ChatContent from "./ChatContent.vue";

const props = defineProps<{ accountId: string; name: string; account?: QuotaAccount; readonly?: boolean }>();
const { isEnglish } = useI18n();
const label = (zh: string, en: string) => isEnglish.value ? en : zh;
// The parent keys the row by stable account ID, independent of filter and sort order.
const key = "rabiroute.codex.quota.note.v1:" + props.accountId;
const note = ref("");
const draft = ref("");
const editing = ref(false);
const readStatus = ref<"loading" | "slow" | "failed">();
const saveFailed = ref(false);
const denied = ref(false);
const localOnly = computed(() => label("备注仅限本机，请在目标电脑用 localhost 打开。", "Notes are local only. Open localhost on the target computer."));
const conflict = ref(false);
watch(editing, open => {
  if (open) return;
  draft.value = "";
  if (conflict.value && !denied.value && !reading) void read();
});

const url = "/api/model-services/codex-subscription-accounts/" + encodeURIComponent(props.accountId) + "/note";
const changed = "rabi:quota-note:" + key;
const editRequested = ref(false);
const saving = ref(false);
const busy = computed(() => editRequested.value || saving.value);
const legacy = ref("");
let revision = "";
let identity: { applicationGenerationId:string; managerInstanceId:string };
let reading: AbortController | undefined;
async function read() {
  if (editing.value) return;
  reading?.abort();
  const controller = reading = new AbortController();
  const { signal } = controller;
  readStatus.value = undefined;
  const loading = setTimeout(() => { readStatus.value = "loading"; }, 600);
  const slow = setTimeout(() => { readStatus.value = "slow"; }, 15_000);
  const deadline = setTimeout(() => {
    controller.abort();
    reading = undefined;
    editRequested.value = false;
    readStatus.value = "failed";
  }, 60_000);
  function clearTimers() {
    clearTimeout(loading);
    clearTimeout(slow);
    clearTimeout(deadline);
  }
  signal.addEventListener("abort", clearTimers, { once: true });
  try {
    const response = await fetch(url, { cache:"no-store", signal });
    if (signal.aborted) return;
    if (response.status === 401 || response.status === 403) {
      denied.value = true;
      note.value = "";
      return;
    }
    if (!response.ok) throw Error();
    const { data } = await response.json();
    if (signal.aborted) return;
    if (typeof data?.markdown !== "string" || !data.revision || !data.identity) throw Error();
    identity = data.identity;
    revision = data.revision;
    try { legacy.value = localStorage.getItem(key) ?? ""; } catch { legacy.value = ""; }
    note.value = revision === "0" ? legacy.value : data.markdown;
    denied.value = false;
    if (editRequested.value) {
      draft.value = note.value;
      saveFailed.value = conflict.value = false;
      editing.value = true;
    }
  } catch {
    if (!signal.aborted) readStatus.value = "failed";
  } finally {
    clearTimers();
    if (reading === controller) {
      reading = undefined;
      editRequested.value = false;
      if (readStatus.value !== "failed") readStatus.value = undefined;
    }
  }
}
function retryRead() {
  if (!denied.value && (readStatus.value === "failed" || readStatus.value === "slow")) return read();
}
function refreshNote() {
  if (editing.value) conflict.value = true;
  else void read();
}
onMounted(() => {
  void read();
  window.addEventListener(changed, refreshNote);
  window.addEventListener("rabi:codex-notes-synced", refreshNote);
});
onBeforeUnmount(() => {
  reading?.abort();
  reading = undefined;
  editRequested.value = false;
  window.removeEventListener(changed, refreshNote);
  window.removeEventListener("rabi:codex-notes-synced", refreshNote);
});
function edit() {
  if (busy.value || editing.value || denied.value || props.readonly) return;
  // Join an in-flight read. Only the latest successful response may open the editor.
  editRequested.value = true;
  if (!reading) return read();
}
async function save() {
  if (busy.value || denied.value || conflict.value || !editing.value) return;
  saving.value = true;
  try {
    const markdown = draft.value.trim() ? draft.value : "";
    const response = await fetch(url, { method:"PUT", headers:{
      "Content-Type":"application/json",
      "x-rabiroute-expected-application-generation-id":identity.applicationGenerationId,
      "x-rabiroute-expected-manager-instance-id":identity.managerInstanceId
    }, body:JSON.stringify({revision,markdown}) });
    if (response.status === 401 || response.status === 403) { denied.value = true; note.value = ""; return; }
    if (response.status === 409) { conflict.value = true; return; }
    if (!response.ok || (await response.json()).data?.markdown !== markdown) throw Error();
    try {
      if (legacy.value && markdown.includes(legacy.value) && localStorage.getItem(key) === legacy.value)
        localStorage.removeItem(key);
    } catch { /* Keep the local copy when storage is unavailable. */ }
    note.value = markdown;
    saveFailed.value = false;
    editing.value = false;
    window.dispatchEvent(new Event(changed));
  } catch { saveFailed.value = true; }
  finally { saving.value = false; }
}
</script>

<template>
  <div class="quota-identity">
    <div class="quota-heading">
      <strong v-if="readonly || denied" class="quota-owner">{{ name }}</strong>
      <button v-else type="button" class="model-quota-account-name" :disabled="busy" :title="label('编辑 Markdown 备注','Edit Markdown note')" @click="edit"><strong>{{ name }}</strong></button>
      <CodexPlan v-if="!readonly" :account="account" />
      <div v-if="!readonly" class="note-actions">
        <v-btn variant="text" color="primary" size="x-small" prepend-icon="mdi-pencil-outline" :disabled="denied || busy" :loading="editRequested"
          :aria-label="label('编辑备注', 'Edit note') + ' · ' + name" @click="edit">{{ label("编辑", "Edit") }}</v-btn>
        <slot name="actions" :busy="busy || editing" />
      </div>
    </div>
    <ChatContent v-if="note" class="quota-note" :text="note" />
    <span v-if="denied && !editing" class="text-caption">{{ localOnly }}</span>
    <div v-else-if="readStatus && !editing" class="text-caption" role="status">
      <span v-if="readStatus === 'failed'" class="text-error">{{ label("无法读取备注", "Could not read note") }}</span>
      <span v-else>{{ label("正在读取备注…", "Loading note…") }}</span>
      <v-btn v-if="readStatus !== 'loading'" variant="text" size="x-small" color="primary"
        :aria-label="label('重新读取备注', 'Reload note') + ' · ' + name" @click="retryRead">{{ label("重新读取", "Reload") }}</v-btn>
    </div>
    <v-dialog v-if="!readonly" :persistent="busy" v-model="editing" max-width="560" scrollable :aria-label="label('编辑备注', 'Edit note')">
      <v-card :title="label('编辑备注', 'Edit note')">
        <v-card-text>
          <div class="quota-owner mb-4">{{ name }}</div>
          <v-textarea v-model="draft" :readonly="denied" autofocus rows="4" auto-grow max-rows="9" variant="outlined"
            :label="label('备注 · Markdown 源码', 'Note · Markdown source')" persistent-hint
            :placeholder="label('**主账号** · [管理页面](https://example.com)', '**Primary** · [Dashboard](https://example.com)')"
            :hint="label('以明文 Markdown 保存在 RabiPC 本机，清空后保存可清除内容。', 'Plain Markdown on this RabiPC. Save an empty note to clear it.')"
            @keydown.ctrl.enter.prevent="save" @keydown.meta.enter.prevent="save" />
          <template v-if="draft.trim()">
            <div class="mt-4 mb-1 text-caption">{{ label("预览", "Preview") }}</div>
            <ChatContent class="quota-note" :text="draft" />
          </template>
          <p v-if="denied" class="text-error mt-3" role="alert">{{ localOnly }}</p>
          <p v-else-if="saveFailed || conflict" class="text-error mt-3" role="alert">{{ conflict
            ? label("备注已在其他页面更新，请取消后重新编辑。", "Note changed elsewhere. Cancel and reopen to edit.")
            : label("无法保存到 RabiPC，请检查连接和写入权限。", "Check RabiPC connectivity and write access.") }}</p>
        </v-card-text>
        <v-card-actions>
          <v-spacer />
          <v-btn :disabled="busy" @click="editing = false">{{ label("取消", "Cancel") }}</v-btn>
          <v-btn color="primary" variant="flat" :disabled="denied || conflict || busy" @click="save">{{ label("保存", "Save") }}</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </div>
</template>

<style scoped>
.quota-identity { min-width: 0; }
.quota-heading { display:flex; align-items:center; flex-wrap:wrap; gap:2px 6px; }
.note-actions { display:flex; align-items:center; flex-wrap:wrap; gap:4px; }
.model-quota-account-name, .quota-owner { color:var(--rr-text); overflow-wrap:anywhere; min-width:0; }
.model-quota-account-name { text-align:start; cursor:pointer; }
.model-quota-account-name:is(:hover,:focus-visible) { color:var(--rr-accent); text-decoration:underline; text-underline-offset:3px; }
.quota-note { margin-top:4px; font-size:var(--rr-text-sm); line-height:1.55; color:var(--rr-text); max-height:12em; overflow:auto; }
</style>
