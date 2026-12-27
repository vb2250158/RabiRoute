<script setup lang="ts">
import { useI18n } from "../i18n/index";
import type { DesktopAccountView } from "./codexDesktopAccount";

defineProps<{ desktop?: DesktopAccountView; deferSignIn?: boolean }>();
const emit = defineEmits<{ signin: [id: string]; refreshDesktop: [] }>();
const { isEnglish } = useI18n();
</script>

<template>
  <div v-if="desktop?.message" role="status" class="desktop-notice" :class="{ 'text-warning': desktop.error }">
    <v-progress-circular v-if="desktop.busy" indeterminate size="16" width="2" color="primary" />
    <span>{{ desktop.message }}</span>
    <v-btn v-if="desktop.error && !desktop.busy" size="small" variant="text" color="primary" @click="emit('refreshDesktop')">
      {{ isEnglish ? "Check again" : "重新检查" }}
    </v-btn>
    <v-btn v-if="desktop.retryLogin" :disabled="deferSignIn || desktop.busy" size="small" color="primary" variant="text" @click="emit('signin', desktop.retryLogin)">
      {{ isEnglish ? "Sign in again" : "重新登录" }}
    </v-btn>
  </div>
</template>

<style scoped>
.desktop-notice { display:flex; align-items:center; flex-wrap:wrap; gap:6px; padding-block:8px; overflow-wrap:anywhere; }
</style>
