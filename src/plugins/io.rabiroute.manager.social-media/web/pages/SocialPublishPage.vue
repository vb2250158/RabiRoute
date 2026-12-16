<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";

/**
 * One page for every platform the publishing tool actually serves.
 *
 * The Manager owns the CLI, the saved login session and the browser lifetime; this page only
 * shows capability facts, starts sign-in, checks a session and submits one item. Nothing here
 * claims a platform feature the CLI does not implement.
 */
type Platform = { id: string; title: string; notes: string; risk: string; kinds: string[] };
type MessageEndpoint = { accountType: string; transport: string; routes: number; connectedRoutes: number; authenticatedRoutes: number };
type Capability = { id: string; title: string; messageEndpoints?: MessageEndpoint[];
  publishing: { kinds: string[]; toolAvailable: boolean; loginAvailable?: boolean; loginMethod?: string; officialKinds?: string[];
    /** Fields each kind accepts on this platform, from the Manager's own capability catalog. */
    fields?: Record<string, string[]> } };
type LoginState = { state: string; qrCodeDataUrl?: string; scanned?: boolean; hint?: string; message?: string;
  channelId?: string; verifying?: boolean; reusedWindow?: boolean };

const { t } = useI18n();
const loading = ref(true);
const error = ref("");
const installed = ref(false);
const route = useRoute();
const platforms = ref<Platform[]>([]);
const capabilities = ref<Capability[]>([]);

const selected = ref("");
const account = ref("");
const checkResult = ref<{ valid: boolean; output: string; channelId?: string }>();
const checking = ref(false);
const loginView = ref<LoginState>();
const loggingIn = ref(false);

const emptyPost = () => ({ kind: "video", title: "", file: "", desc: "", tid: "", images: "", contentFile: "", tags: "", note: "" });
const publish = ref(emptyPost());
const publishing = ref(false);
const publishResult = ref<{ ok: boolean; text: string }>();

const current = computed(() => platforms.value.find(item => item.id === selected.value));
const capability = computed(() => capabilities.value.find(item => item.id === selected.value));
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
const officialKinds = computed(() => capability.value?.publishing.officialKinds ?? []);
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
// The form starts on `video`, but WeChat and Xueqiu only publish articles and X only notes.
// Without this, switching platform leaves a kind the selected platform does not accept.
watch([selected, kinds], () => {
  const available = kinds.value;
  if (available.length && !available.includes(publish.value.kind)) publish.value.kind = available[0];
});
const supportsPersonal = (value: unknown) => value === "douyin" || value === "xiaohongshu";
const supportsAlias = (value: unknown) => supportsPersonal(value) || value === "youtube";
const validAlias = (value: unknown): value is string =>
  typeof value === "string" && /^[a-zA-Z0-9\p{Script=Han}][a-zA-Z0-9\p{Script=Han}_-]{0,63}$/u.test(value);
const personal = computed(() => supportsPersonal(selected.value));
const studio = computed(() => selected.value === "youtube" && capability.value?.publishing.loginMethod === "chrome-profile");
const validAccount = computed(() => supportsAlias(selected.value) ? validAlias(account.value) : !!account.value.trim());
const toolAvailable = computed(() => !!current.value && !loading.value && (capability.value?.publishing.toolAvailable ?? installed.value));
const canAct = computed(() => toolAvailable.value && validAccount.value && !publishing.value && !loggingIn.value && !checking.value);
const endpoints = computed(() => personal.value ? capability.value?.messageEndpoints ?? [] : []);
let stopStream: (() => void) | undefined;
let targetRevision = 0;

function clearTarget() {
  targetRevision++;
  closeStream();
  error.value = "";
  loginView.value = checkResult.value = publishResult.value = undefined;
  loggingIn.value = checking.value = false;
  publish.value = emptyPost();
  if (kinds.value.length) publish.value.kind = kinds.value[0];
}
watch(selected, () => { account.value = ""; }, { flush: "sync" });
watch([selected, account], clearTarget, { flush: "sync" });
onScopeDispose(clearTarget);

// Reject malformed or repeated query values as a pair. Never attach a URL alias to the default platform.
function openTarget() {
  if (!platforms.value.length) return;
  const { platform, account: alias } = route.query;
  if (platform === undefined && alias === undefined) {
    selected.value = platforms.value[0].id;
    account.value = "";
    return;
  }
  if (typeof platform !== "string" || !supportsAlias(platform) || !platforms.value.some(p => p.id === platform)
      || (alias !== undefined && !validAlias(alias))) {
    selected.value = account.value = "";
    error.value = t("投稿链接中的平台或账号别名无效，请重新选择。");
    return;
  }
  selected.value = platform;
  account.value = alias ?? "";
}
watch([() => route.query.platform, () => route.query.account], openTarget);

async function request(path: string, init?: RequestInit) {
  const response = await fetch(path, { redirect: "error", ...init });
  const body = await response.json().catch(() => null);
  if (!response.ok || body?.code !== 0) throw new Error(body?.error || t("请求未完成。"));
  return body;
}

async function load() {
  const first = !platforms.value.length;
  loading.value = true;
  error.value = "";
  try {
    const [status, caps] = await Promise.all([
      request("/api/social-media/status"), request("/api/social-media/capabilities")
    ]);
    installed.value = status.installed;
    platforms.value = status.platforms;
    capabilities.value = caps.platforms;
    if (first) openTarget();
  } catch (problem) {
    error.value = problem instanceof Error ? problem.message : t("无法读取社媒发布能力。");
  } finally { loading.value = false; }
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
      if (supportsAlias(selected.value) && (status.platform !== selected.value || status.account !== account.value)) {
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
  if (!canAct.value || capability.value?.publishing.loginAvailable === false) return;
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
      body: JSON.stringify({ platform: selected.value, account: account.value.trim() }), signal: control.signal });
    if (control.signal.aborted) return;
    const session = body.data ?? body;
    loginView.value = { state: session.state ?? "waiting", qrCodeDataUrl: qrImage(session),
      reusedWindow: session.reusedWindow === true, verifying: session.verifying === true, hint: session.message || "" };
    await pollLogin(session.sessionId ?? `${selected.value}:${account.value.trim()}`, control.signal);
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
    if (supportsAlias(selected.value) && (result.platform !== selected.value || result.account !== account.value)) {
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
  try {
    const body: Record<string, unknown> = {
      platform: selected.value, kind: publish.value.kind, account: account.value.trim(), title: publish.value.title
    };
    for (const key of ["file", "desc", "tid", "contentFile", "note"] as const) {
      // Only send a field when this platform + kind accepts it; the Manager refuses anything else.
      if (takes(key) && publish.value[key].trim()) body[key] = publish.value[key].trim();
    }
    const images = publish.value.images.split("\n").map(item => item.trim()).filter(Boolean);
    if (takes("images") && images.length) body.images = images;
    const tags = publish.value.tags.split(",").map(item => item.trim()).filter(Boolean);
    if (takes("tags") && tags.length) body.tags = tags;
    const result = await request("/api/social-media/publish", { method: "POST",
      headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (revision === targetRevision) publishResult.value = { ok: true, text: result.output || t("已提交。") };
  } catch (problem) {
    const message = problem instanceof Error ? problem.message : t("投稿未完成。");
    if (revision === targetRevision) publishResult.value = { ok: false, text: message };
  } finally { publishing.value = false; }
}

onMounted(load);
</script>

<template>
  <div class="social-publish">
    <header class="head">
      <div>
        <h1>{{ t("社媒投稿") }}</h1>
        <p v-if="!loading && current && selected !== 'x' && selected !== 'bilibili'" class="text-body-2 text-medium-emphasis">
          {{ installed ? t("发布工具已安装，登录态与浏览器由 Rabi 管理。")
            : t("发布工具未安装，先安装后才能投稿。") }}
        </p>
      </div>
      <v-btn variant="text" :loading="loading" @click="load">{{ t("刷新") }}</v-btn>
    </header>

    <v-alert v-if="error" type="error" variant="tonal" density="compact" class="mb-3">{{ error }}</v-alert>
    <v-alert v-if="!installed && !loading && current && selected !== 'x' && selected !== 'bilibili'" type="warning" variant="tonal" density="compact" class="mb-3">
      {{ t("未找到发布工具。安装后刷新本页即可投稿。") }}
    </v-alert>

    <div class="grid">
      <v-autocomplete v-model="selected" :disabled="publishing" :items="platforms.map(p => ({ title: p.title, value: p.id }))"
        :label="t('平台')" density="compact" hide-details :loading="loading" />

      <v-text-field v-model="account" :label="t('账号别名')" density="compact" :disabled="!current || publishing"
        :error-messages="supportsAlias(selected) && account && !validAccount ? t('别名限 1–64 位汉字、英文字母或数字，第二位起可用下划线和连字符。') : undefined"
        :hint="studio ? t('每个别名使用独立的 Chrome 资料。') : t('该工具按账号别名保存登录态。')" persistent-hint />

      <div class="actions">
        <v-btn color="primary" variant="tonal" :loading="loggingIn" :disabled="!canAct || capability?.publishing.loginAvailable === false"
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

    <div v-if="personal" class="my-3 text-body-2">
      <p>{{ t("个人号私信通过桥接接入。投稿使用 sau 的独立登录态，请先核对账号别名。") }}</p>
      <p v-if="installed && capability?.publishing.loginAvailable === false" class="text-warning">
        {{ t("未找到投稿登录所需的 Python 或配置文件，请检查 sau 组件。") }}
      </p>
      <div v-for="endpoint in endpoints" :key="endpoint.accountType" class="text-medium-emphasis">
        {{ endpoint.accountType === 'personal' ? t('个人号私信桥接') : endpoint.accountType === 'enterprise' ? t('企业号私信') : t('小程序客服') }}
        · {{ t('已配置') }} {{ endpoint.routes }} · {{ t('已连接') }} {{ endpoint.connectedRoutes }}
      </div>
    </div>

    <div v-if="current" class="facts text-body-2">
      <span>{{ t("支持") }}：{{ kinds.join(" / ") || t("无") }}</span>
      <span v-if="officialKinds.length">{{ t("另有官方形态") }}：{{ officialKinds.join(" / ") }}</span>
      <span>{{ t("风险") }}：{{ current.risk }}</span>
      <span>{{ current.notes }}</span>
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

    <v-divider class="my-4" />

    <h2 class="text-subtitle-1 mb-2">{{ t("投稿一个作品") }}</h2>
    <div class="form">
      <v-autocomplete v-model="publish.kind" :items="kinds" :label="t('形态')" density="compact" hide-details />
      <v-text-field v-model="publish.title" :label="titleLabel" density="compact" hide-details />
      <v-text-field v-model="publish.file" :label="t('视频文件路径')" density="compact" hide-details
        :disabled="publish.kind !== 'video' || !takes('file')" />
      <v-textarea v-if="publish.kind === 'note' && takes('note') && personal" v-model="publish.note" :label="t('图文正文')" density="compact" hide-details rows="2" />
      <v-textarea v-model="publish.images" rows="2" :label="isX ? t('媒体文件路径（每行一个，最多 4 个）') : t('图片路径（每行一个）')"
        density="compact" hide-details :disabled="publish.kind !== 'note' || !takes('images')" />
      <v-text-field v-model="publish.contentFile" :label="t('文章内容文件')" density="compact" hide-details
        :disabled="publish.kind !== 'article' || !takes('contentFile')" />
      <v-text-field v-model="publish.desc" :label="t('简介（B站必填）')" density="compact" hide-details
        :disabled="!takes('desc')" />
      <v-text-field v-model="publish.tid" :label="t('分区 ID（B站必填）')" density="compact" hide-details
        :disabled="!takes('tid')" />
      <v-text-field v-model="publish.tags" :label="t('标签（逗号分隔）')" density="compact" hide-details
        :disabled="!takes('tags')" />
      <v-btn color="primary" :loading="publishing" :disabled="!canAct" @click="submit">{{ t("提交投稿") }}</v-btn>
    </div>
    <v-alert v-if="publishResult" :type="publishResult.ok ? 'success' : 'error'" variant="tonal" density="compact" class="mt-3">
      {{ publishResult.text }}
    </v-alert>
  </div>
</template>

<style scoped>
.social-publish { max-width: 940px; margin: 0 auto; padding: 16px; }
.head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; margin-bottom: 12px; }
.grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; align-items: start; }
.actions { display: flex; flex-wrap: wrap; gap: 8px; }
.facts { display: flex; flex-wrap: wrap; gap: 12px; margin: 12px 0; color: rgba(var(--v-theme-on-surface), 0.7); }
.login { display: grid; justify-items: center; gap: 8px; margin: 12px 0; }
.login img { border-radius: 8px; background: #fff; }
.channel { overflow-wrap: anywhere; }
.form { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; align-items: start; }
</style>
