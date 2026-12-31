<script setup lang="ts">
import { computed, nextTick, onMounted, onBeforeUnmount, ref, watch, type VNodeRef } from 'vue';
import { createHistoryDeviceRows, historyConversationRows, type HistoryConversationDevice, type HistoryConversationItem, type HistoryDeviceRow } from '../../historyConversationPresentation';
import { useHistoryConversationLayout } from '../../historyConversationLayout';
import { bindChatHistoryScroll } from '../../personaChatHistoryLayout';
import { qqConversationTime } from '../../qqChatLayout';
import { useI18n } from '../../i18n/index';
import { sessionLabels } from '../../historySessionState';
import AgentAvatar from '../../components/AgentAvatar.vue';
import RrEmptyState from '../../components/ui/RrEmptyState.vue';
import RrSkeleton from '../../components/ui/RrSkeleton.vue';
const props = defineProps<{items:HistoryConversationItem[];grouped?:boolean;compact?:boolean;flatSessions?:boolean;previewRows?:boolean;projectPreviewLimit?:number;selected:string;search:string;loading?:boolean;detailsTitle?:string;hasDetails?:boolean;detailOpen?:boolean;infoOpen?:boolean;
  /** Count for a caller that renders its own list through the list slot. */
  conversationCount?:number;listLabel?:string;searchLabel?:string;countLabel?:string;
  /** Two-level device tree; omitted keeps the original single-group list. */
  devices?:HistoryConversationDevice[];deviceLoading?:ReadonlySet<string>;deviceStatus?:ReadonlyMap<string,string>;revealSelected?:boolean}>();
const emit = defineEmits<{select:[string];search:[];'update:search':[string];'update:detailOpen':[boolean];'update:infoOpen':[boolean];back:[];expandDevice:[string];'details-visible':[boolean]}>();
const {t,locale} = useI18n();
const collapsedGroups = ref(new Set<string>()), expandedGroups = ref(new Set<string>()), collapsedDevices = ref(new Set<string>());
/** A device without `defaultOpen` starts folded, so one computer's sessions never bury the others. */
const seededDevices = new Set<string>();
watch(() => props.devices, devices => {
  if (!devices) return;
  const next = new Set(collapsedDevices.value);
  let changed = false;
  for (const device of devices) {
    const key = `device:${device.key}`;
    if (seededDevices.has(key)) continue;
    seededDevices.add(key);
    if (device.defaultOpen !== true) { next.add(key); changed = true; }
  }
  if (changed) collapsedDevices.value = next;
}, { immediate: true });
const previewLimit = computed(() => props.projectPreviewLimit ?? 5);
const items = computed(() => props.items);
/** Device and project collapse share one key set so the tree filters both levels. */
const collapsedKeys = computed(() => new Set([...collapsedDevices.value, ...collapsedGroups.value]));
const deviceRows = computed(() => props.devices && createHistoryDeviceRows(items.value, props.devices));
const rows = computed<HistoryDeviceRow[]>(previous => {
  if (props.flatSessions) {
    // Vuetify drops every measured offset when its items change. Keep the
    // virtual rows while their keys stay in order, reading fresh data on paint.
    const current = items.value;
    if (previous?.length === current.length && current.every((item, i) => previous[i]!.key === item.key)) return previous;
    return current.map(({ key }, index) => ({
      kind: 'conversation' as const, key,
      get conversation() { return items.value[index]!; }
    }));
  }
  return deviceRows.value
    ? deviceRows.value(collapsedKeys.value, { limit: previewLimit.value, expanded: expandedGroups.value, status: props.deviceStatus })
    : historyConversationRows(items.value, Boolean(props.grouped), collapsedGroups.value,
        props.projectPreviewLimit ? { limit: props.projectPreviewLimit, expanded: expandedGroups.value } : undefined) as HistoryDeviceRow[];
});
const rowHeight = computed(() => props.flatSessions ? 68 : props.previewRows ? 72 : props.compact ? 30 : 40);
/** A device with no loaded rows asks its owner once, then the caller streams them in. */
function toggleDevice(row: Extract<HistoryDeviceRow,{kind:'device'}>) {
  const next = new Set(collapsedDevices.value);
  if (next.has(row.key)) { next.delete(row.key); markReveal(); }
  else { next.add(row.key); return; }
  collapsedDevices.value = next;
  if (!row.loaded && row.device.status !== 'offline') emit('expandDevice', row.device.key);
}
function deviceExpanded(key:string) { return !collapsedDevices.value.has(key); }
/** Projects start folded so the device and project overview stays visible without scrolling. */
const seededProjects = new Set<string>();
const OPEN_PROJECTS_PER_DEVICE = 0;
watch(rows, list => {
  if (props.flatSessions) return;
  const next = new Set(collapsedGroups.value);
  const opened = new Map<string, number>();
  let changed = false;
  for (const row of list) {
    if (row.kind !== 'group' || seededProjects.has(row.key)) continue;
    seededProjects.add(row.key);
    const used = opened.get(row.deviceKey) ?? 0;
    opened.set(row.deviceKey, used + 1);
    if (used >= OPEN_PROJECTS_PER_DEVICE) { next.add(row.key); changed = true; }
  }
  if (changed) collapsedGroups.value = next;
}, { immediate: true });
function expandGroup(key:string) { markReveal(); expandedGroups.value = new Set([...expandedGroups.value,key]); }
function toggleGroup(key:string) {
  const next = new Set(collapsedGroups.value);
  if (next.has(key)) { next.delete(key); markReveal(); } else next.add(key);
  collapsedGroups.value = next;
}
/** Rows mounted right after a fold opens rise in one after another; rows mounted by scrolling stay still. */
let revealUntil = 0, revealCount = 0;
function markReveal() { revealUntil = performance.now() + 400; revealCount = 0; }
const vReveal = {
  mounted(element: HTMLElement) {
    if (performance.now() > revealUntil) return;
    element.style.setProperty('--reveal-index', String(Math.min(revealCount++, 14)));
    element.classList.add('is-revealing');
  }
};
/** Arrow keys walk the visible sessions and Enter opens the focused one. */
const focusedKey = ref('');
const sessionRows = computed(() => rows.value.filter((row): row is Extract<HistoryDeviceRow,{kind:'conversation'}> => row.kind === 'conversation'));
watch(() => props.selected, value => { focusedKey.value = value; }, { immediate: true });
async function moveFocus(step: number) {
  const list = sessionRows.value;
  if (!list.length) return;
  const index = list.findIndex(row => row.key === (focusedKey.value || props.selected));
  const next = index === -1 ? (step > 0 ? 0 : list.length - 1) : Math.min(list.length - 1, Math.max(0, index + step));
  focusedKey.value = list[next]!.key;
  if (props.flatSessions) {
    const key = focusedKey.value;
    await nextTick();
    if (key !== focusedKey.value) return;
    const selector = key === props.selected ? '.history-session-row.v-list-item--active' : '.history-session-row.is-focused';
    const row = root.value?.querySelector<HTMLElement>(selector);
    if (row) {
      row.focus({ preventScroll:true });
      row.scrollIntoView({ block:'nearest', inline:'nearest' });
      return;
    }
  }
  const indexInList = rows.value.findIndex(row => row.key === focusedKey.value);
  if (indexInList >= 0) conversationList.value?.scrollToIndex(indexInList);
}
function searchEnter(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  emit('search');
}
function flatListKey(event: KeyboardEvent) {
  if (!props.flatSessions || !['ArrowDown','ArrowUp','Enter'].includes(event.key)) return;
  if (event.key === 'Enter' && !focusedKey.value) return;
  // The virtual list owns focus, including rows outside Vuetify's mounted window.
  event.stopPropagation();
  listKey(event);
}
function listKey(event: KeyboardEvent) {
  if (event.key === 'ArrowDown') { event.preventDefault(); moveFocus(1); }
  else if (event.key === 'ArrowUp') { event.preventDefault(); moveFocus(-1); }
  else if (event.key === 'Enter' && focusedKey.value && sessionRows.value.some(row => row.key === focusedKey.value)) { event.preventDefault(); choose(focusedKey.value); }
}
const conversationList = ref<{scrollToIndex(index: number): void}>();
watch(() => props.flatSessions && props.search.trim(), needle => {
  if (needle) conversationList.value?.scrollToIndex(0);
});
const selectedItem = computed(() => props.revealSelected ? items.value.find(item => item.key === props.selected) : undefined);
watch([() => selectedItem.value?.key, () => selectedItem.value?.device?.key, () => selectedItem.value?.group?.key], async ([key, device, project]) => {
  if (!key || !device || project === undefined) return;
  if (props.flatSessions) {
    await nextTick();
    const index = rows.value.findIndex(row => row.key === key);
    if (index >= 0 && !root.value?.querySelector('.history-session-row.v-list-item--active')) conversationList.value?.scrollToIndex(index);
    return;
  }
  const deviceKey = `device:${device}`, projectKey = `project:${device}:${project}`;
  seededDevices.add(deviceKey);
  seededProjects.add(projectKey);
  markReveal();
  collapsedDevices.value.delete(deviceKey);
  collapsedGroups.value.delete(projectKey);
  if (!rows.value.some(row => row.key === key)) expandGroup(projectKey);
  await nextTick();
  if (selectedItem.value?.key !== key || root.value?.querySelector('.history-session-row.v-list-item--active')) return;
  const index = rows.value.findIndex(row => row.key === key);
  if (index !== -1) conversationList.value?.scrollToIndex(index);
}, { flush: 'post', immediate: true });
const localDetail = ref(false), localInfo = ref(false), root = ref<HTMLElement>(), scrollElement = ref<HTMLElement>(), scrollContent = ref<HTMLElement>();
let scrollBinding: ReturnType<typeof bindChatHistoryScroll> | undefined;
onMounted(() => { if (scrollElement.value && scrollContent.value) scrollBinding = bindChatHistoryScroll(scrollElement.value, scrollContent.value); });
onBeforeUnmount(() => { scrollBinding?.dispose(); });
function restoreScroll(top:number) { scrollBinding?.restorePosition(top); }
defineExpose({ scrollElement, restoreScroll });
const detailOpen = computed({ get: () => props.detailOpen ?? localDetail.value, set: value => { localDetail.value = value; emit('update:detailOpen', value); } });
const infoOpen = computed({ get: () => props.infoOpen ?? localInfo.value, set: value => { localInfo.value = value; emit('update:infoOpen', value); } });
const {width,maximum,detailsVisible,detailsWidth,detailsMaximum,dragging,start,move,stop,key,reset,details} = useHistoryConversationLayout(root, () => Boolean(props.hasDetails));
watch(() => Boolean(props.hasDetails && (detailsVisible.value || infoOpen.value)), visible => emit('details-visible', visible), { immediate: true });
const style = computed(() => ({'--history-row-height': rowHeight.value + 'px','--history-list-width': `${width.value}px`,'--history-details-width': `${detailsWidth.value}px`}));
function choose(value:string) { emit('select',value); detailOpen.value=true; }
function back() { emit('back'); detailOpen.value=false; }
function clearSearch() { emit('update:search',''); emit('search'); }
function date(value:string) { const time=new Date(value).getTime(); return Number.isFinite(time)?qqConversationTime(time/1000,undefined,locale.value):''; }function fullDate(value:string) { const date=new Date(value); return Number.isFinite(date.getTime())?date.toLocaleString(locale.value):''; }
const projectCount = computed(() => new Set(rows.value.filter(row => row.kind === 'group').map(row => (row as Extract<HistoryDeviceRow,{kind:'group'}>).deviceKey)).size);
// Background key aliases do not represent a user opening another conversation.
watch(() => props.selected, () => { if(props.infoOpen===undefined) infoOpen.value=false; });
</script>
<template>
  <div ref="root" class="history-conversations" :class="{'history-project-view':grouped,'history-compact':compact,'history-flat':flatSessions,'history-previews':previewRows,'history-tree':Boolean(devices),'history-with-details':hasDetails,'history-detail-open':detailOpen,'history-dragging':dragging||details.dragging.value}" :style="style">
    <aside class="history-list" :aria-label="t(listLabel || '会话列表')">
      <div class="history-search"><v-text-field :model-value="search" @update:model-value="emit('update:search',$event||'')" @keydown.enter="searchEnter" :placeholder="t(searchLabel || (flatSessions ? '搜索会话' : '搜索会话或任务'))" :aria-label="t(searchLabel || '搜索会话或任务')" prepend-inner-icon="mdi-magnify" density="compact" variant="solo-filled" flat clearable hide-details /><slot name="list-actions" /></div>
      <div class="history-list-meta">
        <span class="history-list-count">{{ conversationCount ?? items.length }} {{ t(countLabel || '个会话') }}</span>
        <span v-if="loading" class="history-list-state">{{ t('正在加载') }}</span>
        <span v-else-if="!flatSessions && search.trim()" class="history-list-state">{{ t('按搜索词筛选') }}</span>
        <span v-else-if="devices" class="history-list-state">{{ devices.length }} {{ t('个节点') }} · {{ projectCount }} {{ t('个项目') }}</span>
      </div>
      <v-progress-linear v-if="loading && items.length" indeterminate :aria-label="t('正在加载历史记录')" />
      <slot name="list-notice" />
      <v-list class="history-session-scroll" bg-color="transparent" tabindex="0" @keydown.capture="flatListKey" @keydown="!flatSessions && listKey($event)">
        <slot name="list">
        <template v-if="loading && !items.length">
          <div role="status" :aria-label="t('正在加载历史记录')"><RrSkeleton variant="list" :lines="6" /></div>
        </template>
        <template v-else>
        <v-virtual-scroll ref="conversationList" :items="rows" item-key="key" :item-height="rowHeight" :renderless="true"><template #default="{item:row,itemRef}:{item:HistoryDeviceRow;itemRef?:VNodeRef}">
        <!-- 设备层：这一台电脑 / 实例，折叠后只剩一行 -->
        <v-list-item v-if="row.kind==='device'" v-reveal :ref="itemRef" :key="row.key" class="history-device-row" :class="{'is-collapsed':!deviceExpanded(row.key),'is-offline':row.device.status==='offline','is-unknown':row.device.status==='unknown'}"
          :aria-expanded="deviceExpanded(row.key)" @click="toggleDevice(row)">
          <template #prepend><v-icon :icon="row.device.icon || 'mdi-monitor'" size="17" class="history-device-icon" /></template>          <v-list-item-title class="history-device-title">
            <v-icon icon="mdi-chevron-down" size="15" class="history-chevron" :class="{'is-collapsed':!deviceExpanded(row.key)}" />
            <span class="history-device-name" data-no-i18n>{{ row.device.title }}</span>
          </v-list-item-title>
          <template #append>
            <span v-if="row.device.status==='offline'" class="history-device-state">{{ t('离线') }}</span>
            <span v-else-if="row.device.status==='unknown'" class="history-device-state">{{ t('状态未知') }}</span>
            <template v-else>
              <v-progress-circular v-if="deviceLoading?.has(row.device.key)" indeterminate size="11" width="1.5" class="history-device-busy" />
              <span v-if="row.count" class="history-device-count">{{ row.count }}</span>
              <time v-if="row.latest" class="history-device-time" :datetime="row.latest">{{ date(row.latest) }}</time>
            </template>
          </template>
        </v-list-item>
        <v-list-item v-else-if="row.kind==='status'" v-reveal :ref="itemRef" :key="row.key" class="history-device-notice" role="status">
          <v-list-item-title class="history-device-state">{{ t(row.label) }}</v-list-item-title>
        </v-list-item>
        <!-- 项目层：设备下的工作目录，再折叠一次 -->
        <v-list-item v-else-if="row.kind==='group'" v-reveal :ref="itemRef" :key="row.key" class="history-project-heading" :class="{ 'is-collapsed':collapsedGroups.has(row.key) }" @click="toggleGroup(row.key)">
          <template #prepend><v-icon icon="mdi-chevron-down" size="15" class="history-chevron" :class="{'is-collapsed':collapsedGroups.has(row.key)}" /><v-icon icon="mdi-folder-outline" size="15" class="history-project-icon" /></template>
          <v-list-item-title class="history-project-name" data-no-i18n>{{ row.title }}</v-list-item-title>
          <template #append><span class="history-project-count">{{ row.count }}</span><time v-if="row.latest" class="history-project-time" :datetime="row.latest">{{ date(row.latest) }}</time></template>
        </v-list-item>
        <v-list-item v-else-if="row.kind==='more'" v-reveal :ref="itemRef" :key="row.key" class="history-project-more-row" :aria-label="t('展开其余')+' '+row.title" @click="expandGroup(row.groupKey)">
          <v-list-item-title class="history-more-label">{{ t('展开其余') }} {{ row.remaining }}</v-list-item-title>
        </v-list-item>
        <v-list-item v-else v-reveal :ref="itemRef" :key="row.key" class="history-session-row" :class="{'is-focused':focusedKey===row.key&&row.key!==selected}" :active="row.key===selected" @focus="flatSessions && (focusedKey=row.key)" @click="choose(row.key)">
          <template #prepend><AgentAvatar v-if="row.conversation.agentProvider !== undefined" :provider="row.conversation.agentProvider" :size="flatSessions ? 32 : compact ? 18 : 22" /><span v-else class="history-avatar" aria-hidden="true">{{ row.conversation.title.slice(0,1) }}</span></template>
          <v-list-item-title class="history-row-title"><span class="history-row-name" data-no-i18n>{{row.conversation.title}}</span>
            <span v-if="row.conversation.running" class="history-row-running-dot" role="img" :aria-label="t('运行中')"></span>
            <time v-else :datetime="row.conversation.time" :title="fullDate(row.conversation.time)">{{date(row.conversation.time)}}</time>
          </v-list-item-title>
          <div v-if="previewRows" class="history-excerpt" data-no-i18n>{{ row.conversation.preview }}</div>
          <div v-else-if="flatSessions" class="flat-session-meta">
            <span class="flat-session-context" data-no-i18n :title="row.conversation.subtitle">
              <v-icon :icon="row.conversation.device?.icon || 'mdi-monitor'" /> {{ row.conversation.subtitle }}
            </span>
            <span v-if="row.conversation.state" class="flat-session-status" :class="row.conversation.state">
              {{ t(sessionLabels[row.conversation.state]) }}
            </span>
          </div>
        </v-list-item>
        </template></v-virtual-scroll>
        </template>
        <RrEmptyState v-if="!items.length&&!loading&&!devices" compact
          :icon="search.trim() ? 'mdi-magnify-close' : 'mdi-forum-outline'"
          :title="search.trim() ? t('没有匹配的会话。') : t('暂无会话。')">
          <template v-if="search.trim()" #actions>
            <v-btn variant="text" size="small" @click="clearSearch">{{ t('清除搜索') }}</v-btn>
          </template>
        </RrEmptyState>
        </slot>
        <slot name="list-footer" />
      </v-list>
      <slot name="list-empty" />
    </aside>
    <div class="history-splitter" role="separator" tabindex="0" aria-orientation="vertical" :aria-label="t('调整会话列表宽度')" :aria-valuenow="width" :aria-valuemin="200" :aria-valuemax="maximum" @pointerdown="start" @pointermove="move" @pointerup="stop" @pointercancel="stop" @lostpointercapture="stop" @keydown="key" @dblclick="reset" />
    <section class="history-detail">
      <div class="history-mobile-actions"><v-btn icon="mdi-arrow-left" variant="text" :aria-label="t('返回会话')" @click="back" /><v-spacer /><v-btn v-if="hasDetails" icon="mdi-information-outline" variant="text" :aria-label="t(detailsTitle||'详细信息')" @click="infoOpen=true" /></div>
      <div ref="scrollElement" class="history-message-scroll" data-history-scroll tabindex="0" :aria-label="t('消息记录')"><div ref="scrollContent" class="history-scroll-content"><slot /></div></div>
      <slot name="composer" />
    </section>
    <div v-if="hasDetails" class="history-splitter history-info-splitter" role="separator" tabindex="0" aria-orientation="vertical" :aria-label="t('调整右侧列表宽度')" :aria-valuenow="detailsWidth" :aria-valuemin="180" :aria-valuemax="detailsMaximum" @pointerdown="details.start" @pointermove="details.move" @pointerup="details.stop" @pointercancel="details.stop" @lostpointercapture="details.stop" @keydown="details.key" @dblclick="details.reset" />
    <aside v-if="hasDetails" class="history-info"><slot name="details" /></aside>
    <v-dialog v-if="hasDetails" v-model="infoOpen" max-width="360" scrollable :aria-label="t(detailsTitle||'详细信息')"><v-card><v-card-text><slot name="details" /></v-card-text><v-card-actions><v-spacer /><v-btn @click="infoOpen=false">{{t('关闭')}}</v-btn></v-card-actions></v-card></v-dialog>
  </div>
</template>
<style scoped>
/* Motion constants of this panel. They live here so the plugin does not depend on a newer Web shell. */
.history-conversations{--rr-ease-spring:cubic-bezier(.34,1.56,.64,1);--rr-stagger:24ms;display:grid;grid-template-columns:var(--history-list-width) 12px minmax(0,1fr);align-items:stretch;min-width:0;min-height:0;height:100%;flex:1;}
.history-conversations.history-with-details{grid-template-columns:var(--history-list-width) 12px minmax(0,1fr) 12px var(--history-details-width);}
.history-list{display:flex;flex-direction:column;min-width:0;min-height:0;height:100%;background:rgba(var(--v-theme-on-surface),.025);}
.history-search{display:flex;align-items:center;gap:4px;padding:8px 8px 4px;}
.history-search :deep(.v-field){font-size:12px;border-radius:7px;}
.history-list-meta{display:flex;align-items:center;gap:8px;min-height:18px;padding:0 12px 4px;font-size:11px;color:rgba(var(--v-theme-on-surface),.55);}
.history-list-count{font-variant-numeric:tabular-nums;}
.history-list-state{margin-inline-start:auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.history-skeleton{padding:1px 8px;}
.history-skeleton :deep(.v-skeleton-loader){background:transparent;}
.history-skeleton :deep(.v-skeleton-loader__text){height:9px;margin-block:4px;}
.history-empty{display:flex;flex-direction:column;align-items:center;gap:8px;padding:36px 16px;color:rgba(var(--v-theme-on-surface),.55);text-align:center;}
.history-empty p{margin:0;font-size:13px;}
.history-session-scroll{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;padding:0;overscroll-behavior:contain;}

/* 三层共用：紧凑行，缩进逐级递进 */
.history-session-scroll:focus-visible{outline:2px solid color-mix(in srgb, rgb(var(--v-theme-secondary)) 60%, transparent);outline-offset:-2px;border-radius:8px;}
.history-session-scroll :deep(.v-list-item){position:relative;min-height:40px;padding:2px 8px;border-radius:8px;margin:0 6px;overflow:hidden;transition:background-color var(--rr-duration-fast) var(--rr-ease-out),box-shadow var(--rr-duration-fast) var(--rr-ease-out),transform var(--rr-duration-fast) var(--rr-ease-out);}
.history-session-scroll :deep(.v-list-item:hover){background:rgba(var(--v-theme-on-surface),.05);}
/* Hover, selection and keyboard focus are styled here; the framework overlay would double them. */
.history-session-scroll :deep(.v-list-item__overlay){display:none;}
.history-session-scroll :deep(.v-list-item:active){transform:scale(.99);}
/* A fold that opens lets its rows rise in sequence; scrolling never replays it. */
.history-session-scroll :deep(.v-list-item.is-revealing){animation:history-row-rise var(--rr-duration-base) var(--rr-ease-out) both;animation-delay:calc(var(--reveal-index,0) * var(--rr-stagger));}
@keyframes history-row-rise{from{opacity:0;transform:translateY(var(--rr-motion-distance));}}
.history-session-scroll :deep(.v-list-item__content){min-width:0;}
.history-session-scroll :deep(.v-list-item-title){min-width:0;}
.history-session-scroll :deep(.v-list-item-subtitle){font-size:11.5px;white-space:nowrap;text-overflow:ellipsis;overflow:hidden;line-height:16px;opacity:.72;}
.history-session-scroll :deep(.v-list-item__spacer){display:none;}
.history-chevron{flex:none;opacity:.55;margin-inline-end:2px;transition:transform var(--rr-duration-base) var(--rr-ease-out);}
.history-chevron.is-collapsed{transform:rotate(-90deg);}
.history-list :deep(.agent-avatar){margin-inline-end:7px;}
.history-avatar{display:grid;place-items:center;width:20px;height:20px;flex:none;margin-inline-end:7px;border-radius:5px;background:rgba(var(--v-theme-on-surface),.08);font-size:10px;}

/* 设备层 */
.history-device-row{font-weight:600;}
.history-session-scroll :deep(.history-device-notice){padding-inline-start:36px;}
.history-device-row :deep(.v-list-item__prepend){margin-inline-end:2px;}
.history-device-icon{opacity:.8;}
.history-device-title{display:flex;align-items:center;gap:2px;font-size:12.5px;font-weight:600;line-height:18px;}
.history-device-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.history-device-count{flex:none;min-width:16px;padding:0 5px;border-radius:8px;background:rgba(var(--v-theme-on-surface),.08);font-size:10px;font-weight:600;line-height:15px;text-align:center;font-variant-numeric:tabular-nums;opacity:.85;}
.history-device-time{flex:none;margin-inline-start:6px;font-size:10px;font-weight:400;opacity:.5;font-variant-numeric:tabular-nums;}
.history-device-state{font-size:10px;opacity:.45;}
.history-device-busy{opacity:.6;}
.history-device-row.is-collapsed .history-device-icon{opacity:.55;}
.history-device-row.is-offline{cursor:default;opacity:.5;}
.history-device-row.is-offline:hover{background:transparent;}
.history-device-row.is-unknown .history-device-icon{opacity:.6;}

/* 项目层 */
.history-project-heading{font-weight:500;}
.history-project-heading :deep(.v-list-item__prepend){margin-inline-start:14px;margin-inline-end:0;}
.history-project-icon{opacity:.5;margin-inline-end:4px;}
.history-project-name{font-size:12px;line-height:18px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.history-project-count{flex:none;font-size:10px;opacity:.5;font-variant-numeric:tabular-nums;}
.history-project-time{flex:none;margin-inline-start:6px;font-size:10px;opacity:.42;font-variant-numeric:tabular-nums;}

/* 会话层 */
.history-session-row :deep(.v-list-item__prepend){margin-inline-start:26px;margin-inline-end:0;}
.history-session-row :deep(.agent-avatar){transition:transform var(--rr-duration-base) var(--rr-ease-spring);}
.history-session-row:hover :deep(.agent-avatar){transform:scale(1.1);}
.history-session-row.v-list-item--active :deep(.agent-avatar){transform:scale(1.14);}
.history-session-row.v-list-item--active{background:var(--rr-accent-surface);color:var(--rr-accent-text);}
.history-session-row.v-list-item--active:hover{background:color-mix(in srgb, var(--rr-accent-surface) 80%, var(--rr-accent-border));}
/* The accent bar springs in and one soft sheen passes once, so the eye lands on the new selection. */
.history-session-row.v-list-item--active::before{content:'';position:absolute;inset-inline-start:0;top:7px;bottom:7px;width:3px;border-radius:0 3px 3px 0;background:rgb(var(--v-theme-secondary));animation:history-accent-in var(--rr-duration-base) var(--rr-ease-spring) both;}
.history-session-row.v-list-item--active::after{content:'';position:absolute;inset:0;pointer-events:none;background:linear-gradient(100deg,transparent 25%,color-mix(in srgb, rgb(var(--v-theme-secondary)) 20%, transparent) 50%,transparent 75%);transform:translateX(-100%);animation:history-sheen var(--rr-duration-draw) var(--rr-ease-out) both;}
.history-session-row.is-focused{box-shadow:inset 0 0 0 1px color-mix(in srgb, rgb(var(--v-theme-secondary)) 55%, transparent);}
@keyframes history-accent-in{from{transform:scaleY(0);}}
@keyframes history-sheen{to{transform:translateX(100%);}}
.history-row-title{display:flex;align-items:baseline;gap:6px;font-size:12.5px;line-height:18px;font-weight:400;}
.history-row-name{min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.history-row-title>time{flex:none;font-size:10px;opacity:.5;font-variant-numeric:tabular-nums;}
.history-row-running-dot{
  position:relative;
  align-self:center;
  flex:none;
  width:6px;
  height:6px;
  margin-inline-end:4px;
  border-radius:50%;
  color:rgb(var(--v-theme-success));
  background:currentColor;
}
.history-row-running-dot::after{
  content:'';
  position:absolute;
  inset:0;
  border-radius:inherit;
  box-shadow:0 0 5px 2px currentColor;
  opacity:.45;
  animation:history-running-breathe var(--rr-duration-pulse) var(--rr-ease-in-out) infinite alternate;
}
@keyframes history-running-breathe{
  from{transform:scale(.9);opacity:.35;}
  to{transform:scale(1.15);opacity:.75;}
}
/* A ring leaves the dot on the same slow rhythm as its glow. */
.history-row-running-dot::before{
  content:'';
  position:absolute;
  inset:-4px;
  border-radius:50%;
  border:1px solid currentColor;
  animation:history-running-ripple var(--rr-duration-pulse) var(--rr-ease-out) infinite;
}
@keyframes history-running-ripple{
  0%{transform:scale(.35);opacity:.75;}
  70%,100%{transform:scale(1.25);opacity:0;}
}
.history-project-more-row{font-size:11px;}
.history-project-more-row :deep(.v-list-item__content){margin-inline-start:26px;}
.history-more-label{font-size:11px;color:rgb(var(--v-theme-secondary));opacity:.85;}
.history-project-more-row:hover .history-more-label{opacity:1;text-decoration:underline;}

.history-splitter{align-self:stretch;min-height:0;cursor:col-resize;touch-action:none;position:relative;}
.history-splitter::after{content:'';position:absolute;top:0;bottom:0;left:5px;width:1px;background:var(--rr-border-faint);}
.history-splitter:hover::after,.history-splitter:focus-visible::after{background:rgb(var(--v-theme-secondary));}
.history-dragging{user-select:none;}
.history-detail{display:flex;flex-direction:column;min-width:0;min-height:0;height:100%;}
.history-message-scroll{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;}
.history-message-scroll,.history-session-scroll,.history-info{overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:rgba(var(--v-theme-on-surface),.25) transparent;scrollbar-gutter:stable;}
.history-message-scroll::-webkit-scrollbar,.history-session-scroll::-webkit-scrollbar,.history-info::-webkit-scrollbar{width:6px;}
.history-message-scroll::-webkit-scrollbar-thumb,.history-session-scroll::-webkit-scrollbar-thumb,.history-info::-webkit-scrollbar-thumb{border-radius:8px;background:rgba(var(--v-theme-on-surface),.25);}
.history-message-scroll::-webkit-scrollbar-track,.history-session-scroll::-webkit-scrollbar-track,.history-info::-webkit-scrollbar-track{background:transparent;}
.history-info{height:100%;min-height:0;overflow-y:auto;overflow-x:hidden;min-width:0;padding:0 0 0 8px;}
.history-mobile-actions{display:none;}
@media(max-width:1200px){.history-conversations.history-with-details{grid-template-columns:var(--history-list-width) 12px minmax(0,1fr);}.history-info,.history-info-splitter{display:none;}.history-mobile-actions{display:flex;align-items:center;flex:none;z-index:4;background:rgb(var(--v-theme-background));}}
@media(min-width:761px){.history-mobile-actions>:first-child{display:none;}}
@media(max-width:760px){
  .history-conversations,.history-conversations.history-with-details{display:flex;flex-direction:column;}
  .history-splitter{display:none;}
  .history-list{width:100%;position:static;}
  .history-detail{display:none;width:100%;}
  .history-detail-open .history-list{display:none;}
  .history-detail-open .history-detail{display:flex;}
  @media (max-height:620px) {
    /* Let content that supplies its own header share the back button's row. */
    .history-detail:has([data-history-inline-back]) { position:relative; --history-back-offset:40px; }
    .history-detail:has([data-history-inline-back]) > .history-mobile-actions {
      position:absolute; inset-block-start:0; inset-inline-start:0; width:48px; z-index:2; background:transparent;
    }
  }
  /* Keep the virtual list measurable behind the conversation. A display:none
     ancestor reports zero-height rows and corrupts offsets on return. */
  .history-flat.history-detail-open{position:relative;}
  .history-flat.history-detail-open > .history-list{display:flex;position:absolute;inset:0;visibility:hidden;pointer-events:none;}
}
.history-flat .history-session-scroll :deep(.history-session-row){min-height:var(--history-row-height);padding:9px;margin:0;border-radius:var(--rr-radius-m);}
.history-flat .history-session-row :deep(.v-list-item__prepend){margin-inline-start:0;margin-inline-end:10px;}
.history-flat .history-session-row :deep(.v-list-item__spacer){width:0;}
.history-flat .history-session-row .history-row-title{align-items:center;line-height:21px;font-size:15px;font-weight:var(--rr-weight-strong);color:var(--rr-heading);}
.history-flat .history-row-title time{font-size:var(--rr-text-xs);color:var(--rr-muted);opacity:1;}
.history-flat .history-session-row.v-list-item--active{background:var(--rr-accent-surface);}
.history-flat .history-session-row.v-list-item--active::before{background:var(--rr-accent-strong);}
.history-flat .history-session-row.v-list-item--active::after{display:none;}
.history-flat .history-search :deep(.v-field){font-size:var(--rr-text-sm);border-radius:var(--rr-radius-m);}
.flat-session-meta{display:flex;align-items:center;gap:6px;margin-top:5px;font-size:12px;color:var(--rr-muted);}
.flat-session-context{flex:1;white-space:nowrap;min-width:0;text-overflow:ellipsis;overflow:hidden;}
.flat-session-context .v-icon{font-size:14px;}
.flat-session-status{flex:none;font-size:12px;line-height:1.4;background:var(--rr-subtle);border-radius:var(--rr-radius-s);padding:2px 7px;}
.flat-session-status.running{background:var(--rr-accent-surface);color:var(--rr-accent-text);}
.flat-session-status.waiting{background:var(--rr-warning-surface);color:var(--rr-warning-text);}
.flat-session-status.done{background:var(--rr-success-surface);color:var(--rr-success-text);}
.history-previews .history-session-scroll :deep(.history-session-row) {
  min-height:var(--history-row-height); padding:10px; margin:0; border-radius:var(--rr-radius-m);
}
.history-previews .history-avatar {
  width:36px; height:36px; border-radius:var(--rr-radius-m); font-size:15px;
  background:var(--rr-accent-surface); color:var(--rr-accent-text); margin-inline-end:10px;
}
.history-previews .history-row-title { align-items:center; font-size:15px; font-weight:600; line-height:22px; }
.history-previews .history-row-title time { color:var(--rr-muted); opacity:1; font-size:12px; font-weight:400; }
.history-excerpt { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--rr-muted); font-size:13px; line-height:20px; margin-top:4px; }
.history-previews .history-list { background:transparent; }
.history-previews .history-search { padding:0 0 6px; }
.history-previews .history-list-meta { padding:6px 3px; color:var(--rr-muted); font-size:12px; }
.history-previews .history-detail { border-radius:var(--rr-radius-l); border:1px solid var(--rr-border); overflow:hidden; background:var(--rr-subtle); }
</style>
