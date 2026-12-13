<script setup lang="ts">
import { computed } from "vue";
import RrIllustration from "./RrIllustration.vue";
import { illustrationForIcon, type RrIllustrationKind } from "./illustrations";

const props = withDefaults(defineProps<{
  title: string;
  description?: string;
  icon?: string;
  illustration?: RrIllustrationKind | "none";
  compact?: boolean;
}>(), { description: "", icon: "mdi-inbox-outline", compact: false });

// Full-size empty states pair a recognizable icon with its illustration; compact ones keep the icon.
const illustrationKind = computed(() => {
  if (props.illustration) return props.illustration === "none" ? undefined : props.illustration;
  return props.compact ? undefined : illustrationForIcon(props.icon);
});
</script>

<template>
  <div class="rr-empty" :class="{ 'rr-empty--compact': compact }" role="status">
    <RrIllustration v-if="illustrationKind" :kind="illustrationKind" :size="compact ? 'compact' : 'default'" />
    <v-icon v-else-if="icon" :icon="icon" class="rr-empty__icon" aria-hidden="true" />
    <p class="rr-empty__title">{{ title }}</p>
    <p v-if="description || $slots.description" class="rr-empty__description">
      <slot name="description">{{ description }}</slot>
    </p>
    <div v-if="$slots.actions" class="rr-empty__actions">
      <slot name="actions" />
    </div>
  </div>
</template>
