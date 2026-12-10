import { languages, translations } from "./i18n.js";
import { setupHeroMotion } from "./hero-motion.js";
import adaptersZh from "./media/webgui-adapters-zh.png";
import adaptersEn from "./media/webgui-adapters-en.png";
import devicesZh from "./media/readme-devices-zh.png";
import devicesEn from "./media/readme-devices.png";
import devicesJa from "./media/readme-devices-ja.png";
import workbench from "./media/guide-workbench.png";

// 品牌素材：路径与来源登记见 site/media/brands/SOURCES.md。
import aiderLogo from "../src/plugins/io.rabiroute.agent.aider/web/assets/aider.svg";
import ampLogo from "../src/plugins/io.rabiroute.agent.amp/web/assets/amp.svg";
import antigravityLogo from "../src/plugins/io.rabiroute.agent.antigravity/web/assets/antigravity.png";
import astrbotLogo from "../src/plugins/io.rabiroute.agent.astrbot/web/assets/astrbot.svg";
import claudeCodeLogo from "../src/plugins/io.rabiroute.agent.claude-code/web/assets/claude-code.svg";
import clineLogo from "../src/plugins/io.rabiroute.agent.cline/web/assets/cline.svg";
import codebuddyLogo from "../src/plugins/io.rabiroute.agent.codebuddy/web/assets/codebuddy.svg";
import codexLogo from "../src/plugins/io.rabiroute.agent.codex/web/assets/codex.png";
import copilotCliLogo from "../src/plugins/io.rabiroute.agent.copilot-cli/web/assets/copilot.svg";
import crushLogo from "../src/plugins/io.rabiroute.agent.crush/web/assets/crush.svg";
import cursorCliLogo from "./media/brands/cursor.svg";
import deviceAgentLogo from "./media/brands/device-agent.png";
import dshLogo from "./media/brands/dsh.png";
import geminiCliLogo from "./media/brands/gemini-cli.png";
import gooseLogo from "../src/plugins/io.rabiroute.agent.goose/web/assets/goose.svg";
import grokBotLogo from "../src/plugins/io.rabiroute.agent.grok-bot/web/assets/grok.jpg";
import iflowLogo from "../src/plugins/io.rabiroute.agent.iflow/web/assets/iflow.svg";
import kiloCodeLogo from "../src/plugins/io.rabiroute.agent.kilo-code/web/assets/kilo-code.svg";
import kimiCliLogo from "../src/plugins/io.rabiroute.agent.kimi-cli/web/assets/kimi-cli.svg";
import kiroLogo from "../src/plugins/io.rabiroute.agent.kiro/web/assets/kiro.svg";
import marvisLogo from "./media/brands/marvis.png";
import openclawLogo from "../src/plugins/io.rabiroute.agent.openclaw/web/assets/openclaw.svg";
import openCodeLogo from "./media/brands/opencode.svg";
import openhandsLogo from "../src/plugins/io.rabiroute.agent.openhands/web/assets/openhands.svg";
import qoderLogo from "../src/plugins/io.rabiroute.agent.qoder/web/assets/qoder.svg";
import qwenCodeLogo from "../src/plugins/io.rabiroute.agent.qwen-code/web/assets/qwen-code.svg";
import rooCodeLogo from "../src/plugins/io.rabiroute.agent.roo-code/web/assets/roo-code.svg";
import traeLogo from "../src/plugins/io.rabiroute.agent.trae/web/assets/trae.svg";
import warpLogo from "../src/plugins/io.rabiroute.agent.warp/web/assets/warp.svg";
import windsurfLogo from "../src/plugins/io.rabiroute.agent.windsurf/web/assets/windsurf.svg";
import workBuddyLogo from "../src/plugins/io.rabiroute.agent.workbuddy/web/assets/workbuddy.png";
import zedLogo from "../src/plugins/io.rabiroute.agent.zed/web/assets/zed.svg";

const brandLogos = {
  aider: aiderLogo,
  amp: ampLogo,
  antigravity: antigravityLogo,
  'antigravity-cli': antigravityLogo,
  astrbot: astrbotLogo,
  'claude-code': claudeCodeLogo,
  cline: clineLogo,
  codebuddy: codebuddyLogo,
  codex: codexLogo,
  'copilot-cli': copilotCliLogo,
  crush: crushLogo,
  'cursor-cli': cursorCliLogo,
  'device-agent': deviceAgentLogo,
  dsh: dshLogo,
  'gemini-cli': geminiCliLogo,
  goose: gooseLogo,
  'grok-bot': grokBotLogo,
  iflow: iflowLogo,
  'kilo-code': kiloCodeLogo,
  'kimi-cli': kimiCliLogo,
  kiro: kiroLogo,
  marvis: marvisLogo,
  openclaw: openclawLogo,
  opencode: openCodeLogo,
  openhands: openhandsLogo,
  qoder: qoderLogo,
  'qwen-code': qwenCodeLogo,
  'roo-code': rooCodeLogo,
  trae: traeLogo,
  warp: warpLogo,
  windsurf: windsurfLogo,
  workbuddy: workBuddyLogo,
  zed: zedLogo,
};


// 发布数据单独加载：读取失败时页面其余部分（语言切换、演示、下载）仍然可用。
let agentData = null;
let agentDataState = "loading";

const repository = "vb2250158/RabiRoute";

// 截图按界面语言切换；没有对应语言版本的素材回退到英文版。
const screenshots = {
  adapters: { zh: adaptersZh, en: adaptersEn },
  devices: { zh: devicesZh, en: devicesEn, ja: devicesJa },
  workbench: { zh: workbench, en: workbench },
};

let currentLanguage = "zh";
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

function translate(key, values = {}) {
  const entry = translations[key];
  if (!entry) return key;
  return entry[languages[currentLanguage].index].replace(/\{(\w+)\}/g, (_, name) => String(values[name] ?? ""));
}

function browserLanguage() {
  for (const preference of navigator.languages?.length ? navigator.languages : [navigator.language]) {
    const base = preference?.toLowerCase().split("-")[0];
    if (Object.hasOwn(languages, base)) return base;
  }
  return "en";
}

function savedLanguage() {
  try {
    const saved = localStorage.getItem("rabiroute-lang");
    if (Object.hasOwn(languages, saved)) return saved;
  } catch {
    // 存储不可用时仍按浏览器偏好选择。
  }
  return browserLanguage();
}

// 发行版标签直接取自页面里已验证的下载链接，避免和下载入口显示不同版本。
function currentReleaseTag() {
  const href = document.querySelector('[data-asset="setup"]')?.getAttribute("href") ?? "";
  return href.match(/\/download\/(v\d+\.\d+\.\d+)\//)?.[1] ?? "";
}

function applyLanguage(language) {
  currentLanguage = language;
  const { index, tag } = languages[language];
  document.documentElement.lang = tag;
  document.documentElement.dataset.lang = language;
  document.title = translations.title[index];
  document.querySelector('meta[name="description"]').content = translations.description[index];

  for (const element of document.querySelectorAll("[data-copy]")) element.textContent = translate(element.dataset.copy);
  for (const element of document.querySelectorAll("[data-label]")) element.setAttribute("aria-label", translate(element.dataset.label));
  for (const image of document.querySelectorAll("[data-alt]")) image.alt = translate(image.dataset.alt);
  for (const element of document.querySelectorAll("[data-placeholder]")) element.placeholder = translate(element.dataset.placeholder);
  for (const link of document.querySelectorAll("[data-doc]")) {
    const suffix = language === "zh" ? "" : "_" + language;
    link.href = `https://github.com/${repository}/blob/main/${link.dataset.doc}${suffix}.md`;
  }
  for (const image of document.querySelectorAll("[data-shot]")) {
    const shot = screenshots[image.dataset.shot];
    if (shot) image.src = shot[language] ?? shot.en;
  }
  for (const link of document.querySelectorAll("[data-shot-link]")) {
    const shot = screenshots[link.dataset.shotLink];
    if (shot) link.href = shot[language] ?? shot.en;
  }
  for (const button of document.querySelectorAll("[data-language]")) {
    button.setAttribute("aria-pressed", String(button.dataset.language === language));
  }

  const tagLabel = document.querySelector("[data-release-tag]");
  if (tagLabel) tagLabel.textContent = translate("releaseTag", { tag: currentReleaseTag() });

  renderAgentSummary();
  renderAgentList();
  renderScenarioChrome();
}

/* ---------- 兼容列表 ---------- */

let activeFilter = "all";
let searchTerm = "";

function maturityLabel(maturity) {
  if (maturity === "verified") return translate("maturityVerified");
  if (maturity === "stub") return translate("maturityStub");
  return translate("maturityExperimental");
}

function sessionLabel(agent) {
  if (agent.maturity === "stub") return translate("sessionManual");
  return agent.resumesSessions ? translate("sessionResume") : translate("sessionNew");
}

function matchesFilter(agent) {
  if (activeFilter === "release") return agent.inRelease;
  if (activeFilter === "verified" || activeFilter === "experimental" || activeFilter === "stub") return agent.maturity === activeFilter;
  return true;
}

function matchesSearch(agent) {
  if (!searchTerm) return true;
  return `${agent.label} ${agent.type} ${agent.host ?? ""}`.toLowerCase().includes(searchTerm);
}

// 清单名称常带括号说明（如「DSH（DeepSeek Harness）」），徽章里拆成主名和补充说明。
function splitLabel(label) {
  const match = label.match(/^(.*?)[（(](.*)[)）]\s*$/);
  return match ? { name: match[1].trim() || label, note: match[2].trim() } : { name: label, note: "" };
}

function createAgentLogo(agent) {
  const src = brandLogos[agent.type];
  if (!src) return null;
  const image = new Image(24, 24);
  image.alt = "";
  image.className = "brand-icon";
  image.dataset.brand = agent.type;
  image.src = src;
  return image;
}

function renderAgentSummary() {
  const total = document.querySelector("[data-count='total']");
  const note = document.querySelector("[data-count-note]");
  const badges = document.querySelector("[data-badges]");
  const caption = document.querySelector("[data-count-caption]");
  if (!total || !note || !badges || !caption) return;

  if (agentDataState !== "ready" || !agentData) {
    caption.textContent = translate("agentsTitle");
    note.textContent = translate(agentDataState === "failed" ? "loadFailed" : "loading");
    return;
  }

  total.hidden = false;
  caption.textContent = translate("agentsCountTail");
  total.textContent = String(agentData.counts.total);
  const values = { tag: agentData.release.tag, release: agentData.counts.inRelease, pending: agentData.counts.mainOnly };
  note.textContent = agentData.counts.mainOnly > 0 ? translate("agentsNote", values) : translate("agentsNoteAll", values);

  badges.replaceChildren(
    ...agentData.agents
      .filter(agent => agent.featured)
      .map(agent => {
        const item = document.createElement("li");
        const logo = createAgentLogo(agent);
        if (logo) item.append(logo);
        const { name, note } = splitLabel(agent.label);
        const nameElement = document.createElement("span");
        nameElement.className = "badge-name";
        nameElement.textContent = name;
        item.append(nameElement);
        if (note) {
          const noteElement = document.createElement("span");
          noteElement.className = "badge-note";
          noteElement.textContent = note;
          item.append(noteElement);
        }
        return item;
      }),
  );
}

function renderAgentList() {
  const list = document.querySelector("[data-agent-list]");
  const empty = document.querySelector("[data-empty]");
  if (!list || !empty) return;

  const visible = (agentData?.agents ?? []).filter(agent => matchesFilter(agent) && matchesSearch(agent));
  empty.hidden = visible.length > 0;

  list.replaceChildren(
    ...visible.map(agent => {
      const row = document.createElement("li");
      row.className = "agent-row";

      const name = document.createElement("span");
      name.className = "name";
      const logo = createAgentLogo(agent);
      if (logo) name.append(logo);
      name.append(document.createTextNode(agent.label));

      const version = document.createElement("span");
      version.className = "version";
      version.textContent = `v${agent.version}`;

      const status = document.createElement("span");
      status.className = `status ${agent.maturity}`;
      const dot = document.createElement("span");
      dot.className = `dot ${agent.maturity}`;
      dot.setAttribute("aria-hidden", "true");
      status.append(dot, document.createTextNode(maturityLabel(agent.maturity)));

      const host = document.createElement("span");
      host.className = "cell host";
      host.textContent = agent.host ?? translate("noHost");

      const session = document.createElement("span");
      session.className = "cell session";
      session.textContent = sessionLabel(agent);

      const release = document.createElement("span");
      release.className = `release-flag ${agent.inRelease ? "in" : "pending"}`;
      release.textContent = agent.inRelease ? translate("releaseIn") : translate("releasePending");

      row.append(name, version, status, host, session, release);
      return row;
    }),
  );
}

function setupAgentList() {
  const toggle = document.querySelector("[data-toggle-list]");
  const panel = document.querySelector("#agent-list-panel");
  if (toggle && panel) {
    toggle.addEventListener("click", () => {
      const open = panel.hidden;
      panel.hidden = !open;
      toggle.setAttribute("aria-expanded", String(open));
      toggle.dataset.copy = open ? "hideFullList" : "viewFullList";
      toggle.textContent = translate(toggle.dataset.copy);
    });
  }

  for (const button of document.querySelectorAll("[data-filter]")) {
    button.addEventListener("click", () => {
      activeFilter = button.dataset.filter;
      for (const other of document.querySelectorAll("[data-filter]")) {
        other.setAttribute("aria-pressed", String(other === button));
      }
      renderAgentList();
    });
  }

  const search = document.querySelector("[data-search]");
  search?.addEventListener("input", () => {
    searchTerm = search.value.trim().toLowerCase();
    renderAgentList();
  });
}

/* ---------- 场景演示 ---------- */

const STEP_MS = 1700;
const REST_MS = 2600;
const scenarioStage = document.querySelector("[data-scenario-stage]");
const tabs = [...document.querySelectorAll("[data-scenario]")];
const panels = [...document.querySelectorAll("[data-panel]")];
const toggleButton = document.querySelector("[data-scenario-toggle]");
const toggleLabel = document.querySelector("[data-scenario-toggle-label]");
const replayButton = document.querySelector("[data-scenario-replay]");
const statusText = document.querySelector("[data-scenario-status]");

const scenario = {
  index: 0, step: 0, userPaused: false, hovering: false, focused: false, inView: false,
  manual: false, timer: null, remaining: STEP_MS, deadline: 0, resting: false,
};

function stepCount(index) {
  return panels[index]?.querySelectorAll(".steps li").length ?? 1;
}

function shouldRun() {
  return scenario.inView && !document.hidden && !reducedMotion.matches && !scenario.userPaused
    && (scenario.manual || (!scenario.hovering && !scenario.focused));
}

function renderScenarioChrome() {
  if (toggleLabel) toggleLabel.textContent = translate(scenario.userPaused ? "play" : "pause");
  if (toggleButton) toggleButton.setAttribute("aria-pressed", String(scenario.userPaused));
  for (const [position, tab] of tabs.entries()) {
    const selected = position === scenario.index;
    tab.setAttribute("aria-selected", String(selected));
    tab.tabIndex = selected ? 0 : -1;
  }
  for (const [position, panel] of panels.entries()) panel.hidden = position !== scenario.index;
  renderScenarioStatus();
}

function renderScenarioStatus() {
  const running = shouldRun();
  if (scenarioStage) scenarioStage.dataset.motion = running ? "playing" : "paused";
  if (!statusText) return;
  if (!running) {
    statusText.textContent = translate("paused");
    return;
  }
  const steps = stepCount(scenario.index);
  statusText.textContent = translate("scenarioStatus", {
    scene: scenario.index + 1,
    scenes: panels.length,
    step: Math.min(Math.max(scenario.step, 1), steps),
    steps,
  });
}

function renderScenarioStep() {
  const panel = panels[scenario.index];
  if (!panel) return;
  if (scenario.step <= 0) panel.removeAttribute("data-progress");
  else panel.dataset.progress = String(Math.min(scenario.step, stepCount(scenario.index)));
  renderScenarioStatus();
}

function syncScenarioPlayback() {
  if (shouldRun()) {
    if (scenario.timer === null) {
      scenario.deadline = performance.now() + scenario.remaining;
      scenario.timer = setTimeout(advanceScenario, scenario.remaining);
    }
  } else if (scenario.timer !== null) {
    scenario.remaining = Math.max(0, scenario.deadline - performance.now());
    clearTimeout(scenario.timer);
    scenario.timer = null;
  }
  renderScenarioStatus();
}

function schedule(delay) {
  clearTimeout(scenario.timer);
  scenario.timer = null;
  scenario.remaining = delay;
  syncScenarioPlayback();
}

function advanceScenario() {
  scenario.timer = null;
  if (!shouldRun()) { syncScenarioPlayback(); return; }
  const steps = stepCount(scenario.index);
  if (scenario.step < steps) {
    scenario.step += 1;
    scenario.resting = false;
    renderScenarioStep();
    schedule(STEP_MS);
    return;
  }
  if (!scenario.resting) {
    // 播完最后一步后停在完成态，再轮切到下一个场景。
    scenario.resting = true;
    schedule(REST_MS);
    return;
  }
  scenario.manual = false;
  selectScenario((scenario.index + 1) % panels.length);
}

function selectScenario(index, { manual = false, focus = false } = {}) {
  const changed = scenario.index !== index;
  scenario.index = index;
  scenario.step = 0;
  scenario.resting = false;
  if (manual) scenario.manual = true;
  renderScenarioChrome();
  renderScenarioStep();
  if (focus) tabs[index]?.focus();
  if (changed && scenario.inView && !document.hidden && !reducedMotion.matches) {
    panels[index]?.animate?.(
      [{ opacity: .62, transform: "translateY(5px)" }, { opacity: 1, transform: "translateY(0)" }],
      { duration: 210, easing: "ease-out" },
    );
  }
  schedule(STEP_MS);
}

function setUserPaused(paused) {
  scenario.userPaused = paused;
  scenario.manual = !paused;
  renderScenarioChrome();
  syncScenarioPlayback();
}

function setupScenarios() {
  if (!scenarioStage || panels.length === 0) return;

  for (const [position, tab] of tabs.entries()) {
    tab.addEventListener("click", () => selectScenario(position, { manual: true }));
    tab.addEventListener("keydown", event => {
      const delta = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
      if (delta === 0) return;
      event.preventDefault();
      const next = (position + delta + tabs.length) % tabs.length;
      selectScenario(next, { manual: true, focus: true });
    });
  }

  toggleButton?.addEventListener("click", () => setUserPaused(!scenario.userPaused));
  replayButton?.addEventListener("click", () => {
    scenario.userPaused = false;
    selectScenario(scenario.index, { manual: true });
  });

  scenarioStage.addEventListener("pointerenter", event => {
    if (event.pointerType !== "mouse") return;
    scenario.hovering = true;
    syncScenarioPlayback();
  });
  scenarioStage.addEventListener("pointerleave", event => {
    if (event.pointerType !== "mouse") return;
    scenario.hovering = false;
    syncScenarioPlayback();
  });
  scenarioStage.addEventListener("focusin", () => {
    scenario.focused = true;
    syncScenarioPlayback();
  });
  scenarioStage.addEventListener("focusout", event => {
    scenario.focused = scenarioStage.contains(event.relatedTarget);
    syncScenarioPlayback();
  });

  new IntersectionObserver(([entry]) => {
    if (entry.isIntersecting === scenario.inView) return;
    scenario.inView = entry.isIntersecting;
    syncScenarioPlayback();
  }).observe(scenarioStage);
  document.addEventListener("visibilitychange", syncScenarioPlayback);

  // 手机上左右滑动切换场景。
  let touchStartX = null;
  scenarioStage.addEventListener("touchstart", event => {
    touchStartX = event.changedTouches[0]?.clientX ?? null;
  }, { passive: true });
  scenarioStage.addEventListener("touchend", event => {
    if (touchStartX === null) return;
    const delta = (event.changedTouches[0]?.clientX ?? touchStartX) - touchStartX;
    touchStartX = null;
    if (Math.abs(delta) < 48) return;
    const next = (scenario.index + (delta < 0 ? 1 : -1) + panels.length) % panels.length;
    selectScenario(next, { manual: true });
  }, { passive: true });

  reducedMotion.addEventListener("change", () => {
    scenario.manual = false;
    scenario.step = 0;
    scenario.resting = false;
    renderScenarioStep();
    schedule(STEP_MS);
  });

  renderScenarioChrome();
  renderScenarioStep();
  schedule(STEP_MS);
}

/* ---------- 观看演示入口 ---------- */

function setupWatchDemo() {
  for (const link of document.querySelectorAll("[data-watch-demo]")) {
    link.addEventListener("click", () => {
      scenario.userPaused = false;
      selectScenario(0, { manual: true });
      window.setTimeout(() => tabs[0]?.focus({ preventScroll: true }), 400);
    });
  }
}

/* ---------- 下载链接 ---------- */

async function resolveWindowsDownloads() {
  try {
    const response = await fetch(`https://api.github.com/repos/${repository}/releases/latest`, { credentials: "omit" });
    if (!response.ok) return;
    const release = await response.json();
    const tag = release.tag_name;
    if (release.draft || release.prerelease || typeof tag !== "string" || !/^v\d+\.\d+\.\d+$/.test(tag) || !Array.isArray(release.assets)) return;

    const prefix = `RabiRoute-${tag.slice(1)}-windows-x64`;
    const names = { setup: `${prefix}-setup.exe`, portable: `${prefix}-portable.zip`, checksums: "SHA256SUMS.txt" };
    const base = "https://github.com/" + repository + "/releases/download/" + tag;
    const urls = Object.fromEntries(Object.entries(names).map(([key, name]) => [key, base + "/" + name]));
    const allDownloadsAvailable = Object.entries(names).every(([key, name]) =>
      release.assets.some(asset => asset.name === name && asset.browser_download_url === urls[key]));
    if (!allDownloadsAvailable) return;

    for (const link of document.querySelectorAll("[data-asset]")) {
      const url = urls[link.dataset.asset];
      if (url) link.href = url;
    }
    const tagLabel = document.querySelector("[data-release-tag]");
    if (tagLabel) tagLabel.textContent = translate("releaseTag", { tag: currentReleaseTag() });
  } catch {
    // 查询失败时保留文档中已验证的发行包链接。
  }
}

/* ---------- 启动 ---------- */

for (const button of document.querySelectorAll("[data-language]")) {
  button.addEventListener("click", () => {
    applyLanguage(button.dataset.language);
    try {
      localStorage.setItem("rabiroute-lang", button.dataset.language);
    } catch {
      // 当前页面仍按所选语言显示。
    }
  });
}

setupAgentList();
setupScenarios();
setupHeroMotion(reducedMotion);
setupWatchDemo();
applyLanguage(savedLanguage());
resolveWindowsDownloads();

import("./agents-data.js")
  .then(module => {
    agentData = module.agentData;
    agentDataState = "ready";
  })
  .catch(() => {
    agentDataState = "failed";
  })
  .finally(() => {
    renderAgentSummary();
    renderAgentList();
  });
