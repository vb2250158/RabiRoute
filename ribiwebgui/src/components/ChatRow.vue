<script setup lang="ts">
import { computed, inject } from "vue";
import { useI18n } from "../i18n";
import AgentAvatar from "./AgentAvatar.vue";

const props = defineProps<{
  mine?: boolean;
  self?: boolean;
  name?: string;
  provider?: string;
  time?: string;
  previous?: boolean;
  next?: boolean;
  notice?: boolean;
  entryId?: string;
  bubbleClass?: string;
}>();
const { t } = useI18n();
const profile = inject<{ name: string; avatar: string } | null>("rr-chat-profile", null);
const label = computed(() => (props.self && profile?.name) || props.name || props.provider || t(props.self ? "用户" : "Agent"));
</script>

<template>
  <div class="rr-chat-row" :class="{ mine, previous, next, notice }">
    <div v-if="!notice" class="portrait">
      <slot v-if="!previous" name="avatar">
        <img v-if="self && profile?.avatar" :src="profile.avatar" alt="">
        <AgentAvatar v-else-if="!self && provider" :provider="provider" :size="36" />
        <span v-else aria-hidden="true">{{ Array.from(label)[0] }}</span>
      </slot>
    </div>
    <div class="stack">
      <div v-if="!previous" class="sender">
        <bdi data-no-i18n>{{ label }}</bdi>
        <slot name="meta" />
        <time v-if="time">{{ time }}</time>
      </div>
      <div class="line">
        <article class="bubble" :class="bubbleClass" :data-entry-id="entryId" :title="previous ? time : undefined"><slot /></article>
        <slot name="actions" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.rr-chat-row { display:flex; align-items:flex-start; gap:10px; min-width:0; padding-bottom:18px; }
.rr-chat-row.next { padding-bottom:3px; }
.mine, .mine .line { flex-direction:row-reverse; }
.portrait { flex:0 0 36px; }
.portrait > img, .portrait > span { display:grid; place-items:center; width:36px; height:36px; object-fit:cover; border-radius:50%; font-weight:600; background:rgba(var(--v-theme-secondary),.16); color:var(--rr-text); }
.stack { min-width:0; max-width:min(84%, 54rem); }
.sender { display:flex; align-items:baseline; gap:8px; margin-bottom:4px; font-size:13px; font-weight:600; line-height:18px; color:var(--rr-text); }
.sender bdi { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.sender time { color:var(--rr-muted); font-size:12px; font-weight:400; flex:none; }
.mine .sender { justify-content:flex-end; }
.mine time { order:-1; }
.line { display:flex; align-items:center; gap:4px; }
.bubble { min-width:0; padding:9px 13px; border-radius:14px; background:rgba(var(--v-theme-on-surface),.07); color:var(--rr-text); overflow-wrap:anywhere; font-size:.9375rem; line-height:1.6; }
.mine .bubble { background:rgba(var(--v-theme-secondary),.15); }
.previous:not(.mine) .bubble { border-start-start-radius:3px; }
.next:not(.mine) .bubble { border-end-start-radius:3px; }
.mine.previous .bubble { border-start-end-radius:3px; }
.mine.next .bubble { border-end-end-radius:3px; }
.notice { justify-content:center; }
.notice .bubble { background:var(--rr-subtle); color:var(--rr-muted); }
.line :slotted(.chat-actions) { flex:none; }
@media (hover:hover) {
  .rr-chat-row:not(:hover):not(:focus-within) :slotted(.chat-actions) { opacity:0; }
}
@media(max-width:760px) {
  .rr-chat-row { gap:6px; }
  .stack { max-width:calc(100% - 48px); }
  .bubble { padding:9px 11px; }
}
</style>
