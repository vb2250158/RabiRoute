<script setup lang="ts">
import { useId } from "vue";
const uid = "rr-view-" + useId();
</script>

<template>
  <svg class="landscape" viewBox="0 0 720 220" preserveAspectRatio="none" aria-hidden="true" style="color:var(--mountain)">
 <defs><linearGradient :id="uid + '-mist'" x2=".2" y2="1"><stop stop-color="currentColor" stop-opacity=".06"/><stop offset="1" stop-color="var(--sky)" stop-opacity="0"/></linearGradient>
 <linearGradient :id="uid + '-water'" x1="0" y1="0" x2="0" y2="1"><stop stop-color="var(--cloud)" stop-opacity=".84"/><stop offset="1" stop-color="currentColor" stop-opacity=".15"/></linearGradient>
 <g :id="uid + '-tree'"><path d="M0 0V-5 M-1 -6L0 -35L1 -6" stroke="currentColor"/><path fill="currentColor" d="M0 -37L-7 -19L-3 -20L-11 -8L-6 -9L-13 -3H13L6 -9L10 -8L3 -20L7 -19Z"/></g>
 <path :id="uid + '-cloud'" d="M0 0Q4 -8 16 -7C17 -23 45 -27 54 -11Q66 -13 72 -5Q86 -6 92 0" fill="var(--cloud)"/>
 </defs>

 <circle cx="364" cy="105" r="51" fill="var(--sun)" opacity=".24"/><circle cx="364" cy="105" r="38" fill="var(--sun)" opacity=".9"/>
 <use :href="'#' + uid + '-cloud'" transform="translate(174 71) scale(1.12 .94)" opacity=".85"/><use :href="'#' + uid + '-cloud'" transform="translate(599 48) scale(.77 .69)" opacity=".84"/><use :href="'#' + uid + '-cloud'" transform="translate(389 98) scale(.75 .49)"/><use :href="'#' + uid + '-cloud'" transform="translate(276 107) scale(.56 .35)" opacity=".8"/>
 <g fill="currentColor"><path opacity=".13" d="M0 133L74 121L158 145L260 108L318 130L363 112L411 138L474 112L503 119L569 80L595 90L640 57L720 102V220H0Z"/>
 <path opacity=".13" d="M0 170L70 161L187 99L207 106L238 87L308 123L330 121L400 149L481 118L546 131L635 91L720 116V220H0Z"/>
 <path d="M208 107L238 87L272 105L249 100L244 105L235 99L225 106L226 102Z" fill="var(--cloud)" opacity=".65"/>
 <path opacity=".2" d="M0 115Q67 102 190 143T362 162Q392 151 412 152Q444 148 531 120L593 97L643 120L720 94V220H0Z"/>
 <path opacity=".3" d="M0 159Q79 115 185 153T390 175C480 176 564 140 590 138Q623 136 720 83V220H0Z"/>
 <path d="M0 169H720V220H0Z" :fill="'url(#' + uid + '-water)'"/>
 <path stroke="var(--cloud)" stroke-linecap="round" stroke-width="2" opacity=".9" d="M289 175H370M339 180H386M308 191H330M425 185H480M403 197H438M273 187H295M344 211H378M342 204H352M328 198H361M391 176H414M479 208H513"/>
 <path opacity=".45" d="M0 139Q80 130 133 156Q210 185 305 198L237 202L278 220H0ZM720 113Q627 136 587 159T481 181L593 187L720 157Z"/>
 <path opacity=".75" d="M0 172Q100 165 182 196Q253 211 315 220H0ZM720 151Q676 154 595 190Q541 212 464 220H720Z"/>
 <g opacity=".83"><use :href="'#' + uid + '-tree'" transform="translate(70 200) scale(1)"/>
  <use :href="'#' + uid + '-tree'" transform="translate(105 203) scale(0.55)"/>
  <use :href="'#' + uid + '-tree'" transform="translate(137 201) scale(1)"/>
  <use :href="'#' + uid + '-tree'" transform="translate(151 202) scale(0.72)"/>
  <use :href="'#' + uid + '-tree'" transform="translate(184 208) scale(0.44)"/>
  <use :href="'#' + uid + '-tree'" transform="translate(215 213) scale(0.5)"/>
  <use :href="'#' + uid + '-tree'" transform="translate(525 219) scale(0.7)"/>
  <use :href="'#' + uid + '-tree'" transform="translate(537 219) scale(0.5)"/>
  <use :href="'#' + uid + '-tree'" transform="translate(580 208) scale(0.6)"/>
  <use :href="'#' + uid + '-tree'" transform="translate(605 201) scale(1.12)"/>
  <use :href="'#' + uid + '-tree'" transform="translate(623 193) scale(0.66)"/>
  <use :href="'#' + uid + '-tree'" transform="translate(651 182) scale(0.7)"/>
  <use :href="'#' + uid + '-tree'" transform="translate(665 182) scale(1.25)"/>
  <use :href="'#' + uid + '-tree'" transform="translate(682 177) scale(0.85)"/>
  <use :href="'#' + uid + '-tree'" transform="translate(701 174) scale(1.45)"/>
  <use :href="'#' + uid + '-tree'" transform="translate(715 169) scale(0.68)"/></g>
 <path opacity=".94" d="M720 165Q645 199 546 220H720Z"/></g>
 <g stroke="currentColor" fill="none" stroke-linecap="round"><path d="M86 129C116 59 165 156 244 141S292 9 433 49Q465 58 493 74" stroke-dasharray="3 6" stroke-width="1.6" opacity=".58"/>
 <path stroke-width="2" d="M413 72q7 0 11 5q3 -8 10 -9m15 18q6 0 8 3q2 -5 7 -5M316 82q5 -1 8 3q1 -5 7 -7" opacity=".82"/></g>
 <g transform="translate(523 62) rotate(7)">
 <path d="M-12 27L-6 49H6L12 27M-7 30L-4 49H4L7 30" fill="none" stroke="currentColor"/>
 <path d="M-12 35C-21 26 -38 11 -38 -8A38 36 0 0 1 38 -8C38 11 21 26 12 35Z" fill="currentColor"/>
 <path d="M0 -44C-32 -42 -35 -6 -8 34H8C35 -6 32 -42 0 -44" fill="var(--cloud)"/>
 <path d="M0 -44C-14 -41 -12 3 -4 34H4C12 3 14 -41 0 -44" fill="var(--peach)"/>
 <path d="M-36 1Q-20 28 34 8Q22 27 12 35H-12Q-32 15 -36 1" fill="currentColor" opacity=".17"/>
 <rect x="-12" y="32" width="24" height="5" rx="2" fill="currentColor"/><rect x="-7" y="46" width="14" height="10" rx="2" fill="var(--peach)"/><path d="M-8 47H8" stroke="currentColor" stroke-width="3"/></g>
 </svg>
</template>
