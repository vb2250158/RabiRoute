<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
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
const questions = ref<boolean>();
const savingQuestions = ref(false);
const questionError = ref("");
async function updateQuestions(enabled?: boolean) {
  if (savingQuestions.value) return;
  savingQuestions.value = true;
  try {
    const response = await fetch("/api/desktop/agent-questions", enabled === undefined ? {} : {
      method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled })
    });
    const result = await response.json();
    if (!response.ok || typeof result.data?.enabled !== "boolean") throw new Error(result.message || response.statusText);
    questions.value = result.data.enabled;
    questionError.value = "";
  } catch (cause) {
    questionError.value = userFacingError(cause);
  } finally {
    savingQuestions.value = false;
  }
}
onMounted(() => { void preference(); void updateQuestions(); });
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
  <v-card class="app-card glass-card section-card" data-settings-anchor="agent-questions"
    data-label="Agent 待答" data-icon="mdi-comment-question-outline">
    <div class="section-title-row compact-row">
      <div>
        <div class="section-title">{{ translateText('Agent 待答') }}</div>
        <div class="section-note">{{ translateText('收到问题时弹出小窗，直接选择或输入回答。') }}</div>
      </div>
      <v-switch :model-value="questions" :aria-label="translateText('Agent 待答')" color="success" inset hide-details
        :loading="savingQuestions" :disabled="savingQuestions || questions === undefined"
        @update:model-value="updateQuestions($event === true)" />
    </div>
    <v-alert v-if="questionError" type="error" density="compact">{{ questionError }}
      <v-btn variant="text" :disabled="savingQuestions" @click="updateQuestions()">重试</v-btn>
    </v-alert>
  </v-card>
</template>
