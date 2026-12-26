<script lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, type Ref } from 'vue';

// All mounted messages share the same viewport and ResizeObserver delivery.
// Reading the supplied height avoids one extra layout read per row per frame.
const heights = new Map<Element, Ref<number>>();
const pendingHeights = new Map<Element, number>();
const collapseLimit = ref(288);
let observer: ResizeObserver | undefined;
let frame = 0;
function updateLimit() {
  collapseLimit.value = Math.max(120, Math.min(288, window.innerHeight * .38));
}
function applyHeights() {
  frame = 0;
  for (const [element, value] of pendingHeights) {
    const height = heights.get(element);
    if (height) height.value = value;
  }
  pendingHeights.clear();
}
function observeBody(element: HTMLElement, height: Ref<number>) {
  if (!observer) {
    updateLimit();
    window.addEventListener('resize', updateLimit);
    observer = new ResizeObserver(entries => {
      // Adding a disclosure button changes the observed ancestor's height.
      // Apply all toggles together outside the current resize delivery.
      for (const entry of entries) pendingHeights.set(entry.target, entry.contentRect.height);
      if (!frame) frame = requestAnimationFrame(applyHeights);
    });
  }
  heights.set(element, height);
  observer.observe(element);
  return () => {
    heights.delete(element);
    pendingHeights.delete(element);
    observer?.unobserve(element);
    if (!heights.size) {
      observer?.disconnect();
      observer = undefined;
      cancelAnimationFrame(frame);
      frame = 0;
      window.removeEventListener('resize', updateLimit);
    }
  };
}
</script>

<script setup lang="ts">
import { useI18n } from '../../../../../ribiwebgui/src/i18n/index';
const props=defineProps<{expanded:boolean;truncated?:boolean;loading?:boolean}>();
defineEmits<{toggle:[]}>();
const {t}=useI18n();
const content=ref<HTMLElement>(),height=ref(0),limit=collapseLimit;
const collapsible=computed(()=>Boolean(props.truncated)||height.value>limit.value+1);
let stop: (() => void) | undefined;
onMounted(() => { if (content.value) stop = observeBody(content.value, height); });
onBeforeUnmount(() => stop?.());
</script>
<template>
  <div class="chat-message-body" :class="{'chat-message-collapsed':!expanded}" :style="{'--chat-collapse-height':`${limit}px`}">
    <div class="chat-body-viewport"><div ref="content" class="chat-body-content"><slot /></div></div>
    <v-btn v-if="collapsible" class="chat-body-toggle" variant="text" size="small" :loading="loading" :aria-expanded="expanded" @click="$emit('toggle')">{{t(expanded?'收起':'展开全文')}}</v-btn>
  </div>
</template>
<style scoped>
.chat-message-body,.chat-body-content{min-width:0;}
.chat-message-collapsed>.chat-body-viewport{max-height:var(--chat-collapse-height);overflow:hidden;}
.chat-body-toggle{margin-top:6px;padding-inline:0;min-width:0;color:rgb(var(--v-theme-secondary));}
</style>
