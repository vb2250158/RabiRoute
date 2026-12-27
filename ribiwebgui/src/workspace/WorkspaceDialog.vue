<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useDisplay } from "vuetify";
import { useI18n } from "../i18n";
import { arrangeMenu, defaultGroups, moveLink, readMenu, saveOrder, type MenuPreferences, type NavGroup, type NavLink, type WorkspacePanel } from "./navigation";
import { useDirectory } from "./directory";
import { followMove, menuGap } from "./sortFeedback";
import { searchNavigation, searchRecovery } from "./searchNavigation";
import AgentAvatar from "../components/AgentAvatar.vue";
import { sessionLabels } from "../historySessionState";

const props = defineProps<{ menu: MenuPreferences; items: NavLink[] }>();
const model = defineModel<WorkspacePanel>({ required: true });
const emit = defineEmits<{ save: [value: MenuPreferences]; setup: [] }>();
const { t } = useI18n();
const { width } = useDisplay();
const draft = ref(readMenu(JSON.stringify(props.menu)));
const groups = computed(() => arrangeMenu(props.items, draft.value, true));
const rows = computed(() => groups.value.flatMap(g => g.items.map(link => ({ g, link }))));
const resultArea = ref<HTMLElement>();
const search = ref<string | null>("");
const keyboard = searchNavigation(() => resultArea.value);
const dragging = ref("");
const gap = ref<ReturnType<typeof menuGap>>();
const q = computed(() => (search.value ?? "").trim().toLocaleLowerCase());
const searchField = ref<{ focus(): void }>();
const { sessions, sharedSearch, devices, links, drawer, providerLabel, sessionLink, deviceLink, target, error, deviceError,
  loading, finding, partial, agentAccess, deviceAccess, refreshThreads, refreshDevices } =
  useDirectory(() => model.value === "search" || (model.value === "all" && !!q.value));
const recovery = computed(() => searchRecovery([
  { incomplete: agentAccess.value && (!!error.value || partial.value), busy: loading.value, refresh: refreshThreads },
  sharedSearch.value
], { incomplete: deviceAccess.value && !!deviceError.value, busy: finding.value, refresh: refreshDevices }));
function retrySearch() {
  recovery.value?.retry();
  searchField.value?.focus();
}
const title = computed(() => t(model.value === "menu" ? "自定义菜单" : model.value === "all" ? "全部功能" : "全局搜索"));
const actions = computed(() => {
  const extra = [
    ["widgets", "桌面小组件", "mdi-widgets-outline", "global.settings", { tab: "widgets" }],
    ["appearance", "主题工坊", "mdi-palette-outline", "global.settings", { tab: "desktop", workshop: "open" }],
    ["computer", "远程控制", "mdi-remote-desktop", "global.device-link", { tab: "computer" }]
  ] as const;
  const list = extra.flatMap(([routeId, label, icon, page, query]) => links.value.has(page)
    ? [{ routeId, title: t(label), icon, to: target(page, query) }] : []);
  const top = arrangeMenu(props.items, props.menu, true);
  const routed = new Set(props.items.map(item => item.routeId));
  const more = [...links.value.values()].filter(item => !routed.has(item.routeId));
  return [...top, { key: "more", title: "快捷入口", items: [...list, ...more] }].map(group => ({
    ...group, items: group.items.filter(item => matches(item.title, item.routeId, t(group.title)))
  })).filter(group => group.items.length);
});
function matches(...values: string[]) {
  return !q.value || q.value.split(/\s+/).every(term => values.some(value => value.toLocaleLowerCase().includes(term)));
}
const results = computed(() => sessions.value.filter(row =>
  matches(row.title, row.project, row.device, row.provider, providerLabel(row.provider), t(sessionLabels[row.status]))).slice(0, q.value ? 40 : 5));
const computers = computed(() => devices.value.filter(pc => matches(pc.name, pc.kind, t("远程控制"))).slice(0, 18));
function close() { model.value = ""; }
function opened() {
  if (width.value < 960) drawer.value = false;
  close();
}
function move(id: string, destination: NavGroup, before?: string) {
  const next = groups.value;
  moveLink(next, id, destination.key, before);
  saveOrder(next, draft.value);
}
function startDrag(event: DragEvent, id: string) {
  dragging.value = id;
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", id);
  }
}
function endDrag() {
  dragging.value = "";
  gap.value = undefined;
}
function previewDrop(event: DragEvent, group: NavGroup, row?: number) {
  if (!dragging.value) return;
  event.preventDefault();
  let index = group.items.length;
  if (row !== undefined) {
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    index = row + Number(event.clientY >= box.top + box.height / 2);
  }
  if (gap.value?.group !== group.key || gap.value.index !== index) {
    gap.value = menuGap(group, dragging.value, index);
  }
  if (event.dataTransfer) event.dataTransfer.dropEffect = gap.value ? "move" : "none";
}
function leaveGroup(event: DragEvent) {
  if (!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null)) gap.value = undefined;
}
function drop(group: NavGroup) {
  if (gap.value?.group === group.key) move(dragging.value, group, gap.value.before);
  endDrag();
}
function step(id: string, delta: number, event: MouseEvent) {
  const index = rows.value.findIndex(row => row.link.routeId === id);
  const beside = rows.value[index + delta];
  if (!beside) return;
  const offset = beside.g.items.indexOf(beside.link) + (delta > 0 ? 1 : 0);
  move(id, beside.g, beside.g.items[offset]?.routeId);
  followMove(event, id);
}
function toggle(id: string) {
  const h = draft.value.hidden;
  draft.value.hidden = h.includes(id) ? h.filter(existing => existing !== id) : [...h, id];
}
function save() {
  emit("save", readMenu(JSON.stringify(draft.value)));
  close();
}
watch([search, model], keyboard.reset, { flush: "post" });
watch([resultArea, actions, results, computers], keyboard.refresh, { flush: "post" });
watch(() => recovery.value?.message, message => { if (message) keyboard.reveal(); }, { flush: "post" });
</script>

<template>
  <v-dialog :model-value="true" :max-width="model === 'search' ? 680 : 790" scrollable :aria-label="title" @update:model-value="!$event && close()">
    <v-card class="workspace-dialog">
      <div class="workspace-dialog-head">
        <h2>{{ title }}</h2>
        <v-spacer />
        <v-btn v-if="model !== 'menu'" variant="text" prepend-icon="mdi-tune-variant" @click="model = 'menu'">{{ t("自定义菜单") }}</v-btn>
        <v-btn icon="mdi-close" variant="text" :aria-label="t('关闭')" @click="close" />
      </div>
      <template v-if="model === 'menu'">
        <p class="workspace-intro">{{ t("拖动或用箭头调整顺序。隐藏的入口仍可在全部功能中找到。") }}</p>
        <div class="workspace-dialog-scroll menu-layout">
          <section v-for="(group, index) in groups" :key="group.key" :class="{ 'drop-target': gap?.group === group.key }"
            @dragover="previewDrop($event, group)" @dragleave="leaveGroup" @drop.prevent="drop(group)">
            <input type="text" maxlength="32" :aria-label="t('分组名称') + ' ' + (index + 1)" :placeholder="t(defaultGroups[index].label)"
              v-model="draft.labels[group.key]" />
            <!-- Move siblings only. Cross-group keyboard moves need the old row removed before focus returns. -->
            <TransitionGroup :css="false" move-class="rr-list-move">
              <div v-for="(item, i) in group.items" :key="item.routeId" class="menu-item" :data-sort-id="item.routeId"
                :class="{ muted: draft.hidden.includes(item.routeId), dragging: dragging === item.routeId,
                  'drop-before': gap?.group === group.key && gap.before === item.routeId,
                  'drop-after': gap?.group === group.key && !gap.before && i === group.items.length - 1 }"
                draggable="true" @dragstart="startDrag($event, item.routeId)" @dragend="endDrag"
                @dragover.stop="previewDrop($event, group, i)">
                <v-icon icon="mdi-drag-vertical" size="small" />
                <v-icon :icon="item.icon" size="small" /><span>{{ item.title }}</span>
                <v-btn icon="mdi-arrow-up" data-move="up" size="x-small" variant="text" :aria-label="t('上移') + item.title"
                  :disabled="item === rows[0]?.link" @click="step(item.routeId, -1, $event)" />
                <v-btn icon="mdi-arrow-down" data-move="down" size="x-small" variant="text" :aria-label="t('下移') + item.title"
                  :disabled="item === rows.at(-1)?.link" @click="step(item.routeId, 1, $event)" />
                <v-btn :icon="draft.hidden.includes(item.routeId) ? 'mdi-eye-off-outline' : 'mdi-eye-outline'" size="x-small" variant="text"
                  :disabled="item.routeId === 'home'" :aria-label="t(draft.hidden.includes(item.routeId) ? '显示' : '隐藏') + item.title" @click="toggle(item.routeId)" />
              </div>
            </TransitionGroup>
            <p v-if="!group.items.length" class="menu-drop">{{ t("拖动入口到这里") }}</p>
          </section>
        </div>
        <footer class="workspace-dialog-head">
          <v-btn variant="text" prepend-icon="mdi-restore" @click="draft = readMenu(null)">{{ t("重置菜单") }}</v-btn><v-spacer />
          <v-btn variant="text" @click="close">{{ t("取消") }}</v-btn><v-btn color="primary" @click="save">{{ t("保存菜单") }}</v-btn>
        </footer>
      </template>
      <template v-else>
        <div class="ws-search-field">
          <v-text-field ref="searchField" autofocus clearable variant="outlined" density="comfortable" hide-details type="search" prepend-inner-icon="mdi-magnify"
            :placeholder="t('搜索功能、会话、项目或设备')" :aria-label="t('全局搜索')" v-model="search" @keydown="keyboard.navigate" @focus="keyboard.refresh" />
          <div v-if="(model === 'search' || q) && recovery" class="ws-recovery">
            <p role="status">{{ t(recovery.message) }}</p>
            <v-btn type="button" variant="text" color="primary" prepend-icon="mdi-refresh"
              :disabled="recovery.busy" :loading="recovery.busy" @click="retrySearch">{{ t("重试") }}</v-btn>
          </div>
        </div>
        <div ref="resultArea" class="workspace-dialog-scroll" @pointermove="keyboard.clear">
          <section v-for="group in actions" :key="group.key">
            <h3>{{ t(group.title) }} <small>{{ group.items.length }}</small></h3>
            <div class="workspace-list">
              <router-link v-for="item in group.items" :key="item.routeId" :data-search-id="'route:' + item.routeId" :to="item.to" @click="opened">
                <span class="route-symbol"><v-icon :icon="item.icon" /></span>
                <span>{{ item.title }}</span>
              </router-link>
            </div>
          </section>
          <button v-if="matches(t('快速设置'))" type="button" data-quick-setup data-search-id="setup" @click="opened(); emit('setup')"><v-icon icon="mdi-creation-outline" />{{ t("快速设置") }}</button>
          <template v-if="model === 'search' || q">
            <section v-if="results.length">
              <h3>{{ t("最近会话") }}</h3>
              <router-link v-for="row in results" :key="row.key" :data-search-id="'session:' + row.key" class="ws-matched" :to="sessionLink(row)" @click="opened">
                <AgentAvatar :provider="row.provider" :size="24" />
                <span data-no-i18n>{{ row.title }}<small>{{ [row.device, row.project, providerLabel(row.provider)].filter(Boolean).join(" · ") }}</small></span>
              </router-link>
            </section>
            <section v-if="computers.length">
              <h3>{{ t("我的设备") }}</h3>
              <div class="workspace-list">
                <router-link v-for="pc in computers" :key="pc.id" :data-search-id="'device:' + pc.id" :to="deviceLink(pc)" @click="opened">
                  <v-icon icon="mdi-monitor" /><span data-no-i18n>{{ pc.name }}</span>
                </router-link>
              </div>
            </section>
            <p v-if="!recovery && !actions.length && !results.length && !computers.length && !matches(t('快速设置'))" role="status">
              {{ t(loading || sharedSearch.busy || finding ? "正在搜索…" : "没有匹配结果") }}
              <v-btn v-if="q && !loading && !finding && !sharedSearch.busy" size="small" variant="text" @click="search = ''">{{ t("清空搜索") }}</v-btn>
            </p>
          </template>
        </div>
      </template>
    </v-card>
  </v-dialog>
</template>
