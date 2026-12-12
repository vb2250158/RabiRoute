<script setup lang="ts">
import { computed } from "vue";
import { useRoute } from "vue-router";
import { useI18n } from "../i18n/index";
import RrSkeleton from "./ui/RrSkeleton.vue";

const route = useRoute();
const { t } = useI18n();
const pageTitle = computed(() => t(String(route.meta.title || "RibiWebGUI")));
</script>

<template>
  <div class="page-shell" aria-busy="true" :aria-label="`${pageTitle} · ${t('页面已切换，正在加载内容')}`">
    <RrSkeleton variant="page" />
  </div>
</template>
