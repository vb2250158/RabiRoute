<script setup lang="ts">
import { computed } from "vue";
import AgentAvatar from "../../../../../ribiwebgui/src/components/AgentAvatar.vue";

type AgentOption = {
  title: string;
  value: string;
  provider: string;
  props: { disabled: boolean };
};

const props = defineProps<{ modelValue: string | null; items: AgentOption[] }>();
const emit = defineEmits<{ "update:modelValue": [value: string | null] }>();
const selected = computed(() => props.items.find(item => item.value === props.modelValue));
</script>

<template>
  <v-autocomplete
    :model-value="modelValue"
    :items="items"
    item-title="title"
    item-value="value"
    label="主控 Agent"
    density="compact"
    hide-details
    @update:model-value="emit('update:modelValue', $event)"
  >
    <template v-if="selected" #prepend-inner>
      <AgentAvatar :provider="selected.provider" :size="22" class="me-2" aria-hidden="true" />
    </template>
    <template #item="{ item, props: itemProps }">
      <v-list-item v-bind="itemProps">
        <template #prepend>
          <AgentAvatar :provider="item.raw.provider" :size="24" class="me-3" aria-hidden="true" />
        </template>
      </v-list-item>
    </template>
  </v-autocomplete>
</template>
