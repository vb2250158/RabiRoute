<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { translateText } from "../../../../../../ribiwebgui/src/i18n/index";
import { userFacingError } from "../../../../../../ribiwebgui/src/userFacingError";

const seconds = ref(180);
const draft = ref("");
const invalid = computed(() => !/^\d+$/.test(draft.value) || !Number.isSafeInteger(Number(draft.value)));

type ClickAction = "open" | "compose";
type Widget = {
  id: "agent-overlay" | "agent-questions" | "agent-completion";
  title: string; note: string; icon: string; actionLabel?: string;
  enabled?: boolean; clickAction?: ClickAction; saving: boolean; error: string;
};
const widgets = reactive<Widget[]>([
  { id: "agent-overlay", title: "Agent 动态", note: "在桌面置顶显示各设备的会话进度，点击波形展开列表。",
    icon: "mdi-waveform", actionLabel: "点击任务时", saving: false, error: "" },
  { id: "agent-questions", title: "Agent 待答", note: "收到问题时弹出小窗，直接选择或输入回答。",
    icon: "mdi-comment-question-outline", saving: false, error: "" },
  { id: "agent-completion", title: "任务完成通知", note: "每条任务在屏幕顶部显示 3 秒，点击可继续处理。",
    icon: "mdi-check-circle-outline", actionLabel: "点击通知时", saving: false, error: "" }
]);

function commitRetention(item: Widget) {
  if (invalid.value || item.enabled === undefined) return;
  if (Number(draft.value) === seconds.value) draft.value = String(seconds.value);
  else void preference(item, { enabled: item.enabled, completedRetentionSeconds: Number(draft.value) });
}

function changeAction(item: Widget, value: unknown) {
  if (item.enabled && (value === "open" || value === "compose")) {
    void preference(item, { enabled: item.enabled, clickAction: value });
  }
}

async function preference(item: Widget, update?: { enabled: boolean; clickAction?: ClickAction; completedRetentionSeconds?: number }) {
  if (item.saving) return;
  item.saving = true;
  try {
    const response = await fetch(`/api/desktop/${item.id}`, update ? {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(update)
    } : {});
    const result = await response.json();
    if (!response.ok || typeof result.data?.enabled !== "boolean") throw new Error(result.message || response.statusText);
    item.enabled = result.data.enabled;
    item.clickAction = result.data.clickAction;
    if (item.id === "agent-overlay") {
      seconds.value = result.data.completedRetentionSeconds ?? 180;
      draft.value = String(seconds.value);
    }
    item.error = "";
  } catch (cause) {
    item.error = userFacingError(cause);
  } finally {
    item.saving = false;
  }
}
onMounted(() => { for (const item of widgets) void preference(item); });
</script>

<template>
  <v-card v-for="item in widgets" :key="item.id" class="app-card glass-card section-card"
    :data-settings-anchor="item.id" :data-label="item.title" :data-icon="item.icon">
    <div class="section-title-row compact-row">
      <div>
        <div class="section-title">{{ translateText(item.title) }}</div>
        <div class="section-note">{{ translateText(item.note) }}</div>
      </div>
      <v-switch :model-value="item.enabled" :aria-label="translateText(item.title)" color="success" inset hide-details
        :loading="item.saving" :disabled="item.saving || item.enabled === undefined"
        @update:model-value="preference(item, { enabled: $event === true })" />
    </div>
    <template v-if="item.actionLabel">
      <v-divider class="my-4" />
      <div class="section-title-row compact-row flex-wrap">
        <div class="section-title small-title">{{ translateText(item.actionLabel) }}</div>
        <v-radio-group inline hide-details density="compact" class="flex-grow-0"
          :model-value="item.clickAction" :disabled="item.saving || !item.enabled" :aria-label="translateText(item.actionLabel)"
          @update:model-value="changeAction(item, $event)">
          <v-radio value="open" color="primary" class="me-5" :label="translateText('跳转到原会话')" />
          <v-radio value="compose" color="primary" :label="translateText('打开投递输入框')" />
        </v-radio-group>
      </div>
    </template>
    <template v-if="item.id === 'agent-overlay' && item.enabled !== undefined">
      <v-divider class="my-4" />
      <div class="section-title-row compact-row">
        <div>
          <div class="section-title small-title">{{ translateText('完成后保留时间') }}</div>
          <div class="section-note">{{ translateText('默认 180 秒（3 分钟）。设为 0 时，已完成的任务会一直保留，直到手动清除。') }}</div>
        </div>
        <v-text-field v-model="draft" type="text" inputmode="numeric" :aria-label="translateText('完成后保留时间')"
          :suffix="translateText('秒')" density="compact" variant="outlined" hide-details="auto" width="144" class="flex-grow-0 flex-shrink-0"
          :disabled="item.saving" :error-messages="invalid ? translateText('请输入非负整数') : ''"
          @blur="commitRetention(item)" @keydown.enter.prevent="commitRetention(item)" @keydown.esc.prevent="draft = String(seconds)" />
      </div>
    </template>
    <v-alert v-if="item.error" type="error" density="compact">{{ item.error }}
      <v-btn variant="text" :disabled="item.saving" @click="preference(item)">重试</v-btn>
    </v-alert>
  </v-card>
</template>
