<script setup lang="ts">
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, shallowRef } from "vue";
import { useI18n } from "../i18n/index";
import { pageRefreshEvent } from "../pageRefreshEvent";
import { importPluginPackage, pluginDisplayName, type AvailablePluginPackage, type ManagedPlugin, type RemovedPluginInstance } from "../pluginManagementClient";
import { recoveryPackages } from "../pluginLibraryView";
import { userFacingError } from "../userFacingError";

const props = defineProps<{
  plugins: readonly ManagedPlugin[];
  packages: readonly AvailablePluginPackage[];
  removed: readonly RemovedPluginInstance[];
  ready: boolean;
  showActions: boolean;
  activate: (plugin: ManagedPlugin, enabled: boolean) => Promise<void>;
  install: (pack: AvailablePluginPackage, instanceId: string) => Promise<void>;
  rowErrors: Record<string, string>;
  packageError: string;
}>();
const emit = defineEmits<{
  imported: [packages: readonly AvailablePluginPackage[]];
  refresh: [];
  market: [];
}>();
const { t } = useI18n();
const active = ref(true);
const topbar = shallowRef<HTMLElement | null>(null);
function refresh() { emit("refresh"); }
function mountTools() {
  active.value = true;
  topbar.value = document.getElementById("page-topbar-controls");
  window.addEventListener(pageRefreshEvent, refresh);
}
function detachTools() {
  active.value = false;
  topbar.value = null;
  window.removeEventListener(pageRefreshEvent, refresh);
}
onMounted(mountTools);
onActivated(mountTools);
onBeforeUnmount(detachTools);
onDeactivated(detachTools);

const disabled = computed(() => props.plugins.filter(plugin => plugin.installed && !plugin.enabled
  && !plugin.initialization && !plugin.retiringActivations?.length && !["retiring", "stopping", "retirement_unconfirmed"].includes(plugin.status)));
const removed = computed(() => recoveryPackages(props.removed, props.plugins, props.packages));
const candidates = computed(() => [
  ...disabled.value.map(plugin => ({
    id: plugin.instanceId, version: plugin.manifest.version, title: pluginDisplayName(plugin), plugin, pack: undefined,
  })),
  ...removed.value.map(item => ({
    id: item.instanceId, version: item.version, title: item.pack?.manifest.displayName || item.pluginId,
    plugin: undefined, pack: item.pack,
  })),
]);
const modal = ref<"import" | "restore">();
const pending = shallowRef<typeof candidates.value[number]>();
const directory = ref("");
const busy = ref(false);
const failure = ref("");
const notice = ref("");
function open(mode: "import" | "restore") {
  pending.value = undefined;
  failure.value = notice.value = directory.value = "";
  modal.value = mode;
}

async function importFolder() {
  const path = directory.value.trim();
  if (!path || !props.ready || busy.value || notice.value) return;
  busy.value = true;
  failure.value = "";
  try {
    const packages = await importPluginPackage(path);
    emit("imported", packages);
    notice.value = t("已导入插件包，可在插件市场安装或在详情页切换版本。");
  } catch (cause) { failure.value = userFacingError(cause); }
  finally { busy.value = false; }
}

async function restore() {
  if (!props.ready || busy.value || !pending.value) return;
  const requested = pending.value;
  const current = candidates.value.find(item => item.id === requested.id && item.version === requested.version
    && item.plugin?.pluginId === requested.plugin?.pluginId && item.pack?.pluginId === requested.pack?.pluginId);
  if (!current || (!current.plugin && !current.pack)) {
    pending.value = undefined;
    failure.value = t("插件状态已变化，请重新选择。");
    return;
  }
  busy.value = true;
  failure.value = notice.value = "";
  try {
    if (current.plugin) await props.activate(current.plugin, true);
    else if (current.pack) await props.install(current.pack, current.id);
    await nextTick();
    failure.value = current.plugin ? props.rowErrors[current.id] || "" : props.packageError;
    const fresh = props.plugins.find(plugin => plugin.instanceId === current.id);
    if (!failure.value && (!fresh?.installed || !fresh.enabled)) failure.value = t("插件状态未确认，请刷新后查看。");
    if (!failure.value) notice.value = t("插件已启用，请在列表中查看运行状态。");
  } catch (cause) { failure.value = userFacingError(cause); }
  finally { busy.value = false; pending.value = undefined; }
}
</script>

<template>
  <Teleport v-if="active" :to="topbar || 'body'" :disabled="!topbar">
    <div class="plugin-tools" v-if="showActions || !topbar">
      <template v-if="showActions">
        <v-btn variant="outlined" :disabled="!ready" @click="open('restore')">{{ t("插件恢复") }}</v-btn>
        <v-btn variant="flat" color="primary" prepend-icon="mdi-upload-outline" :disabled="!ready"
          @click="open('import')">{{ t("本地导入") }}</v-btn>
      </template>
      <v-btn v-if="!topbar" icon="mdi-refresh" variant="text" :aria-label="t('刷新')" @click="refresh" />
    </div>
  </Teleport>
  <v-dialog v-if="active && modal" :model-value="true" :persistent="busy" max-width="520" scrollable
    :aria-label="t(modal === 'restore' ? '插件恢复' : '本地导入')" @update:model-value="modal = undefined">
    <v-card>
      <v-card-title>{{ t(modal === "restore" ? "插件恢复" : "本地导入") }}</v-card-title>
      <v-card-text>
        <form v-if="modal === 'import'" id="plugin-import-folder" @submit.prevent="importFolder">
          <p class="plugin-tools-note">{{ t("填写运行 RabiRoute 的电脑上的插件目录。导入后需另行安装或切换版本。") }}</p>
          <v-text-field v-model="directory" :label="t('插件目录')" variant="outlined" autofocus
            :readonly="busy || !!notice" hide-details autocomplete="off" />
        </form>
        <template v-else-if="pending">
          <p>{{ t(pending.plugin ? "确认重新启用此插件？" : "确认按原实例和版本重新安装此插件？") }}</p>
          <strong class="plugin-recovery-label">{{ t(pending.title) }} · {{ pending.version }}</strong>
          <code class="plugin-recovery-id" data-no-i18n>{{ pending.id }}</code>
        </template>
        <template v-else>
          <p v-if="!candidates.length" class="plugin-tools-note">{{ t("当前没有可以恢复的插件。") }}</p>
          <div v-for="item in candidates" :key="item.id" class="plugin-recovery-row">
            <div class="plugin-recovery-name">
              <strong>{{ t(item.title) }} · {{ item.version }}</strong>
              <code class="plugin-recovery-id" data-no-i18n>{{ item.id }}</code>
            </div>
            <v-btn v-if="item.plugin || item.pack" color="primary" variant="tonal" :disabled="!ready"
              @click="pending = item; failure = notice = ''">{{ t(item.plugin ? "启用" : "恢复") }}</v-btn>
            <span v-else class="plugin-tools-note">{{ t("原版本未导入") }}</span>
          </div>
        </template>
        <v-alert v-if="failure" class="mt-3" type="error" variant="tonal" role="alert">{{ failure }}</v-alert>
        <v-alert v-if="notice" class="mt-3" type="success" variant="tonal" role="status">{{ notice }}</v-alert>
      </v-card-text>
      <v-card-actions class="justify-end">
        <v-btn variant="text" :disabled="busy" @click="pending ? pending = undefined : modal = undefined">
          {{ t(pending ? "取消" : "关闭") }}
        </v-btn>
        <v-btn v-if="modal === 'import' && !notice" type="submit" form="plugin-import-folder" color="primary"
          variant="flat" :loading="busy" :disabled="busy || !ready || !directory.trim()">{{ t("导入") }}</v-btn>
        <v-btn v-else-if="pending" color="primary" variant="flat" :loading="busy" :disabled="busy || !ready"
          @click="restore">{{ t("确认") }}</v-btn>
        <v-btn v-else-if="modal === 'import' && notice" color="primary" variant="flat"
          @click="modal = undefined; emit('market')">{{ t("插件市场") }}</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<style scoped>
.plugin-tools { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; justify-content: end; }
.plugin-tools-note { color: var(--rr-muted); font-size: 14px; margin-bottom: 14px; }
.plugin-recovery-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 12px 0; }
.plugin-recovery-row + .plugin-recovery-row { border-top: 1px solid var(--rr-border); }
.plugin-recovery-row .plugin-tools-note { margin: 0; }
.plugin-recovery-row > :last-child { flex: none; max-width: 46%; }
.plugin-recovery-name, .plugin-recovery-label, .plugin-recovery-id { min-width: 0; display: block; overflow-wrap: anywhere; }
.plugin-recovery-label { margin-top: 12px; }
.plugin-recovery-id { margin-top: 4px; color: var(--rr-muted); font-size: var(--rr-text-xs); }
</style>
