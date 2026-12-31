<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import { readRequiredPair } from "../../../../../ribiwebgui/src/readWithinDeadline";

/**
 * One page for every platform the publishing tool actually serves.
 *
 * The Manager owns the CLI, the saved login session and the browser lifetime; this page only
 * shows capability facts, starts sign-in, checks a session and submits one item. Nothing here
 * claims a platform feature the CLI does not implement.
 */
type Platform = { id: string; title: string; notes: string; risk: string; kinds: string[] };
type MessageEndpoint = { endpointType: string; accountType: string; routes: number; connectedRoutes: number };
type Capability = { id: string; aliases?: string[]; messageEndpoints?: MessageEndpoint[];
  publishing: { kinds: string[]; accounts?: string[]; toolAvailable: boolean; loginAvailable?: boolean; loginMethod?: string; officialKinds?: string[];
    /** Fields each kind accepts on this platform, from the Manager's own capability catalog. */
    fields?: Record<string, string[]>; requiredFields?: Record<string, string[]> } };
type LoginState = { state: string; qrCodeDataUrl?: string; scanned?: boolean; hint?: string; message?: string;
  channelId?: string; verifying?: boolean; reusedWindow?: boolean };

const { t } = useI18n();
const loading = ref(true);
const error = ref("");
const catalogError = ref("");
const route = useRoute();
const platforms = ref<Platform[]>([]);
const capabilities = ref<Capability[]>([]);

const selected = ref("");
const account = ref("");
const checkResult = ref<{ valid: boolean; output: string; channelId?: string }>();
const checking = ref(false);
const loginView = ref<LoginState>();
const loggingIn = ref(false);

const emptyPost = () => ({
  kind: "video", title: "", file: "", desc: "", tid: "", images: "", contentFile: "", tags: "", note: "",
  originality: "", category: "", source: "", sourceUrl: "", thumbnail: "", declaration: "", cover: ""
});
const publish = ref(emptyPost());
const publishing = ref(false);
const publishResult = ref<{ ok: boolean; text: string }>();
type Archive = { aid: number; bvid: string; title: string };
type Removal = Archive & {
  stage: "ready" | "confirm" | "uncertain" | "verification";
  busy: boolean;
  notice?: string;
  uid?: string;
  name?: string;
};
// Retain only the receipt from this form. Never build a delete target from editable fields or a URL.
const removal = ref<Removal>();

const capabilitiesById = computed(() => new Map(capabilities.value.map(item => [item.id, item])));
const current = computed(() => platforms.value.find(item => item.id === selected.value));
const capability = computed(() => capabilitiesById.value.get(selected.value));
const platformItems = computed(() => platforms.value.map(({ id, title }) => ({
  title: t(title), value: id, keywords: [id, title, ...(capabilitiesById.value.get(id)?.aliases ?? [])]
})));
function matchesPlatform(title: string, query: string, item?: { raw: { keywords: string[] } }) {
  const needle = query.trim().toLocaleLowerCase();
  return [title, ...(item?.raw.keywords ?? [])].some(word => word.toLocaleLowerCase().includes(needle));
}
const savedAccounts = computed(() => capability.value?.publishing.accounts ?? []);
// `publish` only accepts what `supportsKind` documents for the CLI/route it drives. A platform
// can also have kinds served by a different operation (Bilibili articles go through
// manager.bilibili.article.submit with its own fields); offering those here would let the form
// submit a kind this endpoint must refuse.
const kinds = computed(() => {
  const cap = capability.value;
  if (cap) {
    const official = cap.publishing.officialKinds ?? [];
    const own = cap.publishing.kinds.filter(item => !official.includes(item));
    if (own.length) return own;
  }
  return current.value?.kinds ?? [];
});
// X has no title: the compose page takes one text body. The same field sends it, but the label
// must say what it is, otherwise "标题" reads as something X will not use.
const isX = computed(() => selected.value === "x");
const usesLocalSession = (id: string) => id === "x" || id === "bilibili";
const singleSession = computed(() => usesLocalSession(selected.value));
// The single local session has a polling key, but no user-selectable publishing alias.
const loginAccount = computed(() => singleSession.value ? "main" : account.value.trim());
const officialKinds = computed(() => capability.value?.publishing.officialKinds ?? []);
const kindLabels = computed<Record<string, string>>(() => ({
  video: t("视频"), article: t("文章"), note: isX.value ? t("帖子") : t("图文")
}));
const kindItems = computed(() => kinds.value.map(value => ({ value, title: kindLabels.value[value] ?? value })));
const titleLabel = computed(() => isX.value ? t("正文（X 帖子文字）") : t("标题"));
/**
 * Fields the current platform + kind actually accepts, from the Manager's capability catalog.
 * Submitting a field this platform refuses fails the whole publish, so the page only sends
 * what is accepted (and disables the inputs that would be refused).
 */
const allowed = computed<string[] | undefined>(() => {
  const map = capability.value?.publishing.fields;
  if (!map) return undefined;
  return map[publish.value.kind] ?? [];
});
const takes = (name: string) => allowed.value === undefined || allowed.value.includes(name);
const postImages = computed(() => publish.value.images.split("\n").map(item => item.trim()).filter(Boolean));
// A Manager path can belong to another machine. Never resolve it as a browser URL.
const proofFiles = computed(() => {
  const post = publish.value;
  const files = post.kind === "note" && takes("images") ? postImages.value :
    post.kind === "video" && takes("file") ? [post.file] :
    post.kind === "article" && takes("contentFile") ? [post.contentFile] : [];
  return files.map(file => file.trim().split(/[\\/]/).pop()).filter(Boolean);
});
const required = computed(() => capability.value?.publishing.requiredFields?.[publish.value.kind] ?? []);
const requiredLabel = (key: string, label: string) => t(label) + (required.value.includes(key) ? " *" : "");
const creditOptions = computed(() => [
  { title: t("原创"), value: "original" }, { title: t("转载"), value: "reprint" }
]);
const localizedChoice = (value: string) => ({ title: t(value), value });
const sourceOptions = computed(() => ["无需标注", "AI生成", "虚构演绎", "营销信息", "转载", "个人观点", "不适宜未成年人"].map(localizedChoice));
const declarationOptions = computed(() => ["不添加创作声明", "本文包含AI生成内容"].map(localizedChoice));
// The form starts on `video`, but WeChat and Xueqiu only publish articles and X only notes.
// Without this, switching platform leaves a kind the selected platform does not accept.
watch([selected, kinds], () => {
  const available = kinds.value;
  if (available.length && !available.includes(publish.value.kind)) publish.value.kind = available[0];
});
const requiresStrictAlias = (value: unknown) => value === "douyin" || value === "xiaohongshu" || value === "youtube";
const validAlias = (value: unknown): value is string =>
  typeof value === "string" && /^[a-zA-Z0-9\p{Script=Han}][a-zA-Z0-9\p{Script=Han}_-]{0,63}$/u.test(value);
const studio = computed(() => selected.value === "youtube" && capability.value?.publishing.loginMethod === "chrome-profile");
const validAccount = computed(() => singleSession.value || (requiresStrictAlias(selected.value) ? validAlias(account.value) : !!account.value.trim()));
const toolAvailable = computed(() => !!current.value && !loading.value && !catalogError.value && capability.value?.publishing.toolAvailable === true);
const ready = computed(() => !!current.value && !!capability.value && !loading.value && !catalogError.value && validAccount.value && !publishing.value && !loggingIn.value && !checking.value &&
  !removal.value?.busy && removal.value?.stage !== "confirm");
const canAct = computed(() => ready.value && toolAvailable.value);
const canLogin = computed(() => ready.value && (capability.value?.publishing.loginAvailable ?? toolAvailable.value));
const endpoints = computed(() => capability.value?.messageEndpoints ?? []);
function endpointTitle(type: string) {
  if (type === "personal") return t("个人号私信桥接");
  if (type === "enterprise") return t("企业号私信");
  if (type === "miniapp") return t("小程序客服");
  return t("消息端");
}
let stopStream: (() => void) | undefined;
let targetRevision = 0;

function showNoteStart(event: FocusEvent) {
  if (event.target instanceof HTMLTextAreaElement) event.target.scrollTop = 0;
}

function clearTarget() {
  targetRevision++;
  closeStream();
  error.value = "";
  loginView.value = checkResult.value = publishResult.value = undefined;
  removal.value = undefined;
  loggingIn.value = checking.value = false;
  publish.value = emptyPost();
  if (kinds.value.length) publish.value.kind = kinds.value[0];
}
watch(selected, () => { account.value = ""; }, { flush: "sync" });
watch([selected, account], clearTarget, { flush: "sync" });
let catalogRead: AbortController | undefined;
onScopeDispose(() => {
  catalogRead?.abort();
  catalogRead = undefined;
  clearTarget();
});

// Reject malformed or repeated query values as a pair. Never attach a URL alias to the default platform.
function openTarget() {
  if (!platforms.value.length) return;
  const { platform, account: alias } = route.query;
  if (platform === undefined && alias === undefined) {
    selected.value = platforms.value[0].id;
    account.value = "";
    return;
  }
  if (typeof platform !== "string" || !platforms.value.some(p => p.id === platform)
      || (alias !== undefined && (usesLocalSession(platform) || !validAlias(alias)))) {
    selected.value = account.value = "";
    error.value = t("投稿链接中的平台或账号别名无效，请重新选择。");
    return;
  }
  selected.value = platform;
  account.value = alias ?? "";
}
watch([() => route.query.platform, () => route.query.account], openTarget);

async function request(path: string, init?: RequestInit, denied?: Error) {
  const response = await fetch(path, { redirect: "error", ...init });
  if (denied && (response.status === 401 || response.status === 403)) throw denied;
  const body = await response.json().catch(() => null);
  if (!response.ok || body?.code !== 0) throw new Error(body?.error || t("请求未完成。"));
  return body;
}

const canRefresh = computed(() => !publishing.value && !removal.value?.busy && removal.value?.stage !== "confirm");

async function load() {
  if (catalogRead || !canRefresh.value) return;
  const first = !platforms.value.length;
  const control = new AbortController();
  catalogRead = control;
  const { signal } = control;
  const unavailable = t("无法读取社媒发布能力。");
  const denied = new Error(unavailable);
  const deadline = setTimeout(() => control.abort(), 15_000);
  loading.value = true;
  catalogError.value = error.value = "";
  try {
    // Show the platform list as soon as it arrives. Actions still require both
    // current responses, and a retry must not reapply the URL over a draft.
    const readStatus = async (signal: AbortSignal) => {
      const status = await request("/api/social-media/status", { signal }, denied);
      if (!Array.isArray(status.platforms)) throw new Error(unavailable);
      if (first && catalogRead === control && !signal.aborted) {
        platforms.value = status.platforms;
        openTarget();
      }
      return status;
    };
    const [status, caps] = await Promise.race([
      readRequiredPair(signal, readStatus,
        requestSignal => request("/api/social-media/capabilities", { signal: requestSignal }, denied),
        cause => cause === denied
      ),
      new Promise<never>((_, reject) => {
        signal.addEventListener("abort", () => reject(new Error(unavailable)), { once: true });
      })
    ]);
    if (catalogRead !== control || signal.aborted) return;
    if (!Array.isArray(caps.platforms)) throw new Error(unavailable);
    if (!first) platforms.value = status.platforms;
    capabilities.value = caps.platforms;
  } catch (problem) {
    if (catalogRead !== control) return;
    if (problem === denied) {
      platforms.value = [];
      capabilities.value = [];
      selected.value = account.value = "";
      clearTarget();
    }
    catalogError.value = problem instanceof Error && problem.message ? problem.message : unavailable;
  } finally {
    clearTimeout(deadline);
    if (catalogRead === control) {
      catalogRead = undefined;
      loading.value = false;
    }
    control.abort();
  }
}

function closeStream() { stopStream?.(); stopStream = undefined; }

/** The QR image field differs by platform; one normalised view lets the card render it. */
function qrImage(view: Record<string, any> | undefined) {
  const dataUrl = String(view?.qrcode?.image_data_url ?? view?.qrcode?.qrcode_data_url ??
    view?.qrcode?.qr_code ?? "");
  return dataUrl.startsWith("data:image/") ? dataUrl : "";
}

/**
 * A sign-in session is started once and then polled; a scan can take minutes, so no request
 * stays open waiting for it. The Manager owns the browser and ends the session on its own.
 */
let pollTimer: ReturnType<typeof setTimeout> | undefined;
function stopPolling() { if (pollTimer) { clearTimeout(pollTimer); pollTimer = undefined; } }

async function pollLogin(sessionId: string, signal: AbortSignal) {
  const query = "?sessionId=" + encodeURIComponent(sessionId);
  while (!signal.aborted) {
    let status: Record<string, any>;
    try {
      status = await request("/api/social-media/login/status" + query, { signal });
      if (signal.aborted) return;
      if (status.platform !== selected.value || status.account !== loginAccount.value) {
        throw new Error(t("登录结果与当前账号不符，请重新检查。"));
      }
    } catch (problem) {
      if (!signal.aborted) {
        error.value = problem instanceof Error ? problem.message : t("登录状态读取失败。");
        loginView.value = undefined;
      }
      return;
    }
    loginView.value = {
      state: status.state ?? "waiting",
      channelId: status.channelId,
      verifying: status.verifying === true,
      reusedWindow: status.reusedWindow === true,
      qrCodeDataUrl: qrImage(status),
      hint: status.message || "",
      message: status.message || ""
    };
    if (status.state === "ready" || status.state === "failed") return;
    await new Promise<void>(resolve => {
      function finish() { signal.removeEventListener("abort", finish); resolve(); }
      pollTimer = setTimeout(finish, 1500);
      signal.addEventListener("abort", finish, { once: true });
    });
  }
}

async function startLogin() {
  if (!canLogin.value) return;
  removal.value = undefined;
  checkResult.value = undefined;
  stopPolling();
  closeStream();
  const control = new AbortController();
  stopStream = () => { stopPolling(); control.abort(); };
  loggingIn.value = true;
  error.value = "";
  loginView.value = { state: "starting" };
  try {

    const body = await request("/api/social-media/login", { method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ platform: selected.value, account: loginAccount.value }), signal: control.signal });
    if (control.signal.aborted) return;
    const session = body.data ?? body;
    loginView.value = { state: session.state ?? "waiting", qrCodeDataUrl: qrImage(session),
      reusedWindow: session.reusedWindow === true, verifying: session.verifying === true, hint: session.message || "" };
    await pollLogin(session.sessionId ?? `${selected.value}:${loginAccount.value}`, control.signal);
  } catch (problem) {
    if (!control.signal.aborted) {
      error.value = problem instanceof Error ? problem.message : t("无法开始登录。");
      loginView.value = undefined;
    }
  } finally { if (!control.signal.aborted) loggingIn.value = false; }
}

async function checkSession() {
  if (!canAct.value) return;
  const revision = targetRevision;
  checkResult.value = undefined;
  loginView.value = undefined;
  checking.value = true;
  error.value = "";
  try {
    const result = await request("/api/social-media/check?platform=" + encodeURIComponent(selected.value)
      + "&account=" + encodeURIComponent(account.value.trim()));
    if (revision !== targetRevision) return;
    if (result.platform !== selected.value || result.account !== account.value.trim()) {
      throw new Error(t("登录结果与当前账号不符，请重新检查。"));
    }
    checkResult.value = { valid: result.valid === true, output: result.output, channelId: result.channelId };
  } catch (problem) {
    if (revision === targetRevision) error.value = problem instanceof Error ? problem.message : t("登录态检查失败。");
  } finally { if (revision === targetRevision) checking.value = false; }
}

async function submit() {
  if (!canAct.value) return;
  const revision = targetRevision;
  publishing.value = true;
  error.value = "";
  publishResult.value = undefined;
  removal.value = undefined;
  try {
    const body: Record<string, unknown> = {
      platform: selected.value, kind: publish.value.kind, account: account.value.trim(), title: publish.value.title
    };
    for (const key of ["file", "desc", "tid", "contentFile", "note", "originality", "source", "sourceUrl",
      "thumbnail", "cover", "declaration", "category"] as const) {
      // Only send a field when this platform + kind accepts it; the Manager refuses anything else.
      if (key === "sourceUrl" && publish.value.source !== "转载") continue;
      const value = publish.value[key]?.trim();
      if (takes(key) && value) body[key] = value;
    }
    const images = postImages.value;
    if (takes("images") && images.length) body.images = images;
    const tags = publish.value.tags.split(",").map(item => item.trim()).filter(Boolean);
    if (takes("tags") && tags.length) body.tags = tags;
    const result = await request("/api/social-media/publish", { method: "POST",
      headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (revision !== targetRevision) return;
    publishResult.value = { ok: true, text: result.output || t("已提交。") };
    const { aid, bvid, title } = result;
    if (body.platform === "bilibili" && body.kind === "video" && !result.uncertain &&
        Number.isSafeInteger(aid) && aid > 0 && typeof bvid === "string" && /^BV[0-9A-Za-z]{10}$/.test(bvid) &&
        typeof title === "string" && title && title === String(body.title).trim()) {
      removal.value = { aid, bvid, title, stage: "ready", busy: false };
    }
  } catch (problem) {
    const message = problem instanceof Error ? problem.message : t("投稿未完成。");
    if (revision === targetRevision) publishResult.value = { ok: false, text: message };
  } finally { publishing.value = false; }
}

async function inspectRemoval() {
  const item = removal.value;
  if (!item || !ready.value) return;
  item.busy = true;
  item.notice = "";
  const mismatch = t("无法核对本次稿件，请检查当前账号和稿件信息。");
  try {
    const result = await request("/api/social-media/bilibili/inventory?status=all&size=50&exhaustive=true");
    if (item !== removal.value) return;
    const { accountId, archives } = result;
    if (!result.available || !result.exhaustive || result.scanned !== result.total ||
        !Array.isArray(archives) || archives.length !== result.total || typeof accountId !== "string" ||
        !/^[1-9][0-9]{0,15}$/.test(accountId) || (item.uid && item.uid !== accountId)) {
      item.notice = mismatch;
      return;
    }
    const rows = archives.filter((a: Archive) => a.aid === item.aid || a.bvid === item.bvid);
    if (item.stage !== "ready" && !rows.length) {
      publishResult.value = { ok: true, text: t("已核对，该稿件已不在此账号的稿件列表中。") + " " + item.bvid };
      removal.value = undefined;
      return;
    }
    if (rows.length !== 1 || rows[0].aid !== item.aid || rows[0].bvid !== item.bvid || rows[0].title !== item.title) {
      item.notice = mismatch;
      return;
    }
    if (item.stage === "ready") {
      item.uid = accountId;
      item.name = result.account;
      item.stage = "confirm";
    } else {
      item.notice = t("该稿件仍在列表中，请到创作中心核对。");
    }
  } catch {
    item.notice = mismatch;
  } finally { item.busy = false; }
}

async function confirmRemoval() {
  const item = removal.value;
  if (item?.stage !== "confirm" || item.busy || !item.uid) return;
  item.busy = true;
  try {
    const response = await fetch("/api/social-media/bilibili/videos/delete", {
      method: "POST", redirect: "error", headers: { "content-type": "application/json" },
      body: JSON.stringify({ expectedUid: item.uid, aid: item.aid, bvid: item.bvid, title: item.title })
    });
    const result = await response.json();
    if (item !== removal.value) return;
    if (response.ok && result.code === 0 && result.deleted === true && result.uncertain === false &&
        result.aid === item.aid && result.bvid === item.bvid) {
      publishResult.value = { ok: true, text: t("稿件已删除。") + " " + item.bvid };
      removal.value = undefined;
    } else if (result.code === -1 && result.verificationRequired === true) {
      item.stage = "verification";
    } else if (result.code === -1 && result.uncertain === false) {
      item.notice = result.error || t("删除未完成。");
      item.stage = "ready";
    } else {
      item.stage = "uncertain";
    }
  } catch {
    item.stage = "uncertain";
  } finally { item.busy = false; }
}

onMounted(load);
</script>

<template>
  <div class="social-publish">
    <header class="head">
      <h1 class="text-h5">{{ t("社媒投稿") }}</h1>
      <div class="actions">
        <v-btn variant="text" prepend-icon="mdi-arrow-left" to="/message-services" :disabled="publishing">{{ t("消息服务") }}</v-btn>
        <v-btn variant="text" :loading="loading" :disabled="!canRefresh" @click="load">{{ t("刷新") }}</v-btn>
      </div>
    </header>

    <v-alert v-if="catalogError || error" type="error" variant="tonal" density="compact" class="mb-3">{{ catalogError || error }}</v-alert>
    <v-alert v-if="!toolAvailable && !loading && !catalogError && current" type="warning" variant="tonal" density="compact" class="mb-3">
      {{ isX ? t("请启用浏览器登录插件。") : selected === "bilibili" ? t("请检查本机 B 站投稿组件。") : t("未找到发布工具。安装后刷新本页即可投稿。") }}
    </v-alert>

    <div class="grid">
      <v-autocomplete v-model="selected" :disabled="publishing || removal?.busy" :items="platformItems" :custom-filter="matchesPlatform"
        :label="t('平台')" density="compact" hide-details :loading="loading && !platforms.length" />

      <p v-if="singleSession" class="text-body-2 text-medium-emphasis">{{ t('使用本机最近登录的账号，投稿前请检查登录态。') }}</p>
      <v-combobox v-else :key="selected" :model-value="account" :items="savedAccounts" :return-object="false"
        @update:model-value="account = $event ?? ''" :label="t('账号别名')" density="compact" :disabled="!current || publishing"
        :error-messages="requiresStrictAlias(selected) && account && !validAccount ? t('别名限 1–64 位汉字、英文字母或数字，第二位起可用下划线和连字符。') : undefined"
        :hint="studio ? t('每个别名使用独立的 Chrome 资料。') : t('选择已保存的别名，或输入新别名登录。')" persistent-hint />

      <div class="actions">
        <v-btn color="primary" variant="tonal" :loading="loggingIn" :disabled="!canLogin"
          @click="startLogin">{{ studio ? t("打开专属 Chrome") : t("打开登录窗口") }}</v-btn>
        <v-btn variant="tonal" :loading="checking" :disabled="!canAct" @click="checkSession">{{ t("检查登录态") }}</v-btn>
      </div>
    </div>

    <div v-if="studio && !loggingIn && !checkResult && !loginView" class="my-3 text-body-2">
      <p v-if="capability?.publishing.loginAvailable === false" class="text-warning">
        {{ t("请在运行 Rabi 的电脑上安装 Google Chrome 并检查 sau 组件。") }}
      </p>
      <p v-else>{{ t("在运行 Rabi 的电脑上登录 YouTube Studio，选好频道后关闭专属窗口。Rabi 会核对频道。") }}</p>
    </div>

    <p v-if="!studio && toolAvailable && capability?.publishing.loginAvailable === false" class="text-warning text-body-2 my-3">
      {{ t("未找到投稿登录所需的 Python 或配置文件，请检查 sau 组件。") }}
    </p>

    <section v-if="endpoints.length" class="message-links text-body-2">
      <div class="actions align-center">
        <v-btn variant="text" color="primary" size="small" prepend-icon="mdi-message-outline" :disabled="publishing"
          :to="{ path: '/message-services', query: { social: selected } }">{{ t("管理消息端") }}</v-btn>
        <span>{{ t("消息和投稿分别授权，投稿前请核对登录账号。") }}</span>
      </div>
      <div class="actions text-medium-emphasis">
        <span v-for="endpoint in endpoints" :key="endpoint.endpointType">
          {{ endpointTitle(endpoint.accountType) }}
        · {{ t('已配置') }} {{ endpoint.routes }} · {{ t('已连接') }} {{ endpoint.connectedRoutes }}
        </span>
      </div>
    </section>

    <div v-if="current" class="facts text-body-2">
      <span v-if="!singleSession">{{ t(current.notes) }}</span>
      <span v-if="officialKinds.length">{{ t("另有官方形态") }} · {{ officialKinds.map(kind => kindLabels[kind] ?? kind).join(" / ") }}</span>
      <span>{{ t("风险") }} · {{ current.risk === 'high' ? t("高") : current.risk === 'medium' ? t("中") : current.risk }}</span>
    </div>

    <div v-if="loginView && (loginView.state === 'starting' || loginView.state === 'waiting')" class="login">
      <img v-if="loginView.qrCodeDataUrl" :src="loginView.qrCodeDataUrl" :alt="t('登录二维码')" width="196" height="196" />
      <p v-if="studio" role="status">
        <template v-if="loginView.verifying">{{ t("正在核对 YouTube Studio 频道。") }}</template>
        <template v-else-if="loginView.reusedWindow">{{ t("请在已打开的专属 Chrome 中登录并选好频道，关闭该账号的所有专属窗口后，Rabi 会核对频道。") }}</template>
        <template v-else>{{ t("在运行 Rabi 的电脑上登录 YouTube Studio，选好频道后关闭专属窗口。Rabi 会核对频道。") }}</template>
      </p>
      <p v-else role="status">{{ loginView.scanned ? t("已扫码，请在手机上确认。") : (loginView.hint || t("请在弹出的窗口中完成登录。")) }}</p>
    </div>
    <v-alert v-else-if="loginView?.state === 'ready'" type="success" variant="tonal" density="compact" class="mb-3">
      <span v-if="studio && loginView.channelId" class="channel">{{ t("已核验 YouTube 频道") }} · {{ loginView.channelId }}</span>
      <span v-else>{{ t("登录成功，凭据已保存到本机。") }}</span>
    </v-alert>
    <v-alert v-else-if="loginView?.state === 'failed'" type="warning" variant="tonal" density="compact" class="mb-3">
      {{ loginView.message }}
    </v-alert>

    <v-alert v-if="checkResult" :type="checkResult.valid ? 'success' : 'warning'" variant="tonal" density="compact" class="mb-3">
      <span v-if="studio && checkResult.valid && checkResult.channelId" class="channel">{{ t("已核验 YouTube 频道") }} · {{ checkResult.channelId }}</span>
      <span v-else-if="studio && checkResult.output">{{ checkResult.output }}</span>
      <template v-else>
        {{ checkResult.valid ? t("登录态有效。") : t("登录态无效或已过期。") }}
        <div v-if="checkResult.output" class="text-caption">{{ checkResult.output }}</div>
      </template>
    </v-alert>

    <v-divider v-if="current" class="my-4" />
    <div v-if="current" class="post-columns">
      <div class="form">
        <v-autocomplete v-model="publish.kind" :items="kindItems" :label="t('投稿类型')" density="compact" hide-details />
        <v-text-field v-model="publish.title" :label="titleLabel" density="compact" hide-details />
        <v-text-field v-if="publish.kind === 'video' && takes('file')" v-model="publish.file" :label="t('视频文件路径')" density="compact" hide-details />
        <v-textarea v-if="publish.kind === 'note' && takes('note') && !isX" v-model="publish.note" :label="t('图文正文')"
          density="compact" hide-details rows="4" auto-grow max-rows="12" @blur="showNoteStart" />
        <v-textarea v-if="publish.kind === 'note' && takes('images')" v-model="publish.images" rows="2"
          :label="isX ? t('媒体文件路径（每行一个，最多 4 个）') : t('图片路径（每行一个）')" density="compact" hide-details />
        <v-text-field v-if="publish.kind === 'article' && takes('contentFile')" v-model="publish.contentFile" :label="t('文章内容文件')" density="compact" hide-details />
        <v-text-field v-if="takes('desc')" v-model="publish.desc" :label="requiredLabel('desc', '简介')" density="compact" hide-details />
        <v-text-field v-if="takes('tid')" v-model="publish.tid" :label="requiredLabel('tid', '分区 ID')" density="compact" hide-details />
        <v-text-field v-if="takes('tags')" v-model="publish.tags" :label="requiredLabel('tags', '标签（逗号分隔）')" density="compact" hide-details />
        <v-autocomplete v-if="required.includes('originality')" v-model="publish.originality" :items="creditOptions"
          :label="requiredLabel('originality', '原创声明')" density="compact" hide-details />
        <v-text-field v-if="required.includes('category')" v-model="publish.category" :label="requiredLabel('category', '视频分类')" density="compact" hide-details />
        <v-autocomplete v-if="required.includes('source')" v-model="publish.source" :items="sourceOptions"
          :label="requiredLabel('source', '信息来源')" density="compact" hide-details />
        <v-text-field v-if="takes('sourceUrl') && publish.source === '转载'" v-model="publish.sourceUrl" :label="t('转载原文链接')" density="compact" hide-details />
        <v-text-field v-if="required.includes('thumbnail')" v-model="publish.thumbnail" :label="requiredLabel('thumbnail', '封面文件路径')" density="compact" hide-details />
        <v-text-field v-if="required.includes('cover')" v-model="publish.cover" :label="requiredLabel('cover', '封面文件路径')" density="compact" hide-details />
        <v-autocomplete v-if="required.includes('declaration')" v-model="publish.declaration" :items="declarationOptions"
          :label="requiredLabel('declaration', '创作声明')" density="compact" hide-details />
      </div>
      <aside class="post-preview" :aria-label="t('投稿核对')">
        <h2>{{ t("投稿核对") }}</h2>
        <dl>
          <div><dt>{{ t("平台") }}</dt><dd>{{ t(current.title) }} · {{ kindLabels[publish.kind] || publish.kind }}</dd></div>
          <div>
            <dt>{{ t("投稿账号") }}</dt>
            <dd v-if="singleSession">{{ t("本机最近登录的账号") }}</dd>
            <dd v-else-if="account.trim()" data-no-i18n>{{ account.trim() }}</dd>
            <dd v-else>{{ t("未填写") }}</dd>
          </div>
        </dl>
        <div class="proof-copy" data-no-i18n>
          <strong v-if="publish.title">{{ publish.title }}</strong>
          <p v-if="publish.kind === 'note' && takes('note') && !isX && publish.note">{{ publish.note }}</p>
          <p v-if="takes('desc') && publish.desc">{{ publish.desc }}</p>
        </div>
        <div v-if="proofFiles.length" class="proof-files">
          <span><v-icon icon="mdi-paperclip" size="16" /> {{ t("稿件文件") }} · {{ proofFiles.length }}</span>
          <ul data-no-i18n><li v-for="(file, index) in proofFiles" :key="index">{{ file }}</li></ul>
        </div>
      </aside>
    </div>
    <v-btn v-if="current" color="primary" class="mt-4" :loading="publishing" :disabled="!canAct" @click="submit">{{ t("提交投稿") }}</v-btn>
    <v-alert v-if="publishResult" :type="publishResult.ok ? 'success' : 'error'" variant="tonal" density="compact" class="mt-3">
      {{ publishResult.text }}
    </v-alert>
    <div v-if="removal" class="mt-2">
      <p v-if="removal.stage === 'verification'" class="text-body-2">{{ t("请到 B 站创作中心完成本人验证，再核对稿件。") }}</p>
      <p v-if="removal.stage === 'uncertain'" class="text-body-2">{{ t("删除结果待确认，请核对稿件，避免重复操作。") }}</p>
      <p v-if="removal.notice" role="status" class="text-body-2">{{ removal.notice }}</p>
      <div class="actions">
        <v-btn v-if="removal.stage === 'uncertain' || removal.stage === 'verification'" variant="tonal"
          :loading="removal.busy" :disabled="!ready" @click="inspectRemoval">{{ t("重新核对稿件") }}</v-btn>
        <v-btn v-else color="error" variant="text" :loading="removal.busy && removal.stage === 'ready'"
          :disabled="!ready" @click="inspectRemoval">{{ t("删除这条稿件") }}</v-btn>
        <v-btn variant="text" href="https://member.bilibili.com/platform/upload-manager/article"
          target="_blank" rel="noopener noreferrer">{{ t("打开创作中心") }}</v-btn>
      </div>
      <v-dialog v-if="removal.stage === 'confirm'" :model-value="true" max-width="480" :persistent="removal.busy"
        :aria-label="t('删除这条稿件')" @update:model-value="!$event && !removal.busy && (removal.stage = 'ready')">
        <v-card>
          <v-card-title>{{ t("删除这条稿件") }}</v-card-title>
          <v-card-text class="archive-confirm">
            <p data-no-i18n>{{ removal.name }} (UID {{ removal.uid }})</p>
            <strong data-no-i18n>{{ removal.title }}</strong>
            <p data-no-i18n>{{ removal.bvid }}</p>
            <p class="text-error mt-3">{{ t("删除后无法恢复。") }}</p>
          </v-card-text>
          <v-card-actions>
            <v-btn :disabled="removal.busy" @click="removal.stage = 'ready'">{{ t("取消") }}</v-btn>
            <v-btn color="error" variant="flat" :loading="removal.busy" @click="confirmRemoval">{{ t("确认删除") }}</v-btn>
          </v-card-actions>
        </v-card>
      </v-dialog>
    </div>
  </div>
</template>

<style scoped>
.social-publish { max-width: 1120px; container-type: inline-size; margin: 0 auto; padding: 16px; }
.head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 16px; }
.grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; align-items: start; }
.actions { display: flex; flex-wrap: wrap; gap: 8px; }
.message-links { margin: 16px 0; display: grid; gap: 4px; }
.message-links > :last-child { gap: 8px 20px; }
.facts { display: flex; flex-wrap: wrap; gap: 12px; margin: 12px 0; color: var(--rr-muted); }
.login { display: grid; justify-items: center; gap: 8px; margin: 12px 0; }
.login img { border-radius: var(--rr-radius-m); background: var(--rr-surface); }
.channel { overflow-wrap: anywhere; }
.archive-confirm { overflow-wrap: anywhere; }
.post-columns { display: grid; grid-template-columns: minmax(0, 1.6fr) minmax(270px, 1fr); align-items: start; gap: 24px; }
.form { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; }
.post-preview { padding: 18px; border: 1px solid var(--rr-border); border-radius: var(--rr-radius-l); background: var(--rr-surface); font-size: .875rem; overflow-wrap: anywhere; }
.post-preview h2 { margin: 0 0 10px; color: var(--rr-heading); font-size: 1rem; }
.post-preview dl > div { display: flex; justify-content: space-between; align-items: baseline; gap: 14px; padding: 6px 0; }
.post-preview dt { color: var(--rr-muted); flex: none; }
.post-preview dd { margin: 0; text-align: end; font-weight: 500; }
.proof-copy:not(:empty) { padding: 14px; margin-top: 10px; border-radius: var(--rr-radius-m); background: var(--rr-subtle); white-space: pre-wrap; line-height: 1.6; max-height: 16rem; overflow: auto; }
.proof-copy strong { font-size: .9375rem; color: var(--rr-heading); }
.proof-copy p { margin: 6px 0 0; }
.proof-files { margin-top: 14px; color: var(--rr-muted); }
.proof-files ul { list-style: none; padding: 0; margin-top: 4px; max-height: 8rem; overflow: auto; }
.proof-files li { padding-top: 4px; font-size: .8125rem; }
@container (max-width: 760px) {
  .post-columns { grid-template-columns: minmax(0, 1fr); gap: 18px; }
  .post-preview { padding: 14px; }
  .actions { gap: 6px; }
  .actions .v-btn { padding-inline: 10px; }
}
@container (max-width: 580px) {
  .grid, .form { grid-template-columns: minmax(0, 1fr); }
}
</style>
