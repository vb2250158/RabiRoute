<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "../../i18n/index";
import { confirmDialogState, settleConfirmDialog } from "./confirmDialog";

const { t } = useI18n();
const options = computed(() => confirmDialogState.options);
const tone = computed(() => options.value?.tone ?? "default");
const titleId = "rr-confirm-title";
const messageId = "rr-confirm-message";

function close(accepted: boolean): void {
  settleConfirmDialog(accepted);
}
</script>

<template>
  <v-dialog
    :model-value="confirmDialogState.open"
    max-width="440"
    transition="rr-pop"
    :aria-labelledby="titleId"
    :aria-describedby="messageId"
    @update:model-value="value => { if (!value && confirmDialogState.open) close(false); }"
  >
    <v-card v-if="options" class="rr-confirm" :class="`rr-confirm--${tone}`">
      <v-card-title :id="titleId" class="rr-confirm__title">{{ options.title }}</v-card-title>
      <v-card-text :id="messageId" class="rr-confirm__message">{{ options.message }}</v-card-text>
      <v-card-actions class="rr-confirm__actions">
        <v-btn variant="text" @click="close(false)">{{ options.cancelText || t("取消") }}</v-btn>
        <v-btn :color="tone === 'danger' ? 'error' : 'secondary'" variant="flat" @click="close(true)">{{ options.confirmText || t("确认") }}</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>
