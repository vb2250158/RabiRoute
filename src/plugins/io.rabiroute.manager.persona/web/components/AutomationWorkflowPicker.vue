<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import { userFacingError } from "../../../../../ribiwebgui/src/userFacingError";
import { usePersonaService } from "../../../../../ribiwebgui/src/roleClient/personaServiceClient";

const props = defineProps<{ projectId: string; canvasId: string }>();
const emit = defineEmits<{ "update:target": [target: { projectId: string; canvasId: string }] }>();
const { t } = useI18n();
const service = usePersonaService();
type Project = { id: string; title: string; defaultCanvasId?: string };
type Canvas = { id: string; name: string };
const open = ref(false);
const query = ref<string | null>("");
const projects = ref<Project[]>([]);
const canvases = ref<Canvas[]>([]);
const projectId = ref(props.projectId);
const selectedCanvas = ref<Canvas>();
const projectError = ref("");
const canvasError = ref("");
const loadingProjects = ref(false);
const loadingCanvases = ref(false);
const refreshKey = ref(0);
const projectTitle = computed(() => projects.value.find(project => project.id === props.projectId)?.title);
const selectedTitle = computed(() => props.canvasId
  ? [projectTitle.value ?? props.projectId, selectedCanvas.value?.name ?? props.canvasId].join(" / ")
  : t("选择工作台画布"));
const matches = (name: string) => name.toLocaleLowerCase().includes((query.value ?? "").trim().toLocaleLowerCase());
const browsingProject = computed(() => projects.value.find(project => project.id === projectId.value));
const visibleProjects = computed(() => projects.value.filter(project => project.id === projectId.value || matches(project.title)));
const visibleCanvases = computed(() => matches(browsingProject.value?.title ?? "")
  ? canvases.value : canvases.value.filter(canvas => matches(canvas.name)));

async function read<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await service.fetch(path, { signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.message || t("无法读取工作台目录"));
  return result;
}

watch(refreshKey, async (_, _previous, onCleanup) => {
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  loadingProjects.value = true;
  projectError.value = "";
  try {
    const result = await read<{ projects: Project[] }>("/api/video/projects", controller.signal);
    if (controller.signal.aborted) return;
    projects.value = result.projects.filter(project => project.defaultCanvasId);
    if (!projectId.value) projectId.value = projects.value[0]?.id ?? "";
  } catch (error) {
    if (!controller.signal.aborted) projectError.value = userFacingError(error);
  } finally {
    if (!controller.signal.aborted) loadingProjects.value = false;
  }
}, { immediate: true });

watch([projectId, refreshKey], async ([id], _previous, onCleanup) => {
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  canvases.value = [];
  canvasError.value = "";
  loadingCanvases.value = Boolean(id);
  if (!id) return;
  try {
    let cursor: string | null = null;
    do {
      const params = new URLSearchParams({ limit: "100" });
      if (cursor) params.set("cursor", cursor);
      const result: { canvases: Canvas[]; nextCursor: string | null } = await read(
        `/api/video/v2/projects/${encodeURIComponent(id)}/canvases?${params}`, controller.signal);
      if (controller.signal.aborted) return;
      canvases.value.push(...result.canvases);
      if (id === props.projectId) selectedCanvas.value = canvases.value.find(canvas => canvas.id === props.canvasId);
      cursor = result.nextCursor;
    } while (cursor);
  } catch (error) {
    if (!controller.signal.aborted) canvasError.value = userFacingError(error);
  } finally {
    if (!controller.signal.aborted) loadingCanvases.value = false;
  }
}, { immediate: true });

function selectCanvas(canvas: Canvas) {
  selectedCanvas.value = canvas;
  emit("update:target", { projectId: projectId.value, canvasId: canvas.id });
  open.value = false;
  query.value = "";
}
</script>

<template>
  <div class="mt-4">
    <v-menu v-model="open" :close-on-content-click="false" location="bottom start">
      <template #activator="{ props: activator }">
        <v-btn v-bind="activator" variant="outlined" prepend-icon="mdi-sitemap-outline" append-icon="mdi-menu-down">
          {{ selectedTitle }}
        </v-btn>
      </template>
      <v-card class="workflow-menu pa-3">
        <v-text-field v-model="query" :label="t('搜索项目或画布')" prepend-inner-icon="mdi-magnify"
          hide-details density="compact" variant="outlined" clearable @click:clear="query = ''" />
        <div class="workflow-columns mt-2">
          <section>
            <div class="text-caption px-2">{{ t("工作台项目") }}</div>
            <v-progress-linear v-if="loadingProjects" indeterminate color="primary" />
            <v-list density="compact" :aria-label="t('工作台项目')">
              <v-list-item v-for="project in visibleProjects" :key="project.id" :title="project.title"
                :active="projectId === project.id" append-icon="mdi-chevron-right" @click="projectId = project.id" />
              <v-list-item v-if="!loadingProjects && !projectError && !visibleProjects.length" :title="t('没有匹配的项目')" />
            </v-list>
          </section>
          <section>
            <div class="text-caption px-2">{{ t("画布") }}</div>
            <v-progress-linear v-if="loadingCanvases" indeterminate color="primary" />
            <v-list density="compact" :aria-label="t('画布')">
              <v-list-item v-for="canvas in visibleCanvases" :key="canvas.id" :title="canvas.name"
                :active="projectId === props.projectId && canvas.id === props.canvasId" @click="selectCanvas(canvas)" />
              <v-list-item v-if="!loadingCanvases && !canvasError && !visibleCanvases.length" :title="t('没有匹配的画布')" />
            </v-list>
          </section>
        </div>
        <v-alert v-if="projectError || canvasError" type="warning" variant="tonal" density="compact">
          {{ projectError || canvasError }}
          <v-btn variant="text" size="small" @click="refreshKey++">{{ t("重试") }}</v-btn>
        </v-alert>
      </v-card>
    </v-menu>
  </div>
</template>

<style scoped>
.workflow-menu { width: 530px; max-width: calc(100vw - 28px); }
.workflow-columns { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 8px; }
.workflow-columns .v-list { max-height: min(260px, 30vh); overflow-y: auto; }
.workflow-columns section + section { border-inline-start: 1px solid var(--rr-border); }
@media (max-width: 520px) {
  .workflow-columns { grid-template-columns: minmax(0, 1fr); }
  .workflow-columns section + section { border-inline-start: 0; border-block-start: 1px solid var(--rr-border); }
}
</style>
