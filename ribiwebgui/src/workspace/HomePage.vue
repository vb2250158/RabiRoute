<script setup lang="ts">
import { computed, defineAsyncComponent, inject, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "../i18n";
import { useDisplay } from "vuetify";
import { useRouter } from "vue-router";
import AgentAvatar from "../components/AgentAvatar.vue";
import { desktopSettingsClient } from "../desktopSettingsClient";
import { publishInterfaceTheme } from "../interfaceTheme";
import { notify } from "../components/ui/toast";
import { userFacingError } from "../userFacingError";
import { sessionLabels, sessionTime, type SessionStatus } from "../historySessionState";
import { useDisplayTime } from "../displayClock";
import { homePeriod, nextHomeChange } from "./homeClock";
import { useDirectory } from "./directory";
import HomeBanner from "./HomeBanner.vue";
import HomeComputers from "./HomeComputers.vue";
import HomeUpdates from "../updates/HomeUpdates.vue";
import { pluginCatalogStore } from "../pluginCatalogStore";
import { isWebPageRouteActive } from "../pluginPages";
import { webCommandForHandler } from "../pluginCommands";
import { useGatewayStore } from "../stores/gatewayStore";
import { canOfferRoleDelivery, canStartSetup, firstDeliverySteps } from "./firstDelivery";
import { messageServicesPath } from "../roleScopedNavigation";
import { messageAccountPath } from "../serviceNavigation";
import { readSavedHome, defaultHome, homeBlocks, type HomeLayout, type HomeBlock } from "./homeLayout";

const HomeEditor = defineAsyncComponent(() => import("./HomeEditor.vue"));
const { t, locale } = useI18n();
const { width } = useDisplay();
const router = useRouter();
const { roles, sessions, noSessions, devices, deviceRevision, resetDevices, canContinue: last, loading, finding, partial, error, deviceError, drawer,
  agentAccess, standaloneSessions, deviceAccess, target, deviceLink, sessionLink, providerLabel, links, panel, refreshThreads, refreshDevices } = useDirectory();
const profile = inject<{ name: string }>("rr-chat-profile");
const now = useDisplayTime(() => nextHomeChange);
const date = computed(() => now.value.toLocaleDateString(locale.value, { month: "long", day: "numeric", weekday: "long" }));
const greeting = computed(() => t(homePeriod(now.value).greeting));
const editor = ref<"" | "card" | "modules">("");
const layout = ref(defaultHome());
const noSavedLayout = ref(false);
const gateways = useGatewayStore();
watch([() => gateways.meta.managerInstanceId, () => gateways.meta.applicationGenerationId], (_, [previous]) => {
  if (previous) resetDevices();
}, { flush: "sync" });
const emptyHome = computed(() => noSavedLayout.value && !editor.value && noSessions.value && agentAccess.value
  && pluginCatalogStore.status.value === "ready" && !pluginCatalogStore.partial.value && !pluginCatalogStore.lastRefreshError.value);
const showConnections = computed(() => emptyHome.value && standaloneSessions.value);
const offerRole = computed(() => emptyHome.value && !finding.value && !deviceError.value && !roles.selectedRoleId && !roles.sourceDeviceId
  && links.value.has("route.overview") && links.value.has("route.persona")
  && !!webCommandForHandler(pluginCatalogStore.commands.value, "web.create-role")
  && isWebPageRouteActive(pluginCatalogStore.pages.value, "route.adapters") && canOfferRoleDelivery(gateways.meta));
const roleGuide = ref(false);
watch([showConnections, offerRole, () => gateways.meta.managerInstanceId], () => { roleGuide.value = false; }, { flush: "sync" });
function toggleRoleGuide() {
  if (!showConnections.value || !offerRole.value) return;
  roleGuide.value = !roleGuide.value;
  if (roleGuide.value) void roles.ensureCatalog("").catch(() => {});
}
// Older menus still require the role-first setup. Standalone sessions never need these reads on entry.
const checkRoutes = computed(() => (!standaloneSessions.value || roleGuide.value) && offerRole.value
  && canStartSetup(gateways.meta, roles.catalogFor("")));
watch([checkRoutes, () => gateways.meta], ([eligible]) => { if (eligible) void gateways.ensureRouteSummaries(); });
const showSteps = computed(() => checkRoutes.value && gateways.emptyRouteCatalog);
const firstDelivery = computed(() => !standaloneSessions.value && showSteps.value);
const themeBusy = ref(false);
const dark = ref(document.documentElement.dataset.rabirouteTheme === "dark");
const themeWatcher = new MutationObserver(() => { dark.value = document.documentElement.dataset.rabirouteTheme === "dark"; });
const active = ref<SessionStatus | "all">("all");
const filters = computed(() => (["all", "running", "waiting", "idle", "done", "offline", "stale"] as const)
  .filter(key => ["all", "running", "waiting"].includes(key) || active.value === key || sessions.value.some(row => row.status === key)));
const pending = computed(() => sessions.value.filter(row => row.status === "waiting"));
const results = computed(() => sessions.value.filter(row => active.value === "all" || row.status === active.value));
const showMore = ref(false);
const recent = ref<HTMLElement>();
const hero = computed(() => layout.value.action ? links.value.get(layout.value.action) : undefined);
const selected = computed(() => firstDelivery.value ? target("route.overview") : hero.value?.to || (last.value ? sessionLink(last.value) :
  agentAccess.value ? target("role.agent-sessions") : links.value.get("route.overview")?.to || "/plugins"));
const heroTitle = computed(() => firstDelivery.value ? t("连接你的 Agent") : layout.value.headline || hero.value?.title || last.value?.title ||
  t(loading.value ? "正在同步会话…" : agentAccess.value ? "从一段新会话开始" : "连接你的 Agent"));
const intro = computed(() => !!layout.value.headline || !!hero.value);
function visible(block: HomeBlock) {
  if (firstDelivery.value) return block === "banner" || (block === "devices" && devices.value.length > 0);
  return !layout.value.hidden.includes(block);
}
function order(block: HomeBlock) { return layout.value.order.indexOf(block); }
const hasAside = computed(() => (deviceAccess.value && visible("devices")) || (agentAccess.value && visible("pending")));
const pendingFirst = computed(() => pending.value.length > 0 && visible("pending")
  && layout.value.order.every((block, index) => block === homeBlocks[index]));
let disposed = false;
async function toggleTheme() {
  if (themeBusy.value) return;
  themeBusy.value = true;
  try {
    const choice = dark.value ? "light" : "dark";
    const saved = await desktopSettingsClient.update({ theme: choice, webTheme: choice });
    publishInterfaceTheme(saved.webTheme);
  } catch (e) { notify(userFacingError(e), "error"); }
  finally { themeBusy.value = false; }
}
function apply(value: HomeLayout) { noSavedLayout.value = false; layout.value = value; editor.value = ""; notify(t("首页已保存")); }
function time(value: string) { return sessionTime(value, locale.value, now.value); }
function write() {
  const { selectedRoleId: role, sourceDeviceId: device } = roles;
  // Core keeps chat for trusted peers even when the local role module is off.
  const hasRoleSource = role && (device || pluginCatalogStore.hasActivePlugin("io.rabiroute.manager.persona"));
  if (standaloneSessions.value && agentAccess.value && !hasRoleSource) void router.push(target("role.agent-sessions"));
  else if (links.value.has("role.chat")) void router.push(target("role.chat", role ? { role, device: device || undefined } : undefined));
  else if (agentAccess.value) void router.push(target("role.agent-sessions"));
  else panel.value = "all";
}
onMounted(async () => {
  themeWatcher.observe(document.documentElement, { attributes: true, attributeFilter: ["data-rabiroute-theme"] });
  try {
    const initial = layout.value;
    const saved = await readSavedHome();
    if (disposed || editor.value || layout.value !== initial) return;
    if (saved) layout.value = saved;
    else noSavedLayout.value = true;
  } catch { if (!disposed) notify(t("本次无法读取自定义首页，已显示默认布局。"), "warning"); }
});
onBeforeUnmount(() => { disposed = true; themeWatcher.disconnect(); });
</script>

<template>
  <div class="rr-home">
    <header class="home-heading">
      <v-btn v-if="!drawer || width < 960" icon="mdi-menu" variant="text" :aria-label="t('导航')" :aria-expanded="drawer" @click="drawer = !drawer" />
      <div class="home-welcome">
        <h1>{{ greeting }}<span v-if="profile?.name" data-no-i18n>{{ locale === "en" ? ", " : locale === "ja" ? "、" : "，" }}{{ profile.name }}</span></h1>
        <time>{{ date }}</time>
      </div>
      <div class="home-tools">
        <button type="button" class="show-features" :aria-label="t('全部功能')" @click="panel = 'all'">
          <v-icon icon="mdi-view-grid-outline" /><span>{{ t("全部功能") }}</span>
        </button>
        <HomeUpdates v-if="links.has('plugins')" />
        <button type="button" v-rr-tip="t('自定义首页')" :aria-label="t('自定义首页')" @click="editor = 'modules'"><v-icon icon="mdi-tune-variant" /></button>
        <router-link v-if="links.has('global.settings')" v-rr-tip="t('主题工坊')" :aria-label="t('主题工坊')" :to="target('global.settings', { tab: 'desktop', workshop: 'open' })">
          <v-icon icon="mdi-palette-outline" />
        </router-link>
        <button type="button" v-if="links.has('global.settings')" :aria-label="t(dark ? '切换浅色' : '切换深色')" v-rr-tip="t(dark ? '切换浅色' : '切换深色')"
          :disabled="themeBusy" @click="toggleTheme"><v-icon :icon="dark ? 'mdi-white-balance-sunny' : 'mdi-weather-night'" /></button>
        <button type="button" class="write-message" :aria-label="t('写消息')" @click="write"><v-icon icon="mdi-pencil-outline" /><span>{{ t("写消息") }}</span></button>
      </div>
    </header>
    <div class="home-flow">
      <HomeBanner v-if="visible('banner')" :style="{ order: order('banner') }" :layout="layout">
        <div class="hero-caption">
          <div class="hero-overline">
            <v-icon :icon="intro ? 'mdi-star-four-points-outline' : 'mdi-history'" />
            <span>{{ layout.caption || (intro ? t("我的工作台") : last ? t("最近会话") : t("欢迎使用 RabiRoute")) }}</span>
            <template v-if="last && !intro">
              <time>{{ time(last.updated) }}</time>
              <span class="home-status" :class="last.status">{{ t(sessionLabels[last.status]) }}</span>
            </template>
          </div>
          <h2 :title="heroTitle" data-no-i18n><router-link :to="selected">{{ heroTitle }}</router-link></h2>
          <div v-if="last && !intro" class="hero-context" data-no-i18n>
            <AgentAvatar :provider="last.provider" :size="16" />
            <span>{{ providerLabel(last.provider) }}</span><i>/</i><span>{{ last.device }}</span>
            <template v-if="last.project"><i>/</i><span>{{ last.project }}</span></template>
          </div>
          <div class="hero-actions">
            <router-link data-no-i18n class="hero-action" :to="selected">
              {{ hero?.title || t(last ? '继续会话' : agentAccess && !firstDelivery ? '打开 Agent 服务' : '开始设置') }} <v-icon icon="mdi-arrow-right" size="small" />
            </router-link>
            <router-link v-if="deviceAccess && !intro && !firstDelivery" class="hero-remote" :to="deviceLink()" :aria-label="t('远程控制')">
              <v-icon icon="mdi-remote-desktop" size="small" /><span>{{ t("远程控制") }}</span>
            </router-link>
          </div>
        </div>
        <button type="button" class="hero-edit" :aria-label="t('编辑卡片')" @click="editor = 'card'">
          <v-icon icon="mdi-palette-outline" /><span>{{ t("编辑卡片") }}</span>
        </button>
      </HomeBanner>
      <nav v-if="showConnections" class="home-connections" :aria-label="t('连接选项')">
        <router-link class="home-link" :to="target('role.agent-sessions', { tab: 'agents' })">
          <v-icon icon="mdi-robot-outline" />{{ t("配置 Agent 端") }}
        </router-link>
        <router-link v-if="links.get('role.message-history')?.to === messageAccountPath || links.get('role.message-history')?.to === messageServicesPath()" class="home-link"
          :to="target('role.message-history', { add: '1' })">
          <v-icon icon="mdi-message-plus-outline" />{{ t("添加消息端") }}
        </router-link>
        <button v-if="offerRole" type="button" class="home-link" :aria-expanded="roleGuide"
          :aria-controls="roleGuide ? 'home-role-guide' : undefined" @click="toggleRoleGuide">
          {{ t("通过角色投递") }}<v-icon :icon="roleGuide ? 'mdi-chevron-up' : 'mdi-chevron-down'" />
        </button>
      </nav>
      <section v-if="firstDelivery || roleGuide" id="home-role-guide" class="first-delivery" aria-labelledby="first-delivery-title">
        <header>
          <h2 id="first-delivery-title">{{ t("发出第一条消息") }}</h2>
          <span v-if="showSteps">{{ t("以 Codex Desktop 为例") }}</span>
          <router-link v-if="roleGuide" class="home-link" :to="target('route.overview')">
            {{ t("打开角色服务") }}<v-icon icon="mdi-chevron-right" />
          </router-link>
        </header>
        <ol v-if="showSteps">
          <li v-for="(step, index) in firstDeliverySteps" :key="step.title">
            <span aria-hidden="true">{{ index + 1 }}</span>
            <div>
              <h3>{{ t(step.title) }}</h3>
              <p>{{ t(step.detail) }}</p>
            </div>
          </li>
        </ol>
      </section>
      <div class="home-content" :class="{ 'no-aside': !hasAside, 'no-main': !visible('recent') || !agentAccess, 'pending-first': pendingFirst }">
        <section v-if="visible('recent') && agentAccess" ref="recent" class="home-recent" :style="{ '--recent-order': order('recent') }">
          <header>
            <h2>{{ t("最近会话") }}</h2>
            <router-link :to="target('role.agent-sessions')" class="home-link">{{ t("查看全部") }} <v-icon icon="mdi-chevron-right" /></router-link>
          </header>
          <div class="session-filters">
            <button type="button" v-for="key in filters" :key="key" :aria-pressed="active === key" @click="active = key; showMore = false">
              {{ t(key === "all" ? "全部" : sessionLabels[key]) }}
            </button>
          </div>
          <div v-if="error || partial" class="home-warning" role="status">{{ error || t("部分会话正在同步") }}
            <button type="button" @click="refreshThreads" :disabled="loading">{{ t("重试") }}</button>
          </div>
          <router-link class="home-thread" v-for="row in results.slice(0, showMore ? 30 : 7)" :key="row.key" :to="sessionLink(row)">
            <AgentAvatar :provider="row.provider" :size="width > 600 ? 36 : 28" />
            <div data-no-i18n>
              <strong :title="row.title">{{ row.title }}</strong>
              <span :title="[row.device, row.project, providerLabel(row.provider)].filter(Boolean).join(' · ')">
                <v-icon icon="mdi-laptop" />{{ [row.device, row.project, providerLabel(row.provider)].filter(Boolean).join("　·　") }}
              </span>
            </div>
            <span class="home-status" :class="row.status">{{ t(sessionLabels[row.status]) }}</span>
            <time>{{ time(row.updated) }}</time>
          </router-link>
          <p v-if="!results.length && !error" class="home-empty" role="status">
            {{ t(loading ? "正在同步会话…" : active === "all" ? "这里会显示最近的 Agent 会话。" : "暂无符合条件的会话") }}
          </p>
          <button type="button" v-if="results.length > 7" class="home-link more-rows" @click="showMore = !showMore">
            {{ t(showMore ? "收起" : "显示更多") }} <v-icon :icon="showMore ? 'mdi-chevron-up' : 'mdi-chevron-down'" />
          </button>
        </section>
        <aside v-if="hasAside" :style="{ order: Math.min(visible('pending') ? order('pending') : 4, visible('devices') ? order('devices') : 4) }">
          <section v-if="visible('pending') && agentAccess" :style="{ order: order('pending') }">
            <header><h2>{{ t("待处理") }} <small>{{ pending.length }}</small></h2></header>
            <div class="home-inbox">
              <router-link v-for="row in pending.slice(0,3)" :key="row.key" :to="sessionLink(row)">
                <v-icon icon="mdi-message-text-outline" />
                <div><strong data-no-i18n>{{ row.title }}</strong>
                  <span>{{ t("等待你的回复") }} · <span data-no-i18n>{{ row.device }}</span></span>
                  <b>{{ t("去回复") }} <v-icon icon="mdi-chevron-right" /></b>
                </div>
              </router-link>
              <button v-if="pending.length > 3" type="button" class="home-link" @click="active = 'waiting'; showMore = true; visible('recent') ? recent?.scrollIntoView() : router.push(target('role.agent-sessions'))">{{ t("查看全部") }} · {{ pending.length }}</button>
              <div v-if="!pending.length" class="home-clear">
                <v-icon :icon="error || partial ? 'mdi-cloud-sync-outline' : 'mdi-check-circle-outline'" />
                <div><strong>{{ t(error ? "会话暂时无法同步" : loading || partial ? "正在同步会话…" : "暂时没有待回复的会话") }}</strong>
                <span>{{ t(error ? "请稍后重试" : "需要回复时会显示在这里。") }}</span></div>
              </div>
            </div>
          </section>
          <section v-if="visible('devices') && deviceAccess" :style="{ order: order('devices') }">
            <header>
              <h2>{{ t("我的设备") }}</h2>
              <router-link class="home-link" :to="deviceLink()">{{ t("管理设备") }} <v-icon icon="mdi-chevron-right" /></router-link>
            </header>
            <HomeComputers :devices="devices" :device-revision="deviceRevision" />
            <p v-if="!devices.length && !deviceError" class="home-empty">{{ t(finding ? "正在查找设备…" : "暂无设备") }}</p>
            <div v-if="deviceError" class="home-warning">{{ deviceError }} <button type="button" :disabled="finding" @click="refreshDevices">{{ t("重试") }}</button></div>
          </section>
        </aside>
      </div>
    </div>
    <HomeEditor v-if="editor" :layout="layout" :last-title="last?.title" :start="editor" @save="apply" @close="editor = ''" />
  </div>
</template>
