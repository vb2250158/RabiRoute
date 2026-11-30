<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref } from "vue";
import { usePersonaService } from "../persona/personaServiceClient";

const { fetch } = usePersonaService();

type Labels = { game?: string; app?: string; devices?: string[]; tags?: string[] };
type Shortcut = Labels & {
  id: string; title: string; description?: string; steps: string[]; successCondition: string; revision: string;
};
type Catalog = { total: number; items: Shortcut[]; warnings: { id: string; code: string }[] };
const props = defineProps<{ roleId: string; english: boolean }>();
const message = (zh: string, en: string) => props.english ? en : zh;
const query = ref(""), catalog = ref<Catalog>();
const loading = ref(false), unavailable = ref(false), saveError = ref("");
const editing = ref<Shortcut>(), saving = ref(false), draft = ref({ game: "", app: "", devices: [] as string[], tags: [] as string[] });
let listRequest: AbortController | undefined, saveRequest: AbortController | undefined;
const path = () => `/api/roles/${encodeURIComponent(props.roleId)}/shortcuts`;
const filtered = computed(() => {
  const terms = (query.value ?? "").toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
  return (catalog.value?.items ?? []).filter(item => {
    const text = [item.title, item.description, item.game, item.app, ...item.devices ?? [], ...item.tags ?? []].join(" ").toLocaleLowerCase();
    return terms.every(term => text.includes(term));
  });
});

async function refresh() {
  listRequest?.abort();
  const request = listRequest = new AbortController();
  loading.value = true;
  unavailable.value = false;
  try {
    const response = await fetch(path(), { signal: request.signal });
    const result = await response.json();
    if (!response.ok || result.code !== 0 || !Array.isArray(result.data?.items)) throw Error("Shortcut catalog unavailable");
    if (!request.signal.aborted) catalog.value = result.data;
  } catch { if (!request.signal.aborted) unavailable.value = true; }
  finally { if (!request.signal.aborted) loading.value = false; }
}
function edit(item: Shortcut) {
  editing.value = item;
  draft.value = { game: item.game ?? "", app: item.app ?? "", devices: [...item.devices ?? []], tags: [...item.tags ?? []] };
  saveError.value = "";
}
async function saveLabels() {
  if (!editing.value || saving.value) return;
  const { id, revision, title, description, steps, successCondition } = editing.value;
  const game = draft.value.game.trim(), app = draft.value.app.trim();
  const normalize = (values: string[]) => [...new Set(values.map(value => value.trim()).filter(Boolean))];
  const request = saveRequest = new AbortController();
  saving.value = true;
  saveError.value = "";
  try {
    const response = await fetch(`${path()}/${encodeURIComponent(id)}`, {
      method: "PUT", headers: { "Content-Type": "application/json" }, signal: request.signal,
      body: JSON.stringify({ expectedRevision: revision, definition: {
        title, description, game: game || undefined, app: app || undefined, devices: normalize(draft.value.devices),
        tags: normalize(draft.value.tags), steps, successCondition
      } })
    });
    const result = await response.json();
    if (!response.ok || result.code !== 0) {
      saveError.value = response.status === 412
        ? message("动作已更新，请重新打开标签编辑。", "This shortcut changed. Reopen the label editor.")
        : message("保存失败，请刷新后重试。", "Save failed. Refresh and try again.");
      if (response.status === 412) void refresh();
      return;
    }
    if (catalog.value) catalog.value.items = catalog.value.items.map(item => item.id === id ? result.data : item);
    editing.value = undefined;
  } catch { if (!request.signal.aborted) saveError.value = message("保存结果未知，请刷新列表确认。", "Save outcome unknown. Refresh to verify."); }
  finally { if (!request.signal.aborted) saving.value = false; }
}
onMounted(() => void refresh());
onScopeDispose(() => { listRequest?.abort(); saveRequest?.abort(); });
</script>

<template>
  <v-card>
      <v-card-title>{{ message("快捷操作", "Shortcuts") }}<span v-if="catalog" class="ms-2">{{ catalog.total }}</span></v-card-title>
      <v-progress-linear v-if="loading" indeterminate color="primary" />
      <v-card-text>
        <v-alert v-if="unavailable" type="warning" variant="tonal" class="mb-3">{{ message("快捷操作暂时无法读取。", "Shortcuts are temporarily unavailable.") }}</v-alert>
        <v-alert v-if="catalog?.warnings.length" type="warning" variant="tonal" class="mb-3">
          {{ message("部分动作无法读取", "Some shortcuts could not be read") }}（{{ catalog.warnings.length }}）
        </v-alert>
        <v-text-field v-if="catalog?.total" v-model="query" :label="message('搜索游戏、应用、设备和标签', 'Search games, apps, devices and tags')"
          prepend-inner-icon="mdi-magnify" density="compact" variant="outlined" hide-details clearable class="mb-4" />
        <p v-if="catalog && !catalog.total">{{ message("这个角色还没有保存快捷操作。", "This role has no saved shortcuts yet.") }}</p>
        <p v-else-if="catalog && !filtered.length">{{ message("没有匹配的快捷操作。", "No matching shortcuts.") }}</p>
        <v-expansion-panels v-if="filtered.length" variant="accordion">
          <v-expansion-panel v-for="item in filtered" :key="item.id">
            <v-expansion-panel-title>{{ item.title }}</v-expansion-panel-title>
            <v-expansion-panel-text>
              <p v-if="item.description" class="mb-2">{{ item.description }}</p>
              <div class="d-flex flex-wrap ga-1 mb-3">
                <v-chip v-if="item.game" size="small" prepend-icon="mdi-gamepad-variant-outline">{{ item.game }}</v-chip>
                <v-chip v-if="item.app" size="small" prepend-icon="mdi-application-outline">{{ item.app }}</v-chip>
                <v-chip v-for="device in item.devices" :key="device" size="small" prepend-icon="mdi-devices">{{ device }}</v-chip>
                <v-chip v-for="tag in item.tags" :key="tag" size="small" prepend-icon="mdi-tag-outline">{{ tag }}</v-chip>
              </div>
              <ol class="ps-5 mb-3"><li v-for="(step, index) in item.steps" :key="index">{{ step }}</li></ol>
              <p><strong>{{ message("完成条件", "Success condition") }}</strong> {{ item.successCondition }}</p>
              <v-btn variant="text" size="small" prepend-icon="mdi-tag-edit-outline" @click="edit(item)">{{ message("编辑标签", "Edit labels") }}</v-btn>
            </v-expansion-panel-text>
          </v-expansion-panel>
        </v-expansion-panels>
      </v-card-text>
      <v-card-actions>
        <v-btn :disabled="loading" @click="refresh">{{ message("刷新", "Refresh") }}</v-btn>
      </v-card-actions>
  </v-card>
  <v-dialog :model-value="!!editing" :persistent="saving" max-width="520" @update:model-value="value => { if (!value) editing = undefined }">
    <v-card>
      <v-card-title>{{ message("编辑标签", "Edit labels") }}</v-card-title>
      <v-card-text>
        <v-text-field v-model="draft.game" :label="message('游戏', 'Game')" maxlength="100" />
        <v-text-field v-model="draft.app" :label="message('应用', 'App')" maxlength="100" />
        <v-combobox v-model="draft.devices" :label="message('设备', 'Devices')" multiple chips closable-chips />
        <v-combobox v-model="draft.tags" :label="message('标签', 'Tags')" multiple chips closable-chips />
        <v-alert v-if="saveError" type="warning" variant="tonal">{{ saveError }}</v-alert>
      </v-card-text>
      <v-card-actions>
        <v-spacer /><v-btn :disabled="saving" @click="editing = undefined">{{ message("取消", "Cancel") }}</v-btn>
        <v-btn color="primary" :loading="saving" @click="saveLabels">{{ message("保存", "Save") }}</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>
