<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "../i18n/index";

const props = defineProps<{ text: string }>();
const { t } = useI18n();
const helpText = computed(() => t(props.text));
</script>

<template>
  <v-tooltip :text="helpText" location="top" max-width="300">
    <template #activator="{ props }">
      <v-icon v-bind="props" icon="mdi-help-circle-outline" size="16" tabindex="0"
        role="img" :aria-label="helpText" class="text-medium-emphasis" @click.stop />
    </template>
  </v-tooltip>
</template>
