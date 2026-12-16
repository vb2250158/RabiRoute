<script setup lang="ts">
import { computed, ref } from "vue";
import scene from "../../../../../assets/rabi-starlight.json";
import brand from "../../../../../assets/rabiroute-icon.ico?inline";
import type { StartupDesign, ThemePack } from "./market";
import { nativeTheme } from "./visual";

const props = defineProps<{
  design?: StartupDesign; chooseScene?: boolean; t: (label: string) => string;
  pack?: ThemePack | null; theme?: string;
}>();
const remote = ref(false);
const palette = computed(() => {
  const dark = props.theme === "dark" || (props.theme !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
  if (props.pack) {
    try {
      const { colors } = nativeTheme(props.pack, "0".repeat(64), dark);
      return { background: colors.surface, foreground: colors.text, accent: colors.accent };
    } catch { /* The palette editor reports invalid colors when the author saves. */ }
  }
  return dark ? undefined : { background: "#f6f8fb", foreground: "#112033", accent: "#19bfc1" };
});
const effect = computed(() => props.design?.motion ?? "orbit");
const variables = computed(() => {
  const p = palette.value;
  const rgb = p?.background.slice(1).match(/../g)?.map(value => parseInt(value, 16));
  const light = rgb && rgb[0] * .299 + rgb[1] * .587 + rgb[2] * .114 > 143;
  const colors = light ? scene.light : scene.dark;
  return {
    "--sky-bg": p?.background ?? "#121a22", "--sky-text": p?.foreground ?? "#e9f2f7",
    "--sky-hue": p?.accent ?? "#43d4d7", "--sky-space": colors.space, "--sky-blue": colors.cyan,
    "--sky-dust": colors.nebula, "--sky-ink": colors.spark, "--sky-sun": colors.warm,
    "--sky-icon": "url(" + brand + ")", "--sky-period": scene.period + "ms"
  };
});
let seed = 713;
function random() { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; }
const ink = ["var(--sky-space)", "var(--sky-blue)", "var(--sky-dust)", "var(--sky-ink)", "var(--sky-sun)"];
// One whole wavelength per cycle keeps both ribbons continuous at the loop boundary.
const ribbons = [0, 1].map(band => Array.from({ length: 272 }, (_, i) => {
  const x = i * 6 - 810;
  const angle = x * Math.PI / 226;
  const y = (band ? -14 : 10) + 29 * Math.sin(angle + band * 2) + 9 * Math.sin(angle * 2);
  return (i ? "L" : "M") + x + " " + y.toFixed(2);
}).join(" "));
const specks = Array.from({ length: 720 }, () => {
  const x = random() * 864 - 432, y = random() * 435 - 191, strength = random(), tone = random();
  return { x, y, r: .26 + strength * .46, alpha: .16 + .68 * strength ** 2, fill: ink[tone < .18 ? 1 : tone < .4 ? 2 : 3] };
}).filter(s => s.x ** 2 + s.y ** 2 > 5200 && !(Math.abs(s.x) < 128 && s.y > 92 && s.y < 187));
const dust = Array.from({ length: 320 }, () => {
  const a = random() * Math.PI * 2, spread = (random() + random() - 1) * 21;
  return { x: (172 + spread) * Math.cos(a), y: (48 + spread) * Math.sin(a), alpha: random() * .75 };
}).filter(s => s.x ** 2 + s.y ** 2 > 5500);
const tracks = scene.rings.map(([rx, ry, tilt, start, length, width, hue, opacity]) => {
  const path: string[] = [];
  for (let i = 0; i <= 56; i++) {
    const a = (start + length * i / 56) * Math.PI / 180;
    const x = rx * Math.cos(a), y = ry * Math.sin(a);
    path.push((i === 0 || x * x + y * y < 4800 ? "M" : "L") + x.toFixed(2) + " " + y.toFixed(2));
  }
  return { d: path.join(" "), rotate: "rotate(" + tilt + ")", width, tone: ink[hue], opacity: opacity * .58 };
});
</script>

<template>
  <figure class="tw-sky" :class="{ 'sky-none': effect === 'none' }" :style="variables">
    <svg v-if="effect === 'aurora'" class="sky-veil" viewBox="-300 -126 600 360" aria-hidden="true">
      <g transform="skewY(-6.28)" fill="none">
        <g v-for="(d,i) in ribbons" :key="i" class="sky-ribbon" :stroke="ink[i + 1]">
          <path :d="d" stroke-width="31" transform="translate(0 -9)" opacity=".17" class="sky-haze" />
          <path :d="d" stroke-width="9" transform="translate(0 -3)" opacity=".23" class="sky-edge" />
          <path :d="d" stroke-width=".9" opacity=".54" />
        </g>
      </g>
    </svg>
    <div v-if="effect === 'breathe'" class="sky-halo"></div>
    <svg viewBox="-300 -126 600 360" aria-hidden="true">
      <circle v-for="(s, i) in specks" :key="'s'+i" :cx="s.x" :cy="s.y" :r="s.r" :fill="s.fill" :opacity="s.alpha"/>
      <g v-if="effect === 'orbit' || effect === 'none'">
        <path v-for="(p, i) in tracks" :key="i" :d="p.d" :transform="p.rotate" fill="none"
          :stroke="p.tone" :stroke-width="p.width" :opacity="p.opacity"/>
        <g transform="rotate(-14)">
          <circle v-for="(s, i) in dust" :key="i" :cx="s.x" :cy="s.y" r=".57" :opacity="s.alpha" :fill="ink[i % 4 === 0 ? 3 : 1]"/>
          <g transform="scale(1 .279)">
            <g class="sky-orbit">
              <g v-for="(color, index) in [ink[3], ink[1]]" :key="color" :transform="'rotate('+180*index+')'">
                <path d="M119 -124 A172 172 0 0 1 172 0" fill="none" :stroke="color" stroke-width="1.35" opacity=".48"/>
                <g transform="translate(172 0)"><g class="sky-counter">
                  <path class="sky-star" d="M0 -10Q.6 -.5 8 0Q.6 .5 0 10Q-.6 .5 -8 0Q-.6 -.5 0 -10" :fill="color" transform="scale(1 3.58)"/>
                </g></g>
              </g>
            </g>
          </g>
        </g>
      </g>
      <g v-for="([x,y,size,shade,offset], i) in scene.stars" :key="'tip'+i" :transform="'translate('+x+' '+y+') scale('+size+')'">
        <path class="sky-glint" d="M0 -1Q.08 -.08 .82 0Q.08 .08 0 1Q-.08 .08 -.82 0Q-.08 -.08 0 -1" :fill="ink[shade]" :style="{ animationDelay: -offset*3.2+'s' }"/>
      </g>
    </svg>
    <img v-if="design?.icon" class="sky-logo" :src="design.icon" alt="" />
    <span v-else class="sky-logo sky-brand"></span>
    <figcaption>RabiRoute</figcaption>
    <span class="sky-status">{{ t(remote ? '远程设备  ·  连接中…' : '正在启动 RabiRoute…') }}</span>
  </figure>
  <div v-if="chooseScene" class="tw-segment launch-scenes" role="group" :aria-label="t('预览场景')">
    <button type="button" :aria-pressed="!remote" @click="remote = false">{{ t('电脑启动') }}</button>
    <button type="button" :aria-pressed="remote" @click="remote = true">{{ t('远控连接') }}</button>
  </div>
</template>

<style scoped>
.launch-scenes { justify-self:center; max-width:100% }
.tw-sky {
  --sky-cycle: var(--rr-duration-pulse, 3.2s);
  --glow: color-mix(in srgb, var(--sky-hue), var(--sky-blue) 32%);
  --ground: color-mix(in srgb, var(--sky-bg), var(--sky-space) 66%);
  position:relative; isolation:isolate; overflow:hidden; width:100%; aspect-ratio:5/3; container-type:inline-size;
  border-radius:var(--tw-radius, 14px); margin:0; color:var(--sky-text); text-align:center;
  background:
    radial-gradient(ellipse 24% 37% at 50% 35%, color-mix(in srgb,var(--glow) 21%,transparent), transparent),
    radial-gradient(ellipse 50% 40% at 74% 24%, color-mix(in srgb,var(--sky-dust) 30%,transparent), transparent),
    radial-gradient(ellipse 45% 32% at 22% 42%, color-mix(in srgb,var(--glow) 21%,transparent),transparent),var(--ground);
}
.tw-sky > svg { position:absolute; inset:0; width:100%; height:100%; pointer-events:none }
.sky-orbit,.sky-counter { transform-origin:0 0; animation: tw-revolve var(--sky-period) linear infinite }
.sky-counter { animation-direction:reverse }
.sky-star { filter:drop-shadow(0 0 4px var(--sky-ink)) }
.sky-glint { animation:tw-glint var(--sky-cycle) ease-in-out infinite }
.sky-logo { position:absolute; top:17.5%; left:39.5%; width:21%; height:35%; object-fit:contain; pointer-events:none }
.sky-brand { mask:var(--sky-icon) center/contain no-repeat; background:linear-gradient(58deg,var(--glow) 25%,var(--sky-ink) 50%,var(--glow) 75%); background-size:340% 100%; animation:tw-shine var(--sky-cycle) linear infinite }
.tw-sky figcaption,.sky-status { position:absolute; inset-inline:0; line-height:1.2; transform:translateY(-50%); text-align:center }
.tw-sky figcaption { top:69%; font:600 4.84cqw/1.2 "Segoe UI",sans-serif; letter-spacing:-.03em }
.sky-status { top:80.5%; font-size:clamp(10px,2.4cqw,19px); opacity:.79 }
.sky-halo { position:absolute; inset:0 24% 30%; border-radius:50%; background:radial-gradient(closest-side,var(--glow),transparent); animation:tw-halo var(--sky-cycle) ease-in-out infinite }
.sky-veil { mask-image:linear-gradient(90deg,color-mix(in srgb, currentColor 60%, transparent),currentColor 25%,transparent 50%,currentColor 75%,color-mix(in srgb, currentColor 60%, transparent)) }
.sky-haze { filter:blur(11px) }
.sky-edge { filter:blur(4px) }
.sky-ribbon { animation:tw-aurora var(--sky-period) linear infinite }
.sky-ribbon + .sky-ribbon { animation-direction:reverse }
@keyframes tw-aurora { to { transform:translateX(-452px) } }
@keyframes tw-halo { 0%,100% { opacity:.09; transform:scale(.92) } 50% { opacity:.42; transform:scale(1.12) } }
@keyframes tw-revolve { to { transform:rotate(360deg) } }
@keyframes tw-glint { 0%,100% { opacity:.42 } 50% { opacity:1 } }
@keyframes tw-shine { from { background-position:100% 0 } to { background-position:0 0 } }
.tw-sky.sky-none * { animation:none }
@media(prefers-reduced-motion:reduce) { .tw-sky :is(.sky-glint, .sky-brand, .sky-halo, .sky-ribbon) { animation:none } .sky-halo{opacity:.22} }
</style>
