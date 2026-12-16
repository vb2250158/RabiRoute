<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "../i18n";
import { actions, isNewer, scopes, size, targets, type UpdateRow, type UpdateView } from "./client";
import Relations from "./Relations.vue";

const props = defineProps<{ view: UpdateView; row?: UpdateRow; disabled: boolean; pending: boolean }>();
const emit = defineEmits<{ author: []; pin: []; update: []; close: [] }>();
const { t } = useI18n();
const tab = ref("current");
const versions = computed(() => props.row ? targets(props.view, props.row) :
  { all: props.view.plans.all.host, plugins: props.view.host });
const current = computed(() => props.row?.current ?? props.view.host);
const latest = computed(() => props.row ? props.row.latest : props.view.latest);
const comparable = computed(() => isNewer(current.value, latest.value));
const linked = computed(() => props.view.rows.filter(other => other.pluginId !== props.row?.pluginId &&
  other.relations.some(r => r.optional && r.provider === props.row?.pluginId && r.provider)));
const requiredBy = computed(() => props.view.rows.filter(other => other.pluginId !== props.row?.pluginId &&
  other.relations.some(r => !r.optional && r.provider === props.row?.pluginId && r.provider)));
</script>

<template>
  <v-card-text class="update-detail">
    <p class="brief">{{ t(row?.description || "RabiRoute 宿主管理插件的启动、切换和共享服务。") }}</p>
    <div class="versions">
      <div><span>{{ t("当前版本") }}</span><strong>{{ current }}</strong></div>
      <div><span>{{ t("GitHub 最新版") }}</span><strong>{{ latest || "—" }}</strong></div>
      <div><span>{{ t(row ? "当前宿主可用" : "保留插件可用") }}</span>
        <strong>{{ !view.valid ? "—" : row ? versions.plugins || current : view.plans.host.host }}</strong></div>
    </div>
    <p v-if="row?.reason || (!row && (view.plans.all.reasons.host || view.hostRestriction))" class="hold">
      <v-icon icon="mdi-information-outline" size="17" /> {{ t(row?.reason || view.plans.all.reasons.host || view.hostRestriction || "") }}
    </p>
    <template v-if="row">
      <p v-if="row.notes && comparable" class="notes">{{ row.notes }}</p>
      <div class="detail-actions">
        <v-switch :model-value="row.pinned" :disabled="disabled" :loading="pending" :label="t('固定当前版本')" color="primary" density="compact" hide-details @update:model-value="emit('pin')" />
        <v-btn v-if="!view.readOnly" variant="text" size="small" prepend-icon="mdi-code-tags" @click="emit('author')">{{ t("发布者视图") }}</v-btn>
      </div>
      <small>{{ t("固定后，手动和自动批量更新都会保留这个版本。") }}</small>
      <v-tabs v-if="row.latestRelations" v-model="tab" class="mt-4" height="38" color="primary">
        <v-tab value="current">{{ t("当前版本") }}</v-tab>
        <v-tab value="latest">{{ t("最新版本") }} {{ row.latest }}</v-tab>
      </v-tabs>
      <Relations :items="tab === 'latest' && row.latestRelations ? row.latestRelations : row.relations" :view="view" />
      <div v-if="requiredBy.length" class="links"><strong>{{ t("依赖本插件") }}</strong><span v-for="item in requiredBy" :key="item.id">{{ t(item.name) }}</span></div>
      <div v-if="linked.length" class="links"><strong>{{ t("可与本插件联动") }}</strong><span v-for="item in linked" :key="item.id">{{ t(item.name) }}</span></div>
      <small>{{ row.pluginId }} · {{ row.id }}</small>
    </template>
    <template v-else>
      <h3>{{ t("三种更新方式") }}</h3>
      <div v-for="scope in scopes" :key="scope" class="option">
        <strong>{{ t(actions[scope]) }}</strong>
        <div>{{ view.plans[scope].blocked ? t(view.plans[scope].blocked || "") : view.plans[scope].host + " · " + view.plans[scope].changes.length + " " + t("个插件") + " · " + size(view.plans[scope].bytes) }}</div>
      </div>
      <p class="brief">{{ t("更换宿主前先准备恢复包，下载量包含恢复所需的文件。") }}</p>
      <details class="mt-4">
        <summary>{{ t("已安装组件") }} · {{ Object.keys(view.components).length }}</summary>
        <div v-for="(version, id) in view.components" :key="id" class="option"><strong>{{ id }}</strong><span>{{ version }}</span></div>
      </details>
      <small>{{ view.releaseId }}</small>
    </template>
  </v-card-text>
  <v-card-actions>
    <v-spacer />
    <v-btn v-if="row && comparable && row.enabled && !row.pinned" color="primary" variant="flat" :disabled="disabled || !view.valid" :loading="pending" @click="emit('update')">{{ t("检查此插件的可用更新") }}</v-btn>
    <v-btn v-if="!row && view.plans.host.releaseId" color="primary" variant="flat" :disabled="disabled || !view.valid" @click="emit('update')">{{ t("只更新宿主") }}</v-btn>
    <v-btn v-if="!row || !comparable || row.pinned || !row.enabled" variant="text" @click="$emit('close')">{{ t("关闭") }}</v-btn>
  </v-card-actions>
</template>

<style scoped>
.update-detail { font-size: .875rem; color: var(--rr-muted); overflow-wrap: anywhere; }
.brief, .notes { line-height: 1.65; white-space: pre-wrap; }
.versions { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; margin-block: 18px; padding: 13px 16px; background: var(--rr-accent-surface); border-radius: 12px; }
.versions > div { display: flex; flex-direction: column; justify-content: space-between; gap: 6px; }
.versions span, .update-detail small { font-size: .78rem; color: var(--rr-muted-soft); }
.versions strong { font-size: 1rem; color: var(--rr-heading); font-variant-numeric: tabular-nums; }
.versions > div:last-child strong { color: var(--rr-accent-text); }
.hold, .notes, .detail-actions, .links { margin-top: 12px; }
.hold { color: var(--rr-warning-text); }
.detail-actions, .links, .option { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.detail-actions, .option { justify-content: space-between; }
.links span { font-size: .8rem; background: var(--rr-subtle); padding: 3px 7px; border-radius: 6px; }
.option { padding: 12px 0; border-bottom: 1px solid var(--rr-border-soft); }
.option + .brief, .update-detail > small { display: block; margin-top: 12px; }
summary { cursor: pointer; color: var(--rr-accent-text); }
@container update-dialog (max-width: 440px) {
  .versions { padding: 12px; gap: 6px; }
  .versions strong { font-size: .9rem; }
}
</style>
