<script setup lang="ts">
import { computed } from "vue";
import { petSlot, petSlotAccepts } from "./petMotion";
import { usePetStudio } from "./petStudioContext";
import PetSlot from "./PetSlot.vue";

const props = defineProps<{
  zoneKey: string;
  title: string;
  icon: string;
  readOnly?: boolean;
  hint?: string;
  emptyText?: string;
  /** Overrides the config-derived list; used for read-only views such as movement. */
  ids?: string[];
}>();

const studio = usePetStudio();
const slot = computed(() => petSlot(studio.config.value, props.zoneKey));
const ids = computed(() => props.ids ?? slot.value.ids);
</script>

<template>
  <PetSlot :zone-key="zoneKey" :title="title" :icon="icon" :ids="ids" :configured="slot.configured" :read-only="readOnly"
    :removable="slot.kind !== 'single'" :hint="hint" :empty-text="emptyText"
    :active-id="studio.activeId.value" :roulette-id="studio.rouletteId.value"
    :accepts="id => petSlotAccepts(studio.config.value, zoneKey, id)"
    :name-of="studio.nameOf" :state-of="id => studio.states.value[id]" :resolve="studio.resolve"
    @drop="(id, index) => studio.drop(zoneKey, id, index)" @remove="id => studio.remove(zoneKey, id)"
    @move="(from, to) => studio.move(zoneKey, from, to)" @preview="studio.preview" @leave="studio.leave" @pin="studio.pin">
    <template #hint><slot name="hint" /></template>
    <template #actions><slot name="actions" /></template>
    <slot />
  </PetSlot>
</template>
