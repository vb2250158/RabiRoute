<script setup lang="ts">
import { userFacingError } from "../../../../../ribiwebgui/src/userFacingError";
import { computed, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { renderMarkdownPreview } from "../../../../../ribiwebgui/src/markdownPreview";
import { roleConfigLocation } from "../../../../../ribiwebgui/src/roleScopedNavigation";
import { useRoleStore } from "../../../../../ribiwebgui/src/stores/roleStore";
import { loadPersonaDocument as readPersonaDocument } from "../persona/personaDocumentClient";

const route = useRoute();
const store = useRoleStore();
const roleId = computed(() => String(route.params.roleId || ""));
const source = computed(() => String(route.query.source || ""));
const selected = computed(() => !!roleId.value && store.selectedRoleId === roleId.value && store.sourceDeviceId === source.value);
// A legacy bookmark may still be resolving. Never show the previously selected role.
const role = computed(() => selected.value && store.detail?.roleId === roleId.value ? store.detail : undefined);
const fileName = computed(() => (role.value && store.draft?.agentRoleFile) || "persona.md");
const personaName = computed(() => (selected.value && store.catalog.find(item => item.roleId === roleId.value)?.title?.trim())
  || roleId.value || "当前角色");
const personaPath = computed(() => source.value
  ? `远端 PC ${source.value} · ${roleId.value}/${fileName.value}`
  : role.value?.rolePath || fileName.value);
const backPath = computed(() => roleConfigLocation(roleId.value, roleId.value ? source.value : ""));
const personaSource = ref("");
const personaError = ref("");
const personaLoading = ref(false);
const renderedMarkdown = computed(() => renderMarkdownPreview(personaSource.value));

watch([() => role.value?.roleId, source, fileName], async ([id, deviceId, file], _previous, onCleanup) => {
  let current = true;
  onCleanup(() => { current = false; });
  personaSource.value = "";
  personaError.value = "";
  personaLoading.value = !!id;
  if (!id) return;
  try {
    const result = await readPersonaDocument(id, file, deviceId);
    if (current) personaSource.value = result;
  } catch (error) {
    if (current) personaError.value = userFacingError(error);
  } finally {
    if (current) personaLoading.value = false;
  }
}, { immediate: true });
</script>

<template>
  <div class="page-shell persona-document-page">
    <div class="page-header">
      <div>
        <h1 class="page-title">角色正文</h1>
        <div class="page-subtitle" data-no-i18n>{{ personaName }} · {{ personaPath }}</div>
      </div>
      <div class="page-actions">
        <v-btn :to="backPath" variant="tonal" prepend-icon="mdi-arrow-left">返回角色配置</v-btn>
      </div>
    </div>

    <v-card class="app-card glass-card section-card persona-document-stage">
      <div v-if="(store.loading && !role) || (personaLoading && !personaSource)" class="knowledge-plan-markdown-loading" aria-live="polite">
        <v-progress-circular indeterminate color="secondary" />
        <span>正在加载角色正文…</span>
      </div>
      <v-alert v-else-if="!role" type="warning" variant="tonal">
        {{ selected && store.error ? store.error : "该角色暂不可用，请返回角色配置重新选择。" }}
      </v-alert>
      <v-alert v-else-if="personaError" type="error" variant="tonal">{{ personaError }}</v-alert>
      <v-alert v-else-if="!personaSource" type="info" variant="tonal">角色正文为空。</v-alert>
      <article
        v-else
        class="knowledge-plan-markdown-document persona-markdown-document"
        data-no-i18n
        v-html="renderedMarkdown"
      />
    </v-card>
  </div>
</template>
