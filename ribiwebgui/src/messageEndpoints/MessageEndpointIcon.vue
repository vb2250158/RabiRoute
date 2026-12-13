<script setup lang="ts">
import { computed } from "vue";

/**
 * Official endpoint artwork shared with the connector cards. The build resolves
 * each asset to a URL; unmapped types fall back to the plugin's MDI icon.
 */
const props = withDefaults(defineProps<{ endpoint: string; fallback: string; size?: number }>(), { size: 34 });

const sources: Record<string, string> = {
  dingtalk: new URL("./brands/dingtalk.svg", import.meta.url).href,
  discord: new URL("./brands/discord.svg", import.meta.url).href,
  email: new URL("./brands/email.svg", import.meta.url).href,
  feishu: new URL("./brands/feishu.svg", import.meta.url).href,
  googlechat: new URL("./brands/googlechat.svg", import.meta.url).href,
  irc: new URL("./brands/irc.svg", import.meta.url).href,
  line: new URL("./brands/line.svg", import.meta.url).href,
  matrix: new URL("./brands/matrix.svg", import.meta.url).href,
  mattermost: new URL("./brands/mattermost.svg", import.meta.url).href,
  napcat: new URL("./brands/napcat.svg", import.meta.url).href,
  qqbot: new URL("./brands/qqbot.svg", import.meta.url).href,
  rabilink: new URL("./brands/rabilink.svg", import.meta.url).href,
  signal: new URL("./brands/signal.svg", import.meta.url).href,
  slack: new URL("./brands/slack.svg", import.meta.url).href,
  sms: new URL("./brands/sms.svg", import.meta.url).href,
  speech: new URL("./brands/speech.svg", import.meta.url).href,
  teams: new URL("./brands/teams.svg", import.meta.url).href,
  telegram: new URL("./brands/telegram.svg", import.meta.url).href,
  webhook: new URL("./brands/webhook.svg", import.meta.url).href,
  wecom: new URL("./brands/wecom.svg", import.meta.url).href,
  weixin: new URL("./brands/weixin.svg", import.meta.url).href,
  whatsapp: new URL("./brands/whatsapp.svg", import.meta.url).href,
  "xiaomi-home": new URL("./brands/xiaomi-home.svg", import.meta.url).href,
  xiaomiHome: new URL("./brands/xiaomi-home.svg", import.meta.url).href,
  zulip: new URL("./brands/zulip.svg", import.meta.url).href
};

const artwork = computed(() => sources[props.endpoint]);
</script>

<template>
  <v-avatar :size="size" rounded="lg" :color="artwork ? 'transparent' : 'surface-variant'" aria-hidden="true">
    <img v-if="artwork" :src="artwork" alt="" />
    <v-icon v-else :icon="fallback" :size="Math.round(size * 0.6)" />
  </v-avatar>
</template>

<style scoped>
img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
}
</style>
