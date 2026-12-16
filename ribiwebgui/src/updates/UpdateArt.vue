<script setup lang="ts">
import { webBrandIconUrl } from "../webRelease";
const icon = webBrandIconUrl();
</script>

<template>
<svg class="uc-art" viewBox="0 0 490 205" preserveAspectRatio="xMaxYMid meet" aria-hidden="true">
    <defs>
    <linearGradient id="uh-sky" x1=".5" y1=".8" x2=".5" y2="0"><stop stop-color="var(--uc-mint)"/><stop offset="1" stop-color="var(--uc-glaze)"/></linearGradient>
    <linearGradient id="uh-main" x1="0" y1="0" x2="1" y2="1"><stop stop-color="var(--uc-bright)"/><stop offset=".8" stop-color="var(--uc-deep)"/></linearGradient>
    <linearGradient id="uh-box" x1="0" x2=".5" y2="1"><stop stop-color="var(--uc-box-light)"/><stop offset="1" stop-color="var(--uc-box)"/></linearGradient>
    <g id="uh-star" fill="currentColor"><path d="M0-8Q1-1 7 0Q1 1 0 8Q-1 1-7 0Q-1-1 0-8"/></g>
    <path id="uh-cloud" d="M0 23Q2 13 16 13C21-4 47-5 52 13Q64 12 69 23Z"/>
    </defs>
    <circle fill="var(--uc-sun)" cx="397" cy="71" r="33"/>
    <g fill="var(--cloud)"><use href="#uh-cloud" transform="translate(345 69) scale(1.38 .82)" opacity=".8"/><use href="#uh-cloud" transform="translate(111 41) scale(1 .64)" opacity=".96"/>
    <use href="#uh-cloud" transform="translate(32 101) scale(.63 .44)" opacity=".72"/></g>
    <path fill="var(--uc-haze)" d="M0 194Q66 156 118 163T261 157Q304 129 369 139T490 114V205H0Z"/>
    <path fill="url(#uh-sky)" d="M16 205Q135 140 211 177T400 155Q455 130 490 136V205Z"/>
    <path fill="var(--uc-far)" opacity=".74" d="M173 205Q228 168 303 180T441 163Q479 148 490 151V205Z"/>
    <path fill="none" stroke="var(--uc-lake)" stroke-width="1.4" stroke-linecap="round" stroke-dasharray="3 6" d="M5 142C75 115 161 172 177 114C184 87 132 100 150 128C183 175 218 101 263 132"/>
    <g fill="var(--cloud)"><use href="#uh-cloud" transform="translate(366 123) scale(.92 .55)"/><use href="#uh-cloud" transform="translate(82 168) scale(1.7 .92)" opacity=".85"/></g>
    <g color="var(--uc-light)"><use href="#uh-star" transform="translate(210 59) scale(.94)"/><use href="#uh-star" transform="translate(359 108) scale(.9)"/><use href="#uh-star" transform="translate(164 80) scale(.53)"/></g>
    <g color="var(--uc-sun)"><use href="#uh-star" transform="translate(332 30) scale(.83)"/><use href="#uh-star" transform="translate(193 142) scale(1.16)"/></g>
    <g fill="none" stroke="var(--uc-lake)" stroke-width="1.7" stroke-linecap="round" opacity=".8">
    <path d="M73 74h25m-12 6h31m297 29h45m-24 6h15M225 104l-15 5m20 1-10 3M372 47q4-4 9 0 3-6 9-5"/></g>
    <ellipse cx="309" cy="187" rx="53" ry="6" fill="var(--uc-lake)" opacity=".24"/>
    <g transform="translate(279 83) rotate(-11)">
    <g fill="none" stroke="var(--uc-cord)" stroke-width="1.45" stroke-linecap="round"><path d="M-72-12L-29 42M-38-10L-19 44M-1-10L5 43M35-10L18 45M72-10L32 47"/></g>
    <path d="M-73-10C-73-49 -43-74 0-74C43-74 73-49 73-10Q56-23 38-10Q20-23 0-10Q-18-23-38-10Q-56-23-73-10Z" fill="url(#uh-main)"/>
    <path d="M-38-10Q-20-23 0-10Q20-23 38-10C39-45 21-74 0-74C-21-74-39-45-38-10" fill="var(--uc-stripe)"/>
    <path d="M-73-10Q-54-21-38-10C-38-45-22-74 0-74C-32-73-70-55-73-10" fill="var(--uc-bright)"/>
    <path d="M-13-11Q0-20 13-11C14-45 8-74 0-74C-8-74-14-45-13-11" fill="url(#uh-main)"/>
    <path d="M-68-35Q-45-75 0-74C37-73 64-55 72-22C53-52 24-56 0-56C-24-56-45-51-68-35" fill="var(--uc-shine)" opacity=".23"/>
    <path d="M-73-10Q-56-23-38-10Q-18-23 0-10Q20-23 38-10Q56-23 73-10" fill="none" stroke="var(--uc-deep)" stroke-width="2.4" stroke-linecap="round"/>
    <g transform="translate(0 40)">
    <path d="M-34 4L-18-6L34-6L19 4Z" fill="var(--uc-box-light)"/>
    <path d="M18 4L34-6V34L18 46Z" fill="var(--uc-box-edge)"/>
    <path d="M-34 4H19V46H-31Q-34 46-34 43Z" fill="url(#uh-box)"/>
    <path d="M-15 4L1-6H13L-3 4V16L-7 14L-11 16L-15 14Z" fill="var(--uc-paper)"/>
    <path d="M19 9L34-1" stroke="var(--uc-box)" stroke-width="3"/><rect x="-22" y="18" width="26" height="22" rx="4" fill="var(--uc-paper)" />
    <image :href="icon" x="-18" y="19" width="18" height="19"/>
    <path stroke="var(--uc-box-edge)" stroke-width="1.6" stroke-linecap="round" d="M8 38h5M8 34h5"/>
    </g></g>
    <g fill="var(--cloud)"><use href="#uh-cloud" transform="translate(383 163) scale(1.89 1.59)"/><use href="#uh-cloud" transform="translate(335 182) scale(1.49 1.1)"/></g>
   </svg>
</template>

<style scoped>
.uc-art {
  pointer-events: none;
  --uc-mint: var(--rr-accent-surface);
  --uc-glaze: var(--rr-surface);
  --uc-deep: var(--rr-accent-strong);
  --uc-bright: color-mix(in srgb, var(--rr-accent) 78%, var(--rr-illustration-cloud));
  --uc-box: var(--rr-illustration-peach);
  --uc-box-edge: color-mix(in srgb, var(--rr-illustration-peach) 65%, var(--rr-heading));
  --uc-box-light: color-mix(in srgb, var(--rr-illustration-peach) 52%, var(--rr-illustration-sun));
  --uc-sun: var(--rr-illustration-sun);
  --cloud: var(--rr-illustration-cloud);
  --uc-haze: color-mix(in srgb, var(--rr-accent-surface) 74%, var(--rr-surface));
  --uc-far: color-mix(in srgb, var(--rr-accent) 14%, var(--rr-accent-surface));
  --uc-lake: color-mix(in srgb, var(--rr-accent) 35%, var(--rr-accent-surface));
  --uc-light: color-mix(in srgb, var(--rr-accent) 60%, var(--rr-illustration-cloud));
  --uc-cord: var(--rr-accent-text);
  --uc-stripe: var(--rr-illustration-cloud);
  --uc-shine: var(--rr-illustration-cloud);
  --uc-paper: var(--rr-illustration-cloud);
}
</style>
