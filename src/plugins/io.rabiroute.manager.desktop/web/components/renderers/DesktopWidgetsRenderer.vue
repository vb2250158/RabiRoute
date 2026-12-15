<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { translateText } from "../../../../../../ribiwebgui/src/i18n/index";
import { userFacingError } from "../../../../../../ribiwebgui/src/userFacingError";

const enabled = ref<boolean>();
const busy = ref(false);
const error = ref("");
const seconds = ref(180);
const draft = ref("");
const invalid = computed(() => !/^\d+$/.test(draft.value) || !Number.isSafeInteger(Number(draft.value)));

async function preference(next?: boolean, completedRetentionSeconds?: number) {
  if (busy.value) return;
  busy.value = true;
  try {
    const response = await fetch("/api/desktop/agent-overlay", next === undefined ? {} : {
      method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: next, completedRetentionSeconds })
    });
    const result = await response.json();
    if (!response.ok || typeof result.data?.enabled !== "boolean") throw new Error(result.message || response.statusText);
    enabled.value = result.data.enabled;
    seconds.value = result.data.completedRetentionSeconds ?? 180;
    draft.value = String(seconds.value);
    error.value = "";
  } catch (cause) {
    error.value = userFacingError(cause);
  } finally {
    busy.value = false;
  }
}

function commitRetention() {
  if (invalid.value || enabled.value === undefined) return;
  if (Number(draft.value) === seconds.value) draft.value = String(seconds.value);
  else void preference(enabled.value, Number(draft.value));
}
type ClickAction = "open" | "compose";
type Toggle = { clickAction?: ClickAction; id: string; title: string; note: string; icon: string; enabled?: boolean; saving: boolean; error: string };
const toggles = reactive<Toggle[]>([
  { id: "agent-questions", title: "Agent 待答", note: "收到问题时弹出小窗，直接选择或输入回答。",
    icon: "mdi-comment-question-outline", saving: false, error: "" },
  { id: "agent-completion", title: "任务完成通知", note: "每条任务在屏幕顶部显示 3 秒，点击可继续处理。",
    icon: "mdi-check-circle-outline", saving: false, error: "" }
]);
async function updateToggle(item: Toggle, enabled?: boolean, clickAction?: ClickAction) {
  if (item.saving) return;
  item.saving = true;
  try {
    const response = await fetch(`/api/desktop/${item.id}`, enabled === undefined ? {} : {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled, clickAction })
    });
    const result = await response.json();
    if (!response.ok || typeof result.data?.enabled !== "boolean") throw new Error(result.message || response.statusText);
    item.enabled = result.data.enabled;
    item.clickAction = result.data.clickAction;
    item.error = "";
  } catch (cause) {
    item.error = userFacingError(cause);
  } finally {
    item.saving = false;
  }
}
onMounted(() => { void preference(); for (const item of toggles) void updateToggle(item); });
</script>

<template>
  <v-card class="app-card glass-card section-card" data-settings-anchor="agent-overlay"
    data-label="Agent 动态" data-icon="mdi-waveform">
    <div class="section-title-row compact-row">
      <div>
        <div class="section-title">{{ translateText('Agent 动态') }}</div>
        <div class="section-note">{{ translateText('在桌面置顶显示各设备的会话进度，点击波形展开列表。') }}</div>
      </div>
      <v-switch :model-value="enabled" :aria-label="translateText('Agent 动态')" color="success" inset hide-details
        :loading="busy" :disabled="busy || enabled === undefined" @update:model-value="preference($event === true)" />
    </div>
    <v-divider class="my-4" />
    <div v-if="enabled !== undefined" class="section-title-row compact-row">
      <div>
        <div class="section-title small-title">{{ translateText('完成后保留时间') }}</div>
        <div class="section-note">{{ translateText('默认 180 秒（3 分钟）。设为 0 时，已完成的任务会一直保留，直到手动清除。') }}</div>
      </div>
      <v-text-field v-model="draft" type="text" inputmode="numeric" :aria-label="translateText('完成后保留时间')"
        :suffix="translateText('秒')" density="compact" variant="outlined" hide-details="auto" width="144" class="flex-grow-0 flex-shrink-0"
        :disabled="busy" :error-messages="invalid ? translateText('请输入非负整数') : ''"
        @blur="commitRetention" @keydown.enter.prevent="commitRetention" @keydown.esc.prevent="draft = String(seconds)" />
    </div>
    <v-alert v-if="error" type="error" density="compact">{{ error }}
      <v-btn variant="text" :disabled="busy" @click="preference()">重试</v-btn>
    </v-alert>
  </v-card>
  <v-card v-for="item in toggles" :key="item.id" class="app-card glass-card section-card"
    :data-settings-anchor="item.id" :data-label="item.title" :data-icon="item.icon">
    <div class="section-title-row compact-row">
      <div>
        <div class="section-title">{{ translateText(item.title) }}</div>
        <div class="section-note">{{ translateText(item.note) }}</div>
      </div>
      <v-switch :model-value="item.enabled" :aria-label="translateText(item.title)" color="success" inset hide-details
        :loading="item.saving" :disabled="item.saving || item.enabled === undefined"
        @update:model-value="updateToggle(item, $event === true)" />
    </div>
    <v-radio-group v-if="item.id === 'agent-completion'" inline hide-details density="compact"
      :model-value="item.clickAction" :disabled="item.saving || !item.enabled" :label="translateText('点击通知时')"
      @update:model-value="value => { if (value === 'open' || value === 'compose') updateToggle(item, item.enabled, value); }">
      <v-radio value="open" :label="translateText('跳转到原会话')" />
      <v-radio value="compose" :label="translateText('打开投递输入框')" />
    </v-radio-group>
    <v-alert v-if="item.error" type="error" density="compact">{{ item.error }}
      <v-btn variant="text" :disabled="item.saving" @click="updateToggle(item)">重试</v-btn>
    </v-alert>
  </v-card>
</template>
