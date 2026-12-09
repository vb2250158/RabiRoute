<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "../i18n/index";
import type { ModelLibraryCapability } from "./modelLibraryPresentation";

type CliModel = { id: string; label: string };
type Tag = {
  key: string;
  label: string;
  icon?: string;
  modelId?: string;
  ability?: ModelLibraryCapability;
};
const props = defineProps<{
  name: string;
  abilities: readonly ModelLibraryCapability[];
  cli?: { count: string; models?: readonly CliModel[] };
}>();
const emit = defineEmits<{
  ability: [ability: ModelLibraryCapability, event: Event];
  cliDetails: [modelId: string | undefined, event: Event];
}>();
const { isEnglish } = useI18n();
const moreLabel = computed(() => isEnglish.value ? "View all model tags" : "查看全部模型标签");
const tags = computed<Tag[]>(() => [
  ...props.abilities.map(ability => ({
    key: `ability:${ability.id}`, label: ability.label, icon: ability.icon, ability
  })),
  ...(props.cli ? [
    { key: "model-count", label: props.cli.count, icon: "mdi-format-list-bulleted" },
    ...(props.cli.models ?? []).map(model => ({ key: `model:${model.id}`, label: model.label, modelId: model.id }))
  ] : [])
]);
const container = ref<HTMLElement>();
const visibleCount = ref<number>();
const hasOverflow = computed(() => visibleCount.value !== undefined && visibleCount.value < tags.value.length);
const open = ref(false);
let observer: ResizeObserver | undefined;
let frame: number | undefined;

function measure() {
  frame = undefined;
  const root = container.value;
  if (!root?.clientWidth) return;
  const chips = Array.from(root.querySelectorAll<HTMLElement>("[data-model-tag]"));
  let count = chips.findIndex(chip => chip.offsetTop + chip.offsetHeight > root.clientHeight + 1);
  if (count < 0) {
    visibleCount.value = undefined;
    return;
  }
  const more = root.querySelector<HTMLElement>(".model-tags-more");
  if (more) {
    const rtl = getComputedStyle(root).direction === "rtl";
    const moreBox = more.getBoundingClientRect();
    const gap = Number.parseFloat(getComputedStyle(root).columnGap) || 0;
    while (count > 0) {
      const chip = chips[count - 1]!.getBoundingClientRect();
      const overlaps = rtl ? chip.left < moreBox.right + gap : chip.right > moreBox.left - gap;
      if (chip.bottom <= moreBox.top + 1 || !overlaps) break;
      count--;
    }
  }
  visibleCount.value = count;
}

function scheduleMeasure() {
  if (container.value && frame === undefined) frame = requestAnimationFrame(measure);
}

function selectTag(tag: Tag, event: Event) {
  if (tag.ability) emit("ability", tag.ability, event);
  else emit("cliDetails", tag.modelId, event);
}

watch(tags, scheduleMeasure, { flush: "post" });
onMounted(() => {
  observer = new ResizeObserver(scheduleMeasure);
  if (container.value) observer.observe(container.value);
  void document.fonts.ready.then(scheduleMeasure);
  scheduleMeasure();
});
onBeforeUnmount(() => {
  observer?.disconnect();
  if (frame !== undefined) cancelAnimationFrame(frame);
});
</script>

<template>
  <div ref="container" class="model-tags">
    <v-chip v-for="(tag, index) in tags" :key="tag.key" tag="button" type="button" size="small" variant="tonal"
      data-model-tag class="model-tag" :class="{ 'model-tag-hidden': visibleCount !== undefined && index >= visibleCount }"
      :prepend-icon="tag.icon" :title="tag.modelId || tag.label" aria-haspopup="dialog" @click="selectTag(tag, $event)">
      {{ tag.label }}
    </v-chip>
    <v-dialog v-model="open" max-width="600" scrollable :aria-label="`${name} · ${moreLabel}`">
      <template #activator="{ props: activator }">
        <v-chip v-bind="activator" tag="button" type="button" size="small" variant="tonal"
          class="model-tags-more" :class="{ 'model-tag-hidden': !hasOverflow }" :title="moreLabel" :aria-label="moreLabel">…</v-chip>
      </template>
      <v-card :title="name" :subtitle="isEnglish ? 'Model tags' : '模型标签'">
        <v-card-text class="model-tags-dialog">
          <v-chip v-for="tag in tags" :key="tag.key" tag="button" type="button" size="small" variant="tonal"
            :prepend-icon="tag.icon" :title="tag.modelId || tag.label" aria-haspopup="dialog"
            @click="selectTag(tag, $event)">{{ tag.label }}</v-chip>
        </v-card-text>
        <v-card-actions><v-spacer /><v-btn variant="text" @click="open = false">{{ isEnglish ? "Close" : "关闭" }}</v-btn></v-card-actions>
      </v-card>
    </v-dialog>
  </div>
</template>

<style scoped>
.model-tags {
  --model-tag-height: 24px;
  --model-tag-gap: 5px;
  position: relative;
  display: flex;
  flex-wrap: wrap;
  align-content: start;
  gap: var(--model-tag-gap);
  max-height: calc(3 * var(--model-tag-height) + 2 * var(--model-tag-gap));
  overflow: hidden;
}
.model-tag, .model-tags-more { height: var(--model-tag-height); max-width: 100%; }
.model-tag :deep(.v-chip__content) { display: block; overflow: hidden; text-overflow: ellipsis; }
.model-tag-hidden { visibility: hidden; }
.model-tags-more {
  position: absolute;
  inset-inline-end: 0;
  bottom: 0;
  inline-size: 32px;
  justify-content: center;
  font-weight: 700;
}
.model-tags :deep(button:focus-visible), .model-tags-dialog :deep(button:focus-visible) { outline: 2px solid var(--rr-accent); outline-offset: -2px; }
.model-tags-dialog { display: flex; flex-wrap: wrap; align-content: start; gap: 6px; }
.model-tags-dialog :deep(.v-chip) { max-width: 100%; height: auto; min-height: 24px; }
.model-tags-dialog :deep(.v-chip__content) { white-space: normal; overflow-wrap: anywhere; }
</style>
