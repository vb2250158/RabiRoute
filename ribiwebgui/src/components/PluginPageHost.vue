<script setup lang="ts">
import { nextTick, onActivated, onMounted, onUnmounted, ref, type Component } from 'vue';
import { onBeforeRouteLeave } from 'vue-router';
import { retainMountedTrustedWebPage } from '../pluginPages';
import { startRouteRender } from '../performance/routeRender';
const props = defineProps<{ component: Component; routeId: string; restoreView?: boolean }>();
const root = ref<HTMLElement>();
let release: (() => void) | undefined;
let viewState: { positions: Array<{ element: HTMLElement; top: number; left: number }>; focus?: HTMLElement } | undefined;
const scrollers = new Set<HTMLElement>();
function trackScroll(event: Event) {
  if (event.target instanceof HTMLElement) scrollers.add(event.target);
}
onMounted(() => {
  release = retainMountedTrustedWebPage(props.routeId);
  if (props.restoreView) root.value?.addEventListener('scroll', trackScroll, true);
});
onBeforeRouteLeave(to => {
  startRouteRender(to);
  if (!props.restoreView) return;
  const positions = [];
  for (const element of scrollers) {
    if (!root.value?.contains(element)) { scrollers.delete(element); continue; }
    const { scrollTop: top, scrollLeft: left } = element;
    if (top || left) positions.push({ element, top, left });
  }
  viewState = {
    positions,
    focus: root.value?.contains(document.activeElement) ? document.activeElement as HTMLElement : undefined
  };
});
onActivated(async () => {
  await nextTick();
  if (!viewState) return;
  for (const { element, top, left } of viewState.positions) {
    if (element.isConnected) { element.scrollTop = top; element.scrollLeft = left; }
  }
  if (viewState.focus?.isConnected) viewState.focus.focus({ preventScroll: true });
  viewState = undefined;
});
// KeepAlive deactivation intentionally retains the original bundle and its resources.
onUnmounted(() => { scrollers.clear(); viewState = undefined; release?.(); release = undefined; });
</script>
<template><div ref="root" style="display: contents"><component :is="component" /></div></template>
