<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, useId } from "vue";
import { createRunningWaterPaths, frontWaterWavelength } from "./workbenchRunningWater";

const surface = ref<HTMLSpanElement>();
const svg = ref<SVGSVGElement>();
const rearFill = ref<SVGPathElement>();
const rearEdge = ref<SVGPathElement>();
const frontFill = ref<SVGPathElement>();
const frontEdge = ref<SVGPathElement>();
const crestHighlight = ref<SVGLinearGradientElement>();
const fillGradientId = useId();
const crestGradientId = useId();
const minimumVisibleFraction = .01;
let width = 0, height = 0;
let rearPaths: ReturnType<typeof createRunningWaterPaths> | undefined;
let frontPaths: ReturnType<typeof createRunningWaterPaths> | undefined;
let visible = false;
let animationFrame: number | undefined;
let resizeObserver: ResizeObserver | undefined;
let intersectionObserver: IntersectionObserver | undefined;
let reducedMotion: MediaQueryList | undefined;

function draw(time: number) {
  if (!rearPaths || !frontPaths) return;
  const seconds = time / 1000;
  const rear = rearPaths(seconds);
  const front = frontPaths(seconds);
  rearFill.value?.setAttribute("d", rear.fill);
  rearEdge.value?.setAttribute("d", rear.edge);
  frontFill.value?.setAttribute("d", front.fill);
  frontEdge.value?.setAttribute("d", front.edge);
  crestHighlight.value?.setAttribute("gradientTransform", `translate(${front.crestHighlightOffset.toFixed(1)} 0)`);
}

function drawFrame(time: number) {
  draw(time);
  animationFrame = requestAnimationFrame(drawFrame);
}

function stopAnimation() {
  if (animationFrame !== undefined) cancelAnimationFrame(animationFrame);
  animationFrame = undefined;
}

function updateAnimation() {
  if (reducedMotion?.matches) draw(0);
  if (!visible || document.hidden || reducedMotion?.matches) {
    stopAnimation();
  } else if (animationFrame === undefined) {
    animationFrame = requestAnimationFrame(drawFrame);
  }
}

onMounted(() => {
  const element = surface.value;
  if (!element) return;
  reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  reducedMotion.addEventListener("change", updateAnimation);
  document.addEventListener("visibilitychange", updateAnimation);
  const resize = () => {
    const nextWidth = element.clientWidth, nextHeight = element.clientHeight;
    if (width === nextWidth && height === nextHeight) return;
    width = nextWidth;
    height = nextHeight;
    rearPaths = width && height ? createRunningWaterPaths(width, height, "rear") : undefined;
    frontPaths = width && height ? createRunningWaterPaths(width, height, "front") : undefined;
    svg.value?.setAttribute("viewBox", `0 0 ${width || 1} ${height || 1}`);
    draw(reducedMotion?.matches ? 0 : performance.now());
  };
  resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(element);
  resize();
  // A clipped card can touch the viewport with intersectionRatio === 0.
  // Observe the same positive threshold that starts the animation so panning in restarts it.
  intersectionObserver = new IntersectionObserver(([entry]) => {
    visible = !!entry?.isIntersecting && entry.intersectionRatio >= minimumVisibleFraction;
    updateAnimation();
  }, { threshold: minimumVisibleFraction });
  intersectionObserver.observe(element);
});

onBeforeUnmount(() => {
  stopAnimation();
  resizeObserver?.disconnect();
  intersectionObserver?.disconnect();
  reducedMotion?.removeEventListener("change", updateAnimation);
  document.removeEventListener("visibilitychange", updateAnimation);
});
</script>

<template>
  <span ref="surface" class="node-running-water" aria-hidden="true">
    <svg ref="svg" class="water-surface">
      <defs>
        <linearGradient :id="fillGradientId" x2="0%" y2="100%">
          <stop offset="0%" stop-color="currentColor" stop-opacity=".43" />
          <stop offset="16%" stop-color="currentColor" stop-opacity=".27" />
          <stop offset="100%" stop-color="currentColor" stop-opacity=".15" />
        </linearGradient>
        <linearGradient :id="crestGradientId" ref="crestHighlight" class="crest-highlight" gradientUnits="userSpaceOnUse"
          spreadMethod="repeat" x1="0" :x2="frontWaterWavelength" y1="0" y2="0">
          <stop offset="0%" stop-color="currentColor" stop-opacity=".4" />
          <stop offset="31%" stop-color="currentColor" stop-opacity=".55" />
          <stop offset="50%" stop-color="currentColor" stop-opacity=".94" />
          <stop offset="68%" stop-color="currentColor" stop-opacity=".59" />
          <stop offset="100%" stop-color="currentColor" stop-opacity=".4" />
        </linearGradient>
      </defs>
      <path ref="rearFill" fill="currentColor" opacity=".14" />
      <path ref="rearEdge" class="rear-edge" fill="none" />
      <path ref="frontFill" :fill="`url(#${fillGradientId})`" />
      <path ref="frontEdge" class="front-edge" :stroke="`url(#${crestGradientId})`" fill="none" />
    </svg>
  </span>
</template>

<style scoped>
.node-running-water { position:absolute; inset:0; overflow:hidden; border-radius:inherit; pointer-events:none; z-index:-1; }
.water-surface {
  display:block; width:100%; height:100%; overflow:visible;
  color:var(--water-color,var(--rr-accent)); transform:translateY(var(--water-offset,0%));
  transition:transform 640ms cubic-bezier(.2,.65,.3,1), color 240ms ease-out;
}
.rear-edge { stroke:currentColor; stroke-width:.8; opacity:.33; }
.crest-highlight { color:color-mix(in srgb, var(--water-color,var(--rr-accent)) 76%, var(--rr-heading)); }
.front-edge { stroke-width:1.2; }
@media (prefers-reduced-motion: reduce) { .water-surface { transition:none; } }
</style>
