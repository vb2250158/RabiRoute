<script setup lang="ts">
import { useI18n } from "../i18n/index";
import type { DesktopAccountView } from "./codexDesktopAccount";
import type { QuotaAccount } from "./modelQuotaPresentation";
import RrStatusBadge from "./ui/RrStatusBadge.vue";

defineProps<{ desktop?: DesktopAccountView; account?: QuotaAccount; login?: boolean }>();
const emit = defineEmits<{ switch: [account: QuotaAccount] }>();
const { isEnglish } = useI18n();
const label = (zh: string, en: string) => isEnglish.value ? en : zh;
</script>

<template>
  <template v-if="desktop && account?.id">
    <RrStatusBadge v-if="account.id === desktop.currentId && !desktop.busy" tone="success" :label="label('当前使用', 'In use')" />
    <v-btn v-else-if="desktop.supported && !account.authorizationRequired && account.id !== desktop.retryLogin"
      size="small" color="secondary" variant="tonal" :prepend-icon="login ? undefined : 'mdi-swap-horizontal'"
      :aria-label="(login ? label('登录此账号', 'Sign in') : label('切换到', 'Switch to')) + ' · ' + (account.username || '#' + account.number)"
      :disabled="desktop.busy" :loading="desktop.pending === account.id" @click="emit('switch', account)">
      {{ login ? label("登录此账号", "Sign in") : label("切换", "Switch") }}
    </v-btn>
  </template>
</template>
