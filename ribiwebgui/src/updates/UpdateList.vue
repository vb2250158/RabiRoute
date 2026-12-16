<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "../i18n";
import { webBrandIconUrl } from "../webRelease";
import RrEmptyState from "../components/ui/RrEmptyState.vue";
import RrStatusBadge from "../components/ui/RrStatusBadge.vue";
import { actions, isNewer, pinnedUpdates, scopes, targets, type UpdateRow, type UpdateView } from "./client";

const props = defineProps<{ view: UpdateView }>();
const emit = defineEmits<{ open: [id: string] }>();
const icon = webBrandIconUrl();
const { t } = useI18n();
const filter = ref<"pending" | "fixed" | "everything">("pending");
const search = ref("");
const searching = ref(false);
const matrix = ref(false);
const cards = computed(() => {
  const { view } = props;
  const { plans } = view;
  const host = {
    id: "", name: "RabiRoute " + t("宿主"), description: plans.all.reasons.host || view.hostRestriction ||
      t(plans.all.releaseId ? "安装完成后会重启 RabiRoute，保留会话和设置。" : "提供共享服务和插件运行环境"),
    current: view.host, all: plans.all.host, plugins: view.host, host: plans.host.host, latest: view.latest,
    pinned: false, icon: "", pluginId: "", pending: isNewer(view.host, view.latest),
    label: plans.all.releaseId ? t("重启应用") : isNewer(view.host, view.latest) ? t("暂缓更新") : t("当前宿主"),
    warning: !plans.all.releaseId && isNewer(view.host, view.latest)
  };
  const plugins = view.rows.map(row => {
    const versions = targets(view, row);
    const latest = isNewer(row.current, row.latest);
    const pending = !row.pinned && row.enabled && latest;
    const warning = pending && !versions.all && !versions.plugins;
    const label = !row.enabled ? "已停用" : row.pinned ? "已固定" : warning ? "暂缓更新" :
      versions.all && !versions.plugins ? "需新宿主" : versions.plugins && versions.plugins !== row.latest ? "有兼容版" :
      versions.all || versions.plugins ? "可直接更新" : !view.valid ? "本机版本" :
      !row.latest ? "本地安装" : isNewer(row.latest, row.current) ? "本机较新" : row.reason ? "本地版本" : "已是最新";
    return { id: row.id, name: t(row.name), icon: row.icon, pluginId: row.pluginId, latest: row.latest,
      all: versions.all || row.current, plugins: versions.plugins || row.current, host: row.current, current: row.current,
      description: describe(row), label: t(label), warning, pinned: row.pinned, pending };
  });
  return [host, ...plugins.sort((a, b) => Number(b.pending) - Number(a.pending) || Number(a.warning) - Number(b.warning))];
});
function describe(row: UpdateRow) {
  const { all, plugins } = targets(props.view, row);
  if (row.enabled && !row.pinned && plugins && plugins !== all && all) return t("只更新插件可升到") + " " + plugins + " · " + t("一同更新宿主可升到") + " " + all;
  if (row.enabled && row.reason && !row.pinned) return t(row.reason);
  if (row.pinned && isNewer(row.current, row.latest)) return t("已固定当前版本") + " · " + t("GitHub 最新版") + " " + row.latest;
  if (row.notes && (all || plugins)) return row.notes.split("\n")[0];
  return t(row.description || row.pluginId);
}
const pending = computed(() => cards.value.filter(c => c.pending));
const fixed = computed(() => cards.value.filter(c => c.pinned)
  .sort((a, b) => Number(isNewer(b.current, b.latest)) - Number(isNewer(a.current, a.latest))));
const sections = computed(() => [
  { key: "pending", title: "待更新", rows: pending.value },
  { key: "fixed", title: "已固定", rows: fixed.value },
  { key: "everything", title: "全部", rows: cards.value }
] as const);
const visible = computed(() => {
  const term = (search.value || "").trim().toLocaleLowerCase();
  if (!term) return sections.value.find(s => s.key === filter.value)?.rows ?? [];
  return cards.value.filter(c => [c.name, c.id, c.pluginId, c.current, c.description, c.latest].some(s => s?.toLocaleLowerCase().includes(term)));
});
watch(() => props.view.checked, () => {
  filter.value = pending.value.length ? "pending" : pinnedUpdates(props.view) ? "fixed" : "everything";
}, { immediate: true });
watch(() => pending.value.length, (count, previous) => {
  if (count && !previous) filter.value = "pending";
  if (!count && filter.value === "pending") filter.value = pinnedUpdates(props.view) ? "fixed" : "everything";
});
watch(() => pending.value.length, count => { if (!count && filter.value === "pending") filter.value = "everything"; });
watch(() => fixed.value.length, count => { if (!count && filter.value === "fixed") filter.value = "everything"; });
function toggleSearch() { searching.value = !searching.value; if (!searching.value) search.value = ""; }
</script>

<template>
  <section class="uc-list">
    <div class="list-control">
      <div class="sections">
        <template v-for="section in sections" :key="section.key">
          <button type="button" v-if="section.rows.length" :aria-pressed="!search && filter === section.key"
            @click="filter = section.key; search = ''">{{ t(section.title) }} <span>{{ section.rows.length }}</span></button>
        </template>
      </div>
      <div class="d-flex align-center">
        <v-btn variant="text" color="primary" size="small" prepend-icon="mdi-table-column" :aria-pressed="matrix" @click="matrix = !matrix">{{ t(matrix ? "返回列表" : "对比版本") }}</v-btn>
        <v-btn variant="text" icon="mdi-magnify" size="small" v-rr-tip="t('搜索插件')" :aria-label="t('搜索插件')" :aria-expanded="searching" @click="toggleSearch" />
      </div>
    </div>
    <v-text-field v-if="searching" v-model="search" autofocus hide-details clearable class="mb-3" :label="t('搜索全部插件或版本')" variant="outlined" density="compact" prepend-inner-icon="mdi-magnify" @keydown.esc="toggleSearch" />
    <RrEmptyState v-if="!visible.length" illustration="search" icon="mdi-magnify" :title="t('没有匹配的插件')" />
    <div v-else-if="matrix" class="matrix">
      <table>
        <thead><tr><th>{{ t("名称") }}</th><th>{{ t("当前") }}</th><th v-for="scope in scopes" :key="scope">{{ t(actions[scope]) }}</th><th>GitHub</th></tr></thead>
        <tbody>
          <tr v-for="card in visible" :key="card.id">
            <th><button type="button" @click="emit('open', card.id)">{{ card.name }}</button></th><td>{{ card.current }}</td>
            <td v-for="scope in scopes" :key="scope" :class="{ newer: card[scope] !== card.current }">{{ view.plans[scope].blocked ? "—" : card[scope] }}</td>
            <td>{{ card.latest || "—" }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <div v-else class="list-body">
      <button v-for="card in visible" :key="card.id" type="button" class="update-row" @click="emit('open', card.id)">
        <span class="emblem" :class="card.icon === 'mdi-cat' ? 'warm' : card.icon?.includes('monitor') ? 'sky' : !card.id ? 'brand' : ''">
          <img v-if="!card.id" :src="icon" alt="" width="30" height="30" />
          <v-icon v-else :icon="card.icon || 'mdi-puzzle-outline'" size="23" />
        </span>
        <span class="about">
          <strong>{{ card.name }}</strong>
          <small v-if="card.description" :title="card.description">{{ card.description }}</small>
        </span>
        <span class="numbers">
          {{ card.current }}
          <template v-if="card.all !== card.current || card.plugins !== card.current">
            <v-icon icon="mdi-arrow-right" size="16" /> <b>{{ card.all !== card.current ? card.all : card.plugins }}</b>
          </template>
          <span v-else-if="view.valid && card.pinned && isNewer(card.current, card.latest)" class="pin-latest">· GitHub {{ card.latest }}</span>
        </span>
        <RrStatusBadge class="compat" :tone="card.warning ? 'warning' : card.pinned ? 'neutral' : !card.id ? 'info' : card.pending ? 'success' : 'neutral'"
          :label="card.label" size="small" :dot="false" :icon="card.pinned && 'mdi-lock-outline'" />
        <v-icon class="caret" icon="mdi-chevron-right" size="19" />
      </button>
    </div>
  </section>
</template>

<style scoped>
.uc-list { margin-top: 22px; container-type: inline-size; color: var(--rr-muted); }
.list-control, .sections, .update-row, .numbers { display: flex; align-items: center; }
.list-control { gap: 8px; justify-content: space-between; flex-wrap: wrap; margin-bottom: 11px; }
.sections { flex-wrap: wrap; gap: 4px 0; }
.sections button { color: var(--rr-muted); font-size: .84rem; line-height: 1.5; padding: 4px 0; }
.sections button + button::before { content: ""; display: inline-block; width: 1px; background: var(--rr-border); height: 13px; margin: 0 12px; vertical-align: middle; }
.sections button[aria-pressed="true"] { color: var(--rr-heading); font-weight: 680; font-size: 1rem; }
.sections span { font-size: .78rem; font-variant-numeric: tabular-nums; }
.sections button:hover, .matrix button:hover { color: var(--rr-accent-text); }
.matrix, .list-body { border: 1px solid var(--rr-border); border-radius: 13px; background: var(--rr-surface); overflow: hidden; }
.update-row { width: 100%; text-align: left; padding: 16px 20px; min-height: 78px; gap: 16px; position: relative; }
.update-row + .update-row::before { content: ""; position: absolute; top: 0; inset-inline: 20px; border-top: 1px solid var(--rr-border-soft); }
.update-row:hover, .matrix tr:hover { background: var(--rr-subtle); }
.update-row:focus-visible { outline: 2px solid var(--rr-accent-strong); outline-offset: -3px; }
.emblem { flex: none; display: grid; place-items: center; height: 42px; width: 42px; border-radius: 11px; color: var(--rr-accent-text); background: var(--rr-accent-surface); }
.warm { color: var(--rr-warning-text); background: var(--rr-warning-surface); }
.sky { color: var(--rr-info-text); background: var(--rr-info-surface); }
.brand { background: var(--rr-surface); border: 1px solid var(--rr-border-soft); }
.about { flex: 1; min-width: 0; }
.about strong, .numbers b, .matrix th { color: var(--rr-heading); font-weight: 650; }
.about strong { font-size: .96rem; overflow-wrap: anywhere; }
.about small { display: block; margin-top: 3px; font-size: .813rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.numbers { justify-content: flex-end; gap: 9px; font-variant-numeric: tabular-nums; font-size: .85rem; }
.pin-latest { display: none; }
.compat { margin-left: 12px; justify-self: end; }
.matrix { overflow-x: auto; }
.matrix table { width: 100%; border-collapse: collapse; font-size: .86rem; font-variant-numeric: tabular-nums; }
.matrix th, .matrix td { text-align: left; padding: 13px 16px; white-space: nowrap; }
.matrix thead, .matrix thead th { background: var(--rr-subtle); }
.matrix tbody th, .matrix td { border-top: 1px solid var(--rr-border-soft); }
.matrix th:first-child { position: sticky; left: 0; background: var(--rr-surface); box-shadow: 1px 0 var(--rr-border-soft); }
.matrix th button { font-weight: 600; white-space: normal; max-width: min(38vw, 240px); overflow-wrap: anywhere; text-align: left; }
.matrix .newer { color: var(--rr-accent-text); font-weight: 700; background: var(--rr-accent-surface); }
@container (max-width: 660px) {
  .update-row { display: grid; grid-template-columns: 36px minmax(0, 1fr) auto; grid-template-areas: "icon about state" "icon version more"; gap: 5px 10px; padding: 14px 12px; }
  .update-row + .update-row::before { inset-inline: 12px; }
  .emblem { grid-area: icon; width: 36px; height: 36px; align-self: start; }
  .about { grid-area: about; }
  .compat { grid-area: state; margin-left: 0; }
  .caret { grid-area: more; justify-self: end; }
  .numbers { grid-area: version; grid-column-end: -1; padding-inline-end: 23px; justify-content: flex-start; flex-wrap: wrap; gap: 3px 6px; overflow-wrap: anywhere; }
  .pin-latest { display: inline; color: var(--rr-accent-text); }
  .about small { display: none; }
  .matrix th, .matrix td { padding: 11px; }
}
</style>
