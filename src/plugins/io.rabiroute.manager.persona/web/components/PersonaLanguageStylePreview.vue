<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { OutboundLanguageStylePreview } from "@shared/languageStyle";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import { renderMarkdownPreview } from "../../../../../ribiwebgui/src/markdownPreview";
import { getTimeoutMs } from "../../../../../ribiwebgui/src/timeoutSettingsClient";
import { roleSkillPath, type RoleSkill } from "../../../../../ribiwebgui/src/roleSkillClient";
import { userFacingError } from "../../../../../ribiwebgui/src/userFacingError";
import { usePersonaService } from "../../../../../ribiwebgui/src/roleClient/personaServiceClient";

type CatalogSkill = RoleSkill & { path: string };
const props = defineProps<{ roleId: string; savedSource: string; draftSource: string }>();
const persona = usePersonaService();
const { t } = useI18n();
const preview = ref<OutboundLanguageStylePreview | null>(null);
const skill = ref<CatalogSkill>();
const loading = ref(false);
const error = ref("");
const documentOpen = ref(false);
const documentHtml = ref("");
const documentError = ref("");
const refresh = ref(0);

function localPath(value: string): string {
  if (/^file:/i.test(value)) {
    try {
      const url = new URL(value);
      value = (url.host ? "//" + url.host : "") + decodeURIComponent(url.pathname).replace(/^\/(?=[a-z]:\/)/i, "");
    } catch { return ""; }
  } else if (!/^(?:[a-z]:[\\/]|[\\/])/i.test(value)) return "";
  const portable = value.replace(/\\/g, "/").replace(/\/+$/, "");
  return /^[a-z]:\/|^\/\//i.test(portable) ? portable.toLowerCase() : portable;
}

const sourcePath = computed(() => localPath(props.savedSource));
async function read<T>(url: string, signal: AbortSignal): Promise<T> {
  const response = await persona.fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(getTimeoutMs("webgui.role.configuration", 30000))])
  });
  if (response.status === 404 && url.endsWith("/language-style")) {
    throw new Error(t("当前 Manager 版本未提供结构化校验预览。"));
  }
  const body = await response.json();
  if (!response.ok || body.code !== 0) throw new Error(body.message || String(response.status));
  return body.data as T;
}

watch([() => props.roleId, () => props.savedSource, refresh], ([roleId, source], _, onCleanup) => {
  const request = new AbortController();
  const { signal } = request;
  onCleanup(() => request.abort());
  preview.value = null;
  skill.value = undefined;
  error.value = "";
  documentOpen.value = false;
  loading.value = Boolean(roleId && source);
  if (!loading.value) return;
  void read<OutboundLanguageStylePreview | null>(`/api/roles/${encodeURIComponent(roleId)}/language-style`, signal)
    .then(result => {
      if (signal.aborted) return;
      if (result?.styleSkillUrl !== source) {
        error.value = t("语言风格配置已变化，请刷新角色。");
        return;
      }
      preview.value = result;
    })
    .catch(cause => { if (!signal.aborted) error.value = userFacingError(cause); })
    .finally(() => { if (!signal.aborted) loading.value = false; });
  const configuredPath = sourcePath.value;
  if (configuredPath) {
    void read<CatalogSkill[]>(roleSkillPath(roleId), signal)
      .then(items => {
        if (signal.aborted) return;
        const matches = items.filter(item => {
          if (!item.path) return false;
          const entry = localPath(item.path);
          if (!/\/skill\.md$/i.test(entry)) return false;
          const root = entry.slice(0, -"/SKILL.md".length);
          return [entry, root, root + "/references/style-data.json"].includes(configuredPath);
        });
        if (matches.length === 1) skill.value = matches[0];
      })
      .catch(() => {});
  }
}, { immediate: true });

watch([documentOpen, skill], ([open, selected], _, onCleanup) => {
  documentHtml.value = "";
  documentError.value = "";
  if (!open || !selected) return;
  const request = new AbortController();
  onCleanup(() => request.abort());
  void read<CatalogSkill>(roleSkillPath(props.roleId, selected.id), request.signal)
    .then(item => {
      if (!request.signal.aborted && item.id === selected.id && item.path === selected.path) {
        documentHtml.value = renderMarkdownPreview(item.content || "");
        if (!documentHtml.value) documentError.value = t("这项技能没有正文。");
      } else if (!request.signal.aborted) documentError.value = t("语言风格配置已变化，请刷新角色。");
    })
    .catch(cause => { if (!request.signal.aborted) documentError.value = userFacingError(cause); });
});
</script>

<template>
  <div v-if="draftSource !== savedSource" class="text-medium-emphasis text-body-2 mt-2">
    {{ t("保存后更新风格预览。") }}
  </div>
  <div v-if="savedSource" class="style-preview-layout" :class="{ paired: skill }">
    <section v-if="skill" class="style-preview">
      <div class="text-subtitle-2">{{ t("Agent 表达指引") }}</div>
      <div class="d-flex align-center flex-wrap ga-2">
        <strong data-no-i18n>{{ skill.title }}</strong>
        <v-btn size="small" variant="text" @click="documentOpen = true">{{ t("查看指引全文") }}</v-btn>
      </div>
      <p v-if="skill.summary" class="text-body-2" data-no-i18n>{{ skill.summary }}</p>
    </section>
    <section class="style-preview">
      <div class="d-flex align-center justify-space-between ga-2">
        <div class="text-subtitle-2">{{ t("发送前校验") }}</div>
        <v-btn size="small" icon="mdi-refresh" variant="text" :title="t('刷新风格预览')" :aria-label="t('刷新风格预览')" :loading="loading" @click="refresh++" />
      </div>
      <v-alert v-if="error || preview?.status === 'unavailable'" type="warning" variant="tonal" density="compact">
        {{ error || (preview?.status === 'unavailable' ? preview.error : '') }}
      </v-alert>
      <template v-else-if="preview?.status === 'ready'">
        <div v-if="preview.targetLanguage" class="text-medium-emphasis text-body-2">
          {{ t("目标语言") }} <span data-no-i18n>{{ preview.targetLanguage }}</span>
        </div>
        <ol v-if="preview.checks.length" class="style-rules">
          <li v-for="(check, index) in preview.checks" :key="index">
            <span data-no-i18n>{{ check.message || check.id }}</span>
            <details v-if="check.examples.length" class="text-medium-emphasis">
              <summary>{{ t("匹配用语") }}</summary>
              <div data-no-i18n>{{ check.examples.join(" · ") }}</div>
            </details>
          </li>
        </ol>
        <p v-else class="text-medium-emphasis text-body-2">{{ t("没有适用于外发消息的校验规则。") }}</p>
      </template>
    </section>
  </div>
  <v-dialog v-model="documentOpen" scrollable max-width="900">
    <v-card v-if="skill">
      <v-card-title class="d-flex align-center justify-space-between">
        <span data-no-i18n>{{ skill.title }}</span>
        <v-btn icon="mdi-close" variant="text" :aria-label="t('关闭')" @click="documentOpen = false" />
      </v-card-title>
      <v-divider />
      <v-card-text>
        <v-alert v-if="documentError" type="warning" variant="tonal">{{ documentError }}</v-alert>
        <article v-else-if="documentHtml" class="knowledge-plan-markdown-document" data-no-i18n v-html="documentHtml" />
        <v-progress-linear v-else indeterminate :aria-label="t('正在读取技能正文')" />
      </v-card-text>
    </v-card>
  </v-dialog>
</template>

<style scoped>
.style-preview-layout { display:grid; gap:24px; margin-block:18px; align-items:start; container-type:inline-size; }
.style-preview-layout.paired { grid-template-columns:minmax(0,.82fr) minmax(0,1.35fr); }
.style-preview { display:grid; gap:10px; min-width:0; overflow-wrap:anywhere; }
.style-preview-layout.paired > :first-child { padding:18px 20px; border-radius:var(--rr-radius-m); background:var(--rr-subtle); }
.style-preview p { margin:0; line-height:1.8; }
.style-rules { margin:0; padding-inline-start:1.8em; font-size:.875rem; line-height:1.65; }
.style-rules li { padding:10px 0 10px 4px; border-top:1px solid var(--rr-border); }
.style-rules li::marker { color:var(--rr-accent-text); font-family:var(--rr-font-mono); }
.style-rules summary { width:fit-content; cursor:pointer; font-size:13px; padding-block:4px; }
.style-rules summary:hover, .style-rules details[open] summary { color:var(--rr-accent-text); }
@container (max-width:740px) {
  .style-preview-layout.paired > section { grid-column:1/-1; }
}
</style>
