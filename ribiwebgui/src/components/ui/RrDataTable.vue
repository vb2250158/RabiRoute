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
  <div class="rr-table" :class="{ 'rr-table--static': !stickyHeader }">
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
    </div>
  </div>
</template>
