<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "../../i18n/index";
import RrEmptyState from "./RrEmptyState.vue";
import RrSkeleton from "./RrSkeleton.vue";

export interface RrTableHeader {
  key: string;
  title: string;
  align?: "start" | "center" | "end";
  width?: string;
}

const props = withDefaults(defineProps<{
  headers: RrTableHeader[];
  items: readonly unknown[];
  rowKey?: string;
  loading?: boolean;
  error?: string;
  errorTitle?: string;
  emptyTitle?: string;
  emptyDescription?: string;
  emptyIcon?: string;
  maxHeight?: string;
  stickyHeader?: boolean;
  /** The label and primary measurement shown above the other fields on narrow screens. */
  compactColumns?: readonly [string, string];
  compactContext?: readonly string[];
}>(), {
  rowKey: "id",
  loading: false,
  error: "",
  errorTitle: "",
  emptyTitle: "",
  emptyDescription: "",
  emptyIcon: "mdi-table-off",
  maxHeight: "",
  stickyHeader: true
});

const { t } = useI18n();
const hasRows = computed(() => props.items.length > 0);
const summaryHeaders = computed(() => {
  const columns = props.compactColumns;
  if (!columns) return [];
  const [label, metric] = columns.map(key => props.headers.find(header => header.key === key));
  return label && metric ? [label, metric] : [];
});
const contextHeaders = computed(() => props.headers.filter(header => props.compactContext?.includes(header.key)));
const detailHeaders = computed(() => props.headers.filter(header => !summaryHeaders.value.includes(header) && !contextHeaders.value.includes(header)));
const resolvedErrorTitle = computed(() => props.errorTitle || t("读取失败"));
const resolvedEmptyTitle = computed(() => props.emptyTitle || t("暂无数据"));

function keyOf(item: unknown, index: number): string | number {
  const value = (item as Record<string, unknown> | null)?.[props.rowKey];
  return typeof value === "string" || typeof value === "number" ? value : index;
}

function valueOf(item: unknown, key: string): unknown {
  return (item as Record<string, unknown> | null)?.[key];
}
</script>

<template>
  <div class="rr-table" :class="{ 'rr-table--static': !stickyHeader, 'rr-table--adaptive': summaryHeaders.length, 'rr-table--wide': summaryHeaders.length && headers.length > 6 }">
    <slot name="toolbar" />
    <RrEmptyState
      v-if="error"
      icon="mdi-alert-circle-outline"
      :title="resolvedErrorTitle"
      :description="error"
    >
      <template v-if="$slots['error-actions']" #actions>
        <slot name="error-actions" />
      </template>
    </RrEmptyState>
    <RrSkeleton v-else-if="loading && !hasRows" variant="list" :lines="5" />
    <RrEmptyState
      v-else-if="!hasRows"
      :icon="emptyIcon"
      :title="resolvedEmptyTitle"
      :description="emptyDescription"
    >
      <template v-if="$slots['empty-actions']" #actions>
        <slot name="empty-actions" />
      </template>
    </RrEmptyState>
    <div v-else class="rr-table__scroll" :class="{ 'rr-table__scroll--bounded': maxHeight }" :style="maxHeight ? { maxHeight } : undefined">
      <table class="rr-table__table">
        <thead>
          <tr>
            <th
              v-for="header in headers"
              :key="header.key"
              scope="col"
              :class="header.align && header.align !== 'start' ? `rr-table__cell--${header.align}` : undefined"
              :style="header.width ? { width: header.width } : undefined"
            >{{ header.title }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(item, index) in items" :key="keyOf(item, index)">
            <td
              v-for="header in headers"
              :key="header.key"
              :class="header.align && header.align !== 'start' ? `rr-table__cell--${header.align}` : undefined"
            >
              <slot :name="`cell-${header.key}`" :item="item" :value="valueOf(item, header.key)" :index="index">{{ valueOf(item, header.key) }}</slot>
            </td>
          </tr>
        </tbody>
      </table>
      <div v-if="summaryHeaders.length" class="rr-table__cards">
        <details v-for="(item, index) in items" :key="keyOf(item, index)">
          <summary>
            <span v-for="(header, position) in summaryHeaders" :key="header.key">
              <small v-if="position || !contextHeaders.length">{{ header.title }}</small>
              <strong>
                <slot :name="'cell-' + header.key" :item="item" :value="valueOf(item, header.key)" :index="index">{{ valueOf(item, header.key) }}</slot>
              </strong>
              <small v-if="!position && contextHeaders.length">
                <template v-for="(field, offset) in contextHeaders" :key="field.key">
                  <span v-if="offset"> · </span>
                  <slot :name="'cell-' + field.key" :item="item" :value="valueOf(item, field.key)" :index="index">{{ valueOf(item, field.key) }}</slot>
                </template>
              </small>
            </span>
            <v-icon size="18" icon="mdi-chevron-down" aria-hidden="true" />
          </summary>
          <dl>
            <div v-for="header in detailHeaders" :key="header.key">
              <dt>{{ header.title }}</dt>
              <dd>
                <slot :name="'cell-' + header.key" :item="item" :value="valueOf(item, header.key)" :index="index">{{ valueOf(item, header.key) }}</slot>
              </dd>
            </div>
          </dl>
        </details>
      </div>
    </div>
  </div>
</template>

<style scoped>
.rr-table--adaptive { container:rr-data / inline-size; }
.rr-table__cards { display:none; font-variant-numeric:tabular-nums; overflow-wrap:anywhere; }
.rr-table__cards details + details { border-top:1px solid var(--rr-border); }
.rr-table__cards summary {
  display:grid; grid-template-columns:minmax(0,1.4fr) minmax(0,1fr) auto; align-items:center;
  gap:10px; padding:12px 2px; cursor:pointer; list-style:none; font-size:14px; color:var(--rr-heading);
}
.rr-table__cards summary::-webkit-details-marker { display:none; }
.rr-table__cards summary > span { display:grid; gap:4px; }
.rr-table__cards summary > span:nth-child(2) { text-align:end; color:var(--rr-accent-text); }
.rr-table__cards small, .rr-table__cards dt { color:var(--rr-muted); font-size:12px; }
.rr-table__cards details[open] .v-icon { transform:rotate(180deg); }
.rr-table__cards dl { display:grid; gap:6px; padding:12px; margin:0 0 12px; background:var(--rr-subtle); border-radius:var(--rr-radius-m); }
.rr-table__cards dl div { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,2fr); gap:8px; }
.rr-table__cards dd { margin:0; text-align:end; font-size:13px; }
@container rr-data (max-width: 54rem) {
  .rr-table--wide .rr-table__table { display:none; }
  .rr-table--wide .rr-table__cards { display:block; }
}
@container rr-data (max-width: 38rem) {
  .rr-table__table { display:none; }
  .rr-table__cards { display:block; }
}
</style>
