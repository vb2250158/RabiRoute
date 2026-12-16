<script setup lang="ts">
import { computed, ref, shallowRef, watch } from "vue";
import { useI18n } from "../i18n";
import { requestUpdate, type Compatibility, type Relation, type UpdateRow, type UpdateView } from "./client";
import Relations from "./Relations.vue";

const props = defineProps<{ row: UpdateRow; view: UpdateView }>();
const emit = defineEmits<{ back: [] }>();
const { t } = useI18n();
type Row = { id: string; range: string; kind: "plugins" | "components"; optional: boolean; feature: string };
const initial = props.row.rules;
const version = ref(props.row.current);
const simpleRange = /^(?:>=(\d+\.\d+\.\d+))?(?:\s*<(\d+\.\d+\.\d+))?$/;
const range = simpleRange.exec(initial.host.trim());
const advanced = ref(!range);
const raw = ref(initial.host);
const min = ref(range?.[1] ?? "");
const max = ref(range?.[2] ?? "");
const host = computed(() => advanced.value ? raw.value.trim() :
  [min.value.trim() && ">=" + min.value.trim(), max.value.trim() && "<" + max.value.trim()].filter(Boolean).join(" "));
function toggleRange() {
  if (!advanced.value) raw.value = host.value;
  else {
    const bounds = simpleRange.exec(raw.value.trim());
    if (!bounds && raw.value.trim()) {
      const exact = /^=?(\d+\.\d+)\.(\d+)$/.exec(raw.value.trim());
      if (!exact || Number(exact[2]) >= 999999999) {
        error.value = t("请用表达式编辑此范围，或清空后填写上下限。");
        return;
      }
      min.value = exact[1] + "." + exact[2];
      max.value = exact[1] + "." + (Number(exact[2]) + 1);
    } else {
      min.value = bounds?.[1] ?? "";
      max.value = bounds?.[2] ?? "";
    }
  }
  advanced.value = !advanced.value;
}
const rows = ref<Row[]>((["plugins", "components"] as const).flatMap(kind =>
  (initial[kind] ?? []).map(x => ({ kind, id: x.id, range: x.range, optional: !!x.optional, feature: x.feature ?? "" }))));
const caps = ref([...props.row.requires, ...props.row.optional].map(cap => ({
  cap, optional: props.row.optional.includes(cap), provider: initial.providers?.[cap]?.id,
  range: initial.providers?.[cap]?.range ?? "", feature: initial.features?.[cap] ?? ""
})));
const plugins = computed(() => [...new Map(props.view.rows.filter(p => p.pluginId !== props.row.pluginId).map(p => [
  p.pluginId, { title: t(p.name) + " · " + p.pluginId, value: p.pluginId, provides: p.provides }
])).values()]);
function add(kind: Row["kind"]) {
  rows.value.push({ kind, id: "", range: ">=0.0.0", optional: false, feature: "" });
}
const draft = computed<Compatibility>(() => {
  const rules: Compatibility = { schemaVersion: 1, pluginId: props.row.pluginId, version: version.value.trim(), host: host.value };
  for (const item of caps.value) {
    if (item.provider || item.range.trim()) (rules.providers ??= {})[item.cap] =
      { ...(item.provider && { id: item.provider }), range: item.range.trim() || ">=0.0.0" };
    if (item.optional && item.feature.trim()) (rules.features ??= {})[item.cap] = item.feature.trim();
  }
  for (const entry of rows.value) {
    const list = rules[entry.kind] ?? [];
    list.push({ id: (entry.id || "").trim(), range: entry.range.trim(),
      ...(entry.optional && { optional: true }), ...(entry.feature.trim() && { feature: entry.feature.trim() }) });
    rules[entry.kind] = list;
  }
  return rules;
});
const error = ref("");
const preview = shallowRef<{ rules: Compatibility; relations: Relation[]; latest?: Relation[] }>();
watch(draft, (rules, _, cleanup) => {
  preview.value = undefined;
  error.value = "";
  const request = new AbortController();
  const timer = window.setTimeout(async () => {
    try {
      const result = await requestUpdate<NonNullable<typeof preview.value>>("author", { instanceId: props.row.id, rules }, request.signal);
      if (!request.signal.aborted) preview.value = result;
    } catch (e) { if (!request.signal.aborted) error.value = (e as Error).message; }
  }, 400);
  cleanup(() => { window.clearTimeout(timer); request.abort(); });
}, { immediate: true });
const json = computed(() => JSON.stringify(preview.value?.rules ?? draft.value, null, 2) + "\n");
function download() {
  if (!preview.value) return;
  const url = URL.createObjectURL(new Blob([json.value], { type: "application/json" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "update.json";
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function result(items: Relation[]) {
  return items.every(item => item.optional || item.state === "ready") ? t("满足必需依赖") : t("有依赖未满足");
}
</script>

<template>
  <v-card-text class="rules">
    <p>{{ t("预览新版本的兼容范围，导出后随插件发布。已安装的版本不会改变。") }}</p>
    <div class="rule-heading"><h3>{{ t("发布版本") }}</h3><span>{{ t(row.name) }}</span></div>
    <v-text-field v-model="version" :label="t('插件版本')" variant="outlined" density="compact" hide-details />
    <div class="rule-heading">
      <h3>{{ t("宿主版本") }}</h3>
      <v-btn size="small" variant="text" @click="toggleRange">{{ t(advanced ? "填写上下限" : "输入范围表达式") }}</v-btn>
    </div>
    <v-text-field v-if="advanced" v-model="raw" :label="t('版本范围')" variant="outlined" density="compact" hide-details />
    <div v-else class="rule-pair">
      <v-text-field v-model="min" :label="t('最低版本（包含）')" variant="outlined" density="compact" hide-details />
      <v-text-field v-model="max" :label="t('版本上限（不含）')" variant="outlined" density="compact" hide-details />
    </div>
    <small>{{ t("示例") }}　&gt;=0.15.249 &lt;0.16.0</small>
    <template v-if="caps.length">
      <div class="rule-heading"><h3>{{ t("运行时能力") }}</h3></div>
      <p>{{ t("能力的依赖类型来自 rabi.plugin.json，可在这里指定提供方和版本。") }}</p>
      <div v-for="cap in caps" :key="cap.cap" class="rule-entry">
        <strong>{{ cap.cap }} · {{ t(cap.optional ? "联动" : "必需") }}</strong>
        <div class="rule-pair">
          <v-combobox v-if="!cap.cap.startsWith('host.')" v-model="cap.provider" :items="plugins.filter(p => p.provides.includes(cap.cap))" :return-object="false"
            variant="outlined" density="compact" clearable hide-details :label="t('提供方（自动匹配）')" />
          <v-text-field v-model="cap.range" :label="t('版本范围（选填）')" variant="outlined" density="compact" hide-details />
        </div>
        <v-text-field v-if="cap.optional" v-model="cap.feature" :label="t('联动功能说明')" maxlength="160" variant="outlined" density="compact" hide-details />
      </div>
    </template>
    <div class="rule-heading"><h3>{{ t("组件与插件") }}</h3></div>
    <p>{{ t("搜索本机已有的项目，也可以直接填写未安装的组件或插件 ID。") }}</p>
    <div v-for="(entry, index) in rows" :key="index" class="rule-entry">
      <div class="rule-pair">
        <v-combobox v-model="entry.id" :label="t(entry.kind === 'components' ? '组件' : '插件')" :items="entry.kind === 'components' ? view.availableComponents : plugins" :return-object="false"
          variant="outlined" density="compact" hide-details />
        <v-text-field v-model="entry.range" :label="t('版本范围')" variant="outlined" density="compact" hide-details />
      </div>
      <div class="d-flex align-center justify-space-between">
        <v-btn-toggle v-model="entry.optional" density="compact" mandatory color="primary" variant="tonal">
          <v-btn :value="false" size="small">{{ t("必需") }}</v-btn><v-btn :value="true" size="small">{{ t("联动") }}</v-btn>
        </v-btn-toggle>
        <v-btn icon="mdi-delete-outline" :aria-label="t('移除')" variant="text" size="small" @click="rows.splice(index, 1)" />
      </div>
      <v-text-field v-if="entry.optional" v-model="entry.feature" :label="t('联动功能说明')" maxlength="160" variant="outlined" density="compact" hide-details />
    </div>
    <div class="d-flex flex-wrap ga-2">
      <v-btn size="small" prepend-icon="mdi-plus" variant="tonal" @click="add('components')">{{ t("添加组件") }}</v-btn>
      <v-btn size="small" prepend-icon="mdi-plus" variant="tonal" @click="add('plugins')">{{ t("添加插件") }}</v-btn>
    </div>
    <div class="rule-preview" aria-live="polite">
      <strong>{{ t("兼容性预览") }}</strong>
      <span v-if="error" role="alert">{{ t(error) }}</span>
      <template v-else-if="preview">
        <div><span>{{ t("本机宿主") }} {{ view.host }}</span><b>{{ result(preview.relations) }}</b></div>
        <div v-if="preview.latest"><span>{{ t("最新宿主") }} {{ view.latest }}</span><b>{{ result(preview.latest) }}</b></div>
      </template>
      <v-progress-linear v-else indeterminate color="primary" />
    </div>
    <details v-if="preview"><summary>{{ t("查看依赖检查结果") }}</summary><Relations :items="preview.relations" :view="view" /></details>
    <details><summary>{{ t("查看发布声明") }}</summary><pre data-no-i18n>{{ json }}</pre></details>
    <small>plugins/updates/{{ row.pluginId }}/update.json</small>
  </v-card-text>
  <v-card-actions>
    <v-spacer />
    <v-btn variant="text" @click="emit('back')">{{ t("返回详情") }}</v-btn>
    <v-btn variant="flat" color="primary" prepend-icon="mdi-download-outline" :disabled="!preview" @click="download">{{ t("导出声明") }}</v-btn>
  </v-card-actions>
</template>

<style scoped>
.rules { overflow-wrap: anywhere; color: var(--rr-muted); font-size: .88rem; }
.rules h3, .rules strong { color: var(--rr-heading); }
.rules h3 { font-size: 1rem; }
.rules small { display: block; margin-top: 8px; }
.rule-heading, .rule-preview div { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px; }
.rule-heading { margin: 20px 0 12px; }
.rule-pair { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 210px), 1fr)); gap: 12px; }
.rule-entry { display: grid; gap: 10px; padding: 14px 0; border-top: 1px solid var(--rr-border-soft); }
.rule-preview { display: grid; gap: 8px; margin: 20px 0 12px; border-radius: 12px; padding: 16px; background: var(--rr-accent-surface); }
.rule-preview b { color: var(--rr-accent-text); }
.rule-preview [role="alert"] { color: var(--rr-error-text); }
summary { cursor: pointer; margin-top: 10px; color: var(--rr-accent-text); }
pre { white-space: pre-wrap; font-size: .8rem; padding: 12px; border-radius: 8px; background: var(--rr-subtle); }
</style>
