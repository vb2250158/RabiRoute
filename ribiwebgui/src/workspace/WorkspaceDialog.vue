<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { useDisplay } from "vuetify";
import { useI18n } from "../i18n";
import { arrangeMenu, defaultGroups, moveLink, readMenu, saveOrder, type MenuPreferences, type NavGroup, type NavLink, type WorkspacePanel } from "./navigation";
import { useDirectory } from "./directory";
import AgentAvatar from "../components/AgentAvatar.vue";
import { sessionLabels } from "../historySessionState";

const props = defineProps<{ menu: MenuPreferences; items: NavLink[] }>();
const model = defineModel<WorkspacePanel>({ required: true });
const emit = defineEmits<{ save: [value: MenuPreferences]; setup: [] }>();
const { t } = useI18n();
const { width } = useDisplay();
const draft = ref(readMenu(JSON.stringify(props.menu)));
const groups = computed(() => arrangeMenu(props.items, draft.value, true));
const resultArea = ref<HTMLElement>();
const search = ref("");
const focused = ref(0);
const dragging = ref("");
const q = computed(() => search.value.trim().toLocaleLowerCase());
const { sessions, devices, links, drawer, providerLabel, sessionLink, deviceLink, target, error, deviceError, loading, finding } =
  useDirectory(() => model.value === "search" || (model.value === "all" && !!q.value));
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
  dragging.value = "";
}
function step(id: string, delta: number) {
  const flat = groups.value.flatMap(g => g.items.map(link => ({ g, link })));
  const index = flat.findIndex(row => row.link.routeId === id);
  const beside = flat[index + delta];
  if (!beside) return;
  const offset = beside.g.items.indexOf(beside.link) + (delta > 0 ? 1 : 0);
  move(id, beside.g, beside.g.items[offset]?.routeId);
}
function toggle(id: string) {
  const h = draft.value.hidden;
  draft.value.hidden = h.includes(id) ? h.filter(existing => existing !== id) : [...h, id];
}
function save() {
  emit("save", readMenu(JSON.stringify(draft.value)));
  close();
}
function navigate(event: KeyboardEvent) {
  const list = [...resultArea.value?.querySelectorAll<HTMLElement>("a,[data-quick-setup]") ?? []];
  if (!list.length || event.isComposing) return;
  if (event.key === "Enter") list[focused.value]?.click();
  else if (["ArrowDown", "ArrowUp"].includes(event.key)) {
    focused.value = (focused.value + (event.key === "ArrowUp" ? -1 : 1) + list.length) % list.length;
    list[focused.value].scrollIntoView({ block: "nearest" });
    mark();
  } else return;
  event.preventDefault();
}
function mark() {
  resultArea.value?.querySelectorAll("a,[data-quick-setup]").forEach((item, i) => item.classList.toggle("ws-focused", focused.value === i));
}
watch([search, model], () => { focused.value = 0; if (resultArea.value) resultArea.value.scrollTop = 0; void nextTick(mark); });
watch([sessions, devices], () => { focused.value = 0; void nextTick(mark); });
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
          <section v-for="(group, index) in groups" :key="group.key" @dragover.prevent @drop.prevent="move(dragging, group)">
            <input type="text" maxlength="32" :aria-label="t('分组名称') + ' ' + (index + 1)" :placeholder="t(defaultGroups[index].label)"
              v-model="draft.labels[group.key]" />
            <div v-for="item in group.items" :key="item.routeId" class="menu-item" :class="{ muted: draft.hidden.includes(item.routeId) }"
              draggable="true" @dragstart="dragging = item.routeId; $event.dataTransfer?.setData('text/plain', item.routeId)" @dragend="dragging = ''"
              @dragover.prevent @drop.stop.prevent="move(dragging, group, item.routeId)">
              <v-icon icon="mdi-drag-vertical" size="small" />
              <v-icon :icon="item.icon" size="small" /><span>{{ item.title }}</span>
              <v-btn icon="mdi-arrow-up" size="x-small" variant="text" :aria-label="t('上移') + item.title"
                :disabled="group === groups[0] && item === group.items[0]" @click="step(item.routeId, -1)" />
              <v-btn icon="mdi-arrow-down" size="x-small" variant="text" :aria-label="t('下移') + item.title"
                :disabled="group === groups[groups.length-1] && item === group.items[group.items.length-1]" @click="step(item.routeId, 1)" />
              <v-btn :icon="draft.hidden.includes(item.routeId) ? 'mdi-eye-off-outline' : 'mdi-eye-outline'" size="x-small" variant="text"
                :disabled="item.routeId === 'home'" :aria-label="t(draft.hidden.includes(item.routeId) ? '显示' : '隐藏') + item.title" @click="toggle(item.routeId)" />
            </div>
            <p v-if="!group.items.length" class="menu-drop">{{ t("拖动入口到这里") }}</p>
          </section>
        </div>
        <footer class="workspace-dialog-head">
          <v-btn variant="text" prepend-icon="mdi-restore" @click="draft = readMenu(null)">{{ t("恢复默认") }}</v-btn><v-spacer />
          <v-btn variant="text" @click="close">{{ t("取消") }}</v-btn><v-btn color="primary" @click="save">{{ t("保存菜单") }}</v-btn>
        </footer>
      </template>
      <template v-else>
        <div class="ws-search-field">
          <v-text-field autofocus density="comfortable" hide-details type="search" prepend-inner-icon="mdi-magnify"
            :placeholder="t('搜索功能、会话、项目或设备')" :aria-label="t('全局搜索')" v-model="search" @keydown="navigate" @focus="mark" />
        </div>
        <div ref="resultArea" class="workspace-dialog-scroll" @pointermove="focused = -1; mark()">
          <section v-for="group in actions" :key="group.key">
            <h3>{{ t(group.title) }}</h3>
            <div class="workspace-list">
              <router-link v-for="item in group.items" :key="item.routeId" :to="item.to" @click="opened"><v-icon :icon="item.icon" />{{ item.title }}</router-link>
            </div>
          </section>
          <button v-if="matches(t('快速设置'))" type="button" data-quick-setup @click="opened(); emit('setup')"><v-icon icon="mdi-creation-outline" />{{ t("快速设置") }}</button>
          <template v-if="model === 'search' || q">
            <section v-if="results.length">
              <h3>{{ t("最近会话") }}</h3>
              <router-link v-for="row in results" :key="row.key" class="ws-matched" :to="sessionLink(row)" @click="opened">
                <AgentAvatar :provider="row.provider" :size="24" />
                <span data-no-i18n>{{ row.title }}<small>{{ [row.device, row.project, providerLabel(row.provider)].filter(Boolean).join(" · ") }}</small></span>
              </router-link>
            </section>
            <section v-if="computers.length">
              <h3>{{ t("我的设备") }}</h3>
              <div class="workspace-list">
                <router-link v-for="pc in computers" :key="pc.id" :to="deviceLink(pc)" @click="opened">
                  <v-icon icon="mdi-monitor" /><span data-no-i18n>{{ pc.name }}</span>
                </router-link>
              </div>
            </section>
            <p v-if="!actions.length && !results.length && !computers.length && !matches(t('快速设置'))" role="status">
              {{ t(loading || finding ? "正在搜索…" : "没有匹配结果") }}
            </p>
            <p v-if="error || deviceError" role="status">{{ t("部分结果暂时无法加载") }}</p>
          </template>
        </div>
      </template>
    </v-card>
  </v-dialog>
</template>
