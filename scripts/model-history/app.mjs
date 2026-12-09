const byId = id => document.getElementById(id);
const storageKey = "rabiroute.model-history.connection.v1";
const urlInput = byId("url");
const keyInput = byId("key");
const viewer = byId("viewer");
const statuses = {
  queued: "排队中", running: "运行中", succeeded: "成功", failed: "失败",
  cancelled: "已取消", interrupted: "已中断", uncertain: "结果待核实",
};
const pages = {
  active: { list: byId("queue"), empty: byId("queue-empty"), more: byId("queue-more") },
  finished: { list: byId("history"), empty: byId("history-empty"), more: byId("history-more") },
};
const timestamp = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "medium" });
const mediaId = /^[a-f0-9-]{36}$/;
const chunkSize = 8 * 1024 * 1024;
let session;
let recording;

function savedConnection() {
  try { return JSON.parse(localStorage.getItem(storageKey)); } catch { return null; }
}

function persist(value) {
  try {
    if (value) localStorage.setItem(storageKey, JSON.stringify(value));
    else localStorage.removeItem(storageKey);
    byId("forget").hidden = !value;
  } catch {
    return false;
  }
  return true;
}

function endpoint(value) {
  let parsed;
  try { parsed = new URL(value); } catch { throw new Error("请输入完整的 API 访问 URL。"); }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error("请填写 API 根地址，去掉登录信息或查询参数。");
  const path = parsed.pathname.replace(/\/+$/, "");
  const publicRelay = /^\/api\/rabilink\/model-api\/[a-z0-9-]{16,80}$/i.test(path);
  if (!publicRelay && path !== "/api/model-inference/v1") throw new Error("请粘贴「API 管理」里的模型 API 访问地址。");
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && parsed.origin === location.origin)) {
    throw new Error("请从「API 管理」复制 HTTPS 广域网中转地址。");
  }
  return parsed.origin + path;
}

async function request(connection, route, signal, extra = {}) {
  let result;
  try {
    result = await fetch(connection.url + route, {
      headers: { Authorization: "Bearer " + connection.key, ...extra },
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(35000)]),
    });
  } catch (error) {
    signal.throwIfAborted();
    if (error.name === "TimeoutError") throw new Error("请求超时，请稍后重试。");
    throw new Error("无法连接模型 API，请检查访问地址和网络。");
  }
  if (result.ok) return result;
  const error = {
    400: "模型机可能还未更新生成记录接口，请核对访问地址和版本。",
    401: "API Key 无效或已过期。",
    403: "API Key 已失效或没有权限。",
    404: "未找到记录或作品文件。",
    429: "模型 API 暂时繁忙，请稍后重试。",
    503: "目标模型机暂时离线或无法响应。",
  }[result.status] || "模型 API 请求失败（" + result.status + "）。";
  await result.body?.cancel();
  throw new Error(error);
}

async function fetchPage(connection, status, cursor = "", limit = 24) {
  const query = new URLSearchParams({ view: "jobs", status, limit: String(limit) });
  if (cursor) query.set("cursor", cursor);
  const response = await request(connection, "/models?" + query, connection.controller.signal);
  const page = await response.json().catch(() => null);
  if (!Array.isArray(page?.jobs)) throw new Error("目标模型机尚未提供生成记录接口。");
  return page;
}

function showStatus(element, message = "") {
  element.textContent = message;
  element.hidden = !message;
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function stateLabel(job) {
  return element("span", Object.hasOwn(statuses, job.status) ? statuses[job.status] : "未知状态",
    "status" + (Object.hasOwn(statuses, job.status) ? " " + job.status : ""));
}

function dateLabel(value) {
  const date = new Date(value);
  const time = element("time", Number.isFinite(date.valueOf()) ? timestamp.format(date) : "");
  if (time.textContent) time.dateTime = date.toISOString();
  return time;
}

function contentRoute(job) {
  if (!job.content || !mediaId.test(job.id) || !["video", "image"].includes(job.kind)) return null;
  return "/" + job.kind + "s/" + job.id + "/content";
}

function queuedRow(job) {
  const row = element("li");
  row.append(stateLabel(job), element("strong", job.model));
  if (job.status === "running" && job.progressStage) {
    const count = Number.isFinite(job.progressValue) && job.progressMax > 0
      ? " · " + job.progressValue + " / " + job.progressMax : "";
    row.append(element("span", job.progressStage + count, "stage"));
  }
  row.append(dateLabel(job.createdAt));
  return row;
}

function historyCard(connection, job) {
  const row = element("li");
  const info = element("div", "", "card-info");
  const meta = element("div", "", "card-meta");
  meta.append(stateLabel(job), dateLabel(job.createdAt));
  info.append(element("strong", job.model), meta);
  const route = contentRoute(job);
  if (route) {
    const video = job.kind === "video";
    const preview = element("button", "", "preview");
    preview.type = "button";
    preview.setAttribute("aria-label", video ? "播放视频" : "预览图片");
    preview.append(element("span", video ? "▶" : "预览", "preview-icon"));
    preview.addEventListener("click", () => openMedia(connection, job));
    addThumbnail(connection, job, preview);
    const download = element("button", "下载", "download");
    download.type = "button";
    download.addEventListener("click", () => downloadMedia(connection, job, download));
    row.append(preview);
    info.append(download);
  } else if (job.status === "succeeded") {
    info.append(element("span", "作品文件已清理", "stage"));
  }
  row.append(info);
  return row;
}

function renderPage(connection, status, page, append = false) {
  const { list, empty, more } = pages[status];
  const state = connection[status];
  const incoming = [];
  if (!append && status === "active") {
    state.jobs = new Map();
    list.replaceChildren();
  }
  for (const job of page.jobs) {
    if (!mediaId.test(job?.id) || typeof job.model !== "string" || state.jobs.has(job.id)) continue;
    const node = status === "active" ? queuedRow(job) : historyCard(connection, job);
    state.jobs.set(job.id, node);
    incoming.push(node);
  }
  if (status === "finished" && !append) list.prepend(...incoming);
  else list.append(...incoming);
  if (append || !state.loadedMore || status === "active") state.cursor = page.nextCursor;
  state.loadedMore = status === "active" ? append : append || state.loadedMore;
  empty.hidden = state.jobs.size > 0;
  more.hidden = !state.cursor;
  if (status === "active") byId("counts").textContent = "排队 " + page.queued + " · 运行 " + page.running;
}

async function refresh(connection, first = false) {
  if (connection.refreshing) return;
  if (!first && (connection.active.loading || connection.finished.loading)) return;
  connection.refreshing = true;
  byId("refresh").disabled = true;
  try {
    const queueLimit = Math.min(100, Math.max(24, connection.active.jobs.size));
    const results = await Promise.allSettled([fetchPage(connection, "active", "", queueLimit), fetchPage(connection, "finished")]);
    if (session !== connection) return;
    if (first && results.some(result => result.status === "rejected")) throw results.find(result => result.status === "rejected").reason;
    for (const [index, status] of ["active", "finished"].entries()) {
      const result = results[index];
      if (result.status === "fulfilled") renderPage(connection, status, result.value);
    }
    const failure = results.find(result => result.status === "rejected");
    showStatus(byId("refresh-error"), failure?.reason?.message);
  } finally {
    connection.refreshing = false;
    if (session === connection) byId("refresh").disabled = false;
  }
}

async function nextPage(status) {
  const connection = session;
  const state = connection?.[status];
  if (!state?.cursor || state.loading || connection.refreshing) return;
  state.loading = true;
  pages[status].more.disabled = true;
  try {
    const page = await fetchPage(connection, status, state.cursor);
    if (session === connection) renderPage(connection, status, page, true);
  } catch (error) {
    if (session === connection) showStatus(byId("refresh-error"), error.message);
  } finally {
    state.loading = false;
    if (session === connection) pages[status].more.disabled = false;
  }
}

function disconnect() {
  session?.controller.abort();
  for (const url of session?.thumbnails ?? []) URL.revokeObjectURL(url);
  session = undefined;
  if (viewer.open) viewer.close();
  releaseMedia();
  byId("records").hidden = true;
  byId("connected").textContent = "";
  byId("connection").open = true;
  for (const page of Object.values(pages)) {
    page.list.replaceChildren();
    page.more.disabled = false;
  }
}

async function connect() {
  showStatus(byId("connection-error"));
  let url;
  const key = keyInput.value.trim();
  try {
    url = endpoint(urlInput.value.trim());
    if (!/^rrm_[a-f0-9]{32}\.[a-f0-9]{64}$/i.test(key)) throw new Error("请输入完整的 Rabi 模型 API Key。");
  } catch (error) {
    showStatus(byId("connection-error"), error.message);
    return;
  }
  disconnect();
  const pageState = () => ({ jobs: new Map(), cursor: null });
  const connection = { url, key, controller: new AbortController(), active: pageState(), finished: pageState(), thumbnails: new Set() };
  session = connection;
  byId("connected").textContent = "连接中…";
  try {
    await refresh(connection, true);
    if (session !== connection) return;
    const stored = persist({ url, key });
    byId("connection").open = !stored;
    byId("connected").textContent = "已连接 · " + new URL(url).host;
    showStatus(byId("connection-error"), stored ? "" : "浏览器拒绝了本地存储，本次连接仍可使用。");
    byId("records").hidden = false;
  } catch (error) {
    if (session !== connection) return;
    disconnect();
    showStatus(byId("connection-error"), error.message);
  }
}

function mediaType(job, response) {
  const type = response.headers.get("content-type")?.split(";")[0];
  const allowed = job.kind === "video" ? ["video/mp4", "video/webm"] : ["image/png", "image/jpeg", "image/webp", "image/gif"];
  if (!allowed.includes(type)) throw new Error("无法在网页内打开此作品格式。");
  return type;
}

async function fetchMedia(connection, job, signal, progress) {
  const route = contentRoute(job);
  const parts = [];
  let received = 0;
  let total;
  let type;
  do {
    const response = await request(connection, route, signal, { Range: "bytes=" + received + "-" + (received + chunkSize - 1) });
    type ??= mediaType(job, response);
    if (response.status === 200 && received === 0) return new Blob([await response.blob()], { type });
    const span = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get("content-range") || "");
    if (response.status !== 206 || !span || Number(span[1]) !== received || (total != null && total !== Number(span[3]))) {
      await response.body?.cancel();
      throw new Error("作品文件的分段响应无效，请重试。");
    }
    total = Number(span[3]);
    const part = await response.blob();
    if (!Number.isSafeInteger(total) || total <= received || Number(span[2]) >= total ||
        !part.size || received + part.size !== Number(span[2]) + 1) throw new Error("作品文件未完整返回，请重试。");
    parts.push(part);
    received += part.size;
    progress?.(Math.round(received / total * 100));
  } while (received < total);
  return new Blob(parts, { type });
}

function downloadBlob(blob, job) {
  const extensions = { "video/webm": "webm", "video/mp4": "mp4", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" };
  const link = element("a");
  link.href = URL.createObjectURL(blob);
  link.download = "rabi-" + job.id + "." + (extensions[blob.type] || "png");
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

async function downloadMedia(connection, job, button) {
  button.disabled = true;
  button.textContent = "下载中…";
  try {
    const signal = connection.controller.signal;
    const blob = await fetchMedia(connection, job, signal, value => { button.textContent = "下载 " + value + "%"; });
    signal.throwIfAborted();
    downloadBlob(blob, job);
  } catch (error) {
    if (session === connection) showStatus(byId("refresh-error"), error.message);
  } finally {
    button.textContent = "下载";
    button.disabled = false;
  }
}

function releaseMedia() {
  recording?.controller.abort();
  byId("media").replaceChildren();
  if (recording?.url) URL.revokeObjectURL(recording.url);
  recording = undefined;
}

async function openMedia(connection, job) {
  releaseMedia();
  const playback = { controller: new AbortController() };
  const signal = AbortSignal.any([playback.controller.signal, connection.controller.signal]);
  recording = playback;
  byId("media-title").textContent = job.model;
  byId("save").disabled = true;
  showStatus(byId("media-status"), "加载作品…");
  if (!viewer.open) viewer.showModal();
  try {
    const blob = await fetchMedia(connection, job, signal, value => showStatus(byId("media-status"), "加载作品 " + value + "%"));
    signal.throwIfAborted();
    playback.url = URL.createObjectURL(blob);
    playback.blob = blob;
    playback.job = job;
    const media = element(job.kind === "video" ? "video" : "img");
    if (job.kind === "video") {
      media.controls = true;
      media.playsInline = true;
    } else media.alt = job.model;
    media.addEventListener("error", () => showStatus(byId("media-status"), "浏览器无法预览此文件，可以下载原文件。"));
    media.src = playback.url;
    byId("media").append(media);
    byId("save").disabled = false;
    showStatus(byId("media-status"));
    if (job.kind === "video") void media.play().catch(() => {});
  } catch (error) {
    if (!signal.aborted) showStatus(byId("media-status"), error.message);
  }
}

const thumbnailQueue = [];
let thumbnailLoads = 0;
const thumbnailInputs = new WeakMap();
const observer = new IntersectionObserver(entries => {
  for (const { target, isIntersecting } of entries) {
    if (!isIntersecting) continue;
    observer.unobserve(target);
    thumbnailQueue.push(target);
  }
  loadThumbnails();
}, { rootMargin: "40px" });

function addThumbnail(connection, job, preview) {
  thumbnailInputs.set(preview, { connection, job });
  observer.observe(preview);
}

function loadThumbnails() {
  while (thumbnailLoads < 2 && thumbnailQueue.length) {
    const target = thumbnailQueue.shift();
    if (!target.isConnected) continue;
    thumbnailLoads++;
    void thumbnail(target).catch(() => {}).finally(() => { thumbnailLoads--; loadThumbnails(); });
  }
}

async function thumbnail(target) {
  const { connection, job } = thumbnailInputs.get(target);
  const signal = connection.controller.signal;
  const cap = job.kind === "video" ? 768 * 1024 : 2 * 1024 * 1024;
  const response = await request(connection, contentRoute(job), signal, { Range: "bytes=0-" + (cap - 1) });
  const span = /^bytes 0-(\d+)\/(\d+)$/.exec(response.headers.get("content-range") || "");
  if ((!span && response.status === 206) || Number(span?.[1]) >= cap ||
      (response.status === 200 && !(Number(response.headers.get("content-length")) > 0 && Number(response.headers.get("content-length")) <= cap)) ||
      (job.kind === "image" && span && Number(span[1]) + 1 !== Number(span[2]))) {
    await response.body?.cancel();
    return;
  }
  const type = mediaType(job, response);
  const source = URL.createObjectURL(new Blob([await response.blob()], { type }));
  if (job.kind === "image") {
    setThumbnail(target, connection, source);
    return;
  }
  const video = element("video");
  video.muted = true;
  video.preload = "auto";
  try {
    const ready = AbortSignal.any([signal, AbortSignal.timeout(2500)]);
    await new Promise((resolve, reject) => {
      video.addEventListener("loadeddata", resolve, { once: true, signal: ready });
      video.addEventListener("error", reject, { once: true, signal: ready });
      ready.addEventListener("abort", reject, { once: true });
      video.src = source;
    });
    const canvas = element("canvas");
    canvas.width = 320;
    canvas.height = Math.max(1, Math.round(320 * video.videoHeight / video.videoWidth));
    canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
    const frame = await new Promise(resolve => canvas.toBlob(resolve, "image/webp", .75));
    if (frame) setThumbnail(target, connection, URL.createObjectURL(frame));
  } finally {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(source);
  }
}

function setThumbnail(target, connection, url) {
  if (connection.controller.signal.aborted || !target.isConnected) {
    URL.revokeObjectURL(url);
    return;
  }
  connection.thumbnails.add(url);
  const image = element("img");
  image.alt = "";
  image.src = url;
  target.prepend(image);
}

byId("connect").addEventListener("submit", event => { event.preventDefault(); void connect(); });
byId("forget").addEventListener("click", () => {
  disconnect();
  const cleared = persist(null);
  showStatus(byId("connection-error"), cleared ? "" : "浏览器未能清除存档。");
  keyInput.value = "";
  urlInput.value = "";
});
byId("refresh").addEventListener("click", () => { if (session) void refresh(session); });
pages.active.more.addEventListener("click", () => { void nextPage("active"); });
pages.finished.more.addEventListener("click", () => { void nextPage("finished"); });
byId("close").addEventListener("click", () => viewer.close());
viewer.addEventListener("close", () => { if (!viewer.open) releaseMedia(); });
byId("save").addEventListener("click", () => { if (recording?.blob) downloadBlob(recording.blob, recording.job); });
setInterval(() => {
  if (session && !byId("records").hidden && !document.hidden) void refresh(session);
}, 12000);

const previous = savedConnection();
if (typeof previous?.url === "string" && typeof previous?.key === "string") {
  urlInput.value = previous.url;
  keyInput.value = previous.key;
  byId("forget").hidden = false;
  void connect();
}
