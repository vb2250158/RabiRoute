<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "../i18n";
import RrStatusBadge from "../components/ui/RrStatusBadge.vue";
import type { Relation, UpdateView } from "./client";

const props = defineProps<{ items: Relation[]; view: UpdateView }>();
const { t } = useI18n();
const groups = computed(() => [
  { name: "必需依赖", optional: false, help: "缺少时先补齐依赖，无法满足时保留原版。" },
  { name: "可选联动", optional: true, help: "缺少时仅影响下面的联动功能，不会阻止更新。" }
].map(group => ({ ...group, items: props.items.filter(item => item.optional === group.optional) })));
const state = { ready: "已满足", missing: "未安装", disabled: "已停用", unavailable: "未就绪", incompatible: "版本不符", ambiguous: "多个提供方" };
const categories = { host: "宿主", plugin: "插件", component: "组件", capability: "能力" };
function title(item: Relation) {
  const provider = props.view.rows.find(p => p.pluginId === item.provider);
  if (provider) return t(provider.name);
  if (item.kind === "host") return "RabiRoute " + t("宿主");
  if (item.kind === "component" && item.id === "node") return "Node.js";
  if (item.kind === "capability" && item.id.startsWith("host.")) return t("宿主能力") + " · " + item.id.slice(5).split("@")[0].split(".").at(-1);
  return item.provider || item.id;
}
</script>
<template>
  <section v-for="group in groups" :key="group.name" class="relations">
    <h3><v-icon size="18" :icon="group.optional ? 'mdi-link-variant' : 'mdi-puzzle-outline'" /> {{ t(group.name) }} <small>{{ group.items.length }}</small></h3>
    <p v-if="group.items.length">{{ t(group.help) }}</p>
    <p v-else>{{ t(group.optional ? "没有声明可选联动" : "无需其他组件") }}</p>
    <div v-for="item in group.items" :key="item.kind + item.id" class="edge">
      <div>
        <strong>{{ title(item) }} <span v-if="item.range" class="range">{{ item.range }}</span></strong>
        <div v-if="item.feature" class="feature">{{ t(item.feature) }}</div>
        <small>{{ t(categories[item.kind]) }} · {{ item.id }}<template v-if="item.version"> · {{ t("当前") }} {{ item.version }}</template></small>
      </div>
      <RrStatusBadge :label="t(item.optional && item.state === 'ready' ? '可联动' : state[item.state])"
        :tone="item.state === 'ready' ? 'success' : group.optional ? 'neutral' : 'warning'" :dot="false" size="small" />
    </div>
  </section>
</template>
<style scoped>
.relations { margin-block: 20px; }
.relations h3 { display: flex; align-items: center; gap: 7px; font-size: .98rem; color: var(--rr-heading); }
.relations p, .relations small, .range { font-size: .79rem; color: var(--rr-muted-soft); font-weight: 400; }
.relations p { margin: 5px 0 8px; }
.edge { display: flex; gap: 10px; justify-content: space-between; align-items: center; padding: 10px 0; border-bottom: 1px solid var(--rr-border-soft); overflow-wrap: anywhere; }
.edge > div:first-child { min-width: 0; }
.edge > :last-child { flex: none; }
.edge strong { font-size: .89rem; font-weight: 620; color: var(--rr-heading); }
.edge small { display: block; margin-top: 3px; font-size: .74rem; }
.feature { color: var(--rr-text); margin-top: 3px; font-size: .84rem; }
.range { font-variant-numeric: tabular-nums; margin-inline-start: 5px; }
</style>
