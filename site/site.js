import { languages, messageSourceCopy, translations } from "./i18n.js";
import { setupHeroMotion } from "./hero-motion.js";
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
    const docLanguage = language === "ja" ? link.dataset.docJa ?? language : language;
    const suffix = docLanguage === "zh" ? "" : "_" + docLanguage;
    link.href = `https://github.com/${repository}/blob/main/${link.dataset.doc}${suffix}.md`;
  }
  for (const button of document.querySelectorAll("[data-language]")) {
    button.setAttribute("aria-pressed", String(button.dataset.language === language));
  }

  const tagLabel = document.querySelector("[data-release-tag]");
  if (tagLabel) tagLabel.textContent = translate("releaseTag", { tag: currentReleaseTag() });

  renderMessageSources();
  renderAgentSummary();
  renderAgentList();
  renderScenarioPlayback();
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

function renderMessageSources() {
  const sources = agentData?.messageSources ?? [];
  const released = sources.filter(source => source.inRelease).length;
  const note = document.querySelector("[data-message-endpoints-note]");
  note.textContent = agentDataState === "ready"
    ? translate("messageEndpointsRelease", { tag: agentData.release.tag, release: released })
    : translate(agentDataState === "failed" ? "loadFailed" : "loading");

  for (const group of document.querySelectorAll("[data-message-group]")) {
    const entries = sources.filter(source => source.group === group.dataset.messageGroup);
    group.hidden = entries.length === 0;

    group.querySelector("ul").replaceChildren(...entries.map(source => {
      const [label, description] = messageSourceCopy[source.type]?.[languages[currentLanguage].index]
        ?? [source.label, source.description];
      const row = document.createElement("li");
      const name = document.createElement("strong");
      name.textContent = label;
      const detail = document.createElement("span");
      detail.className = "message-endpoints-description";
      detail.textContent = description;
      row.append(name, detail);
      if (!source.inRelease) {
        const badge = document.createElement("span");
        badge.className = "release-flag pending";
        badge.textContent = translate("releasePending");
        row.append(badge);
      }
      return row;
    }));
  }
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

const TRANSFER_MS = 820;
const MESSAGE_MS = 1150;
const LOOP_RESULT_MS = 2800;
const LOOP_VISIBLE_RATIO = .45;
const SCENARIO_STEP_MS = 2300;
const scenarioTabs = [...document.querySelectorAll("[data-scenario]")];
const scenarioPanels = [...document.querySelectorAll("[data-panel]")];
const scenarioPlay = document.querySelector("[data-scenario-play]");
const scenarioPlayLabel = document.querySelector("[data-scenario-play-label]");
const scenarioScenes = scenarioPanels.map(panel => {
  const demo = panel.querySelector("[data-sync-demo]");
  const messages = [...panel.querySelectorAll("[data-reveal]")];
  const cards = [...panel.querySelectorAll(".scenario-node")];
  const tracks = [...panel.querySelectorAll("[data-send][data-return]")];
  const steps = demo ? 1 + Math.max(...messages.map(message => Number(message.dataset.reveal))) : cards.length;
  return { demo, messages, cards, tracks, steps };
});
let scenarioIndex = 0;
let scenarioStep = -1;
let scenarioTimer = null;
let scenarioDeadline = 0;
let scenarioRemaining = 0;
let scenarioLoopInView = false;
let scenarioResumeOnView = false;

function renderScenarioPlayback() {
  const { demo, messages, cards, tracks, steps } = scenarioScenes[scenarioIndex];
  for (const [index, card] of cards.entries()) {
    card.classList.toggle("is-current", index === Math.min(scenarioStep, steps - 1));
  }

  const playing = scenarioTimer !== null;
  if (demo) {
    demo.dataset.playing = String(playing);
    for (const message of messages) {
      message.classList.toggle("sync-unseen", scenarioStep >= 0 && Number(message.dataset.reveal) > scenarioStep);
    }
    for (const track of tracks) {
      track.classList.toggle("is-sending", Number(track.dataset.send) === scenarioStep);
      track.classList.toggle("is-returning", Number(track.dataset.return) === scenarioStep);
    }
  }
  const label = playing ? "pause" : scenarioStep === steps ? "replay" : scenarioStep >= 0 ? "play" : "scenarioPlay";
  scenarioPlay.dataset.playing = String(playing);
  scenarioPlayLabel.textContent = translate(label);
}

function stopScenarioPlayback() {
  if (scenarioTimer === null) return;
  scenarioRemaining = Math.max(0, scenarioDeadline - performance.now());
  clearTimeout(scenarioTimer);
  scenarioTimer = null;
}

function scheduleScenarioPlayback() {
  scenarioDeadline = performance.now() + scenarioRemaining;
  scenarioTimer = setTimeout(advanceScenario, scenarioRemaining);
}

function advanceScenario() {
  scenarioTimer = null;
  scenarioStep += 1;
  const { demo, tracks, steps } = scenarioScenes[scenarioIndex];
  const loop = scenarioIndex === 0 && !reducedMotion.matches;
  if (loop && scenarioStep === steps) scenarioStep = 0;

  if (scenarioStep < steps) {
    const transfer = tracks.some(track => Number(track.dataset.send) === scenarioStep || Number(track.dataset.return) === scenarioStep);
    if (loop && scenarioStep === steps - 1) scenarioRemaining = LOOP_RESULT_MS;
    else scenarioRemaining = transfer ? TRANSFER_MS : demo ? MESSAGE_MS : SCENARIO_STEP_MS;
    scheduleScenarioPlayback();
  }
  renderScenarioPlayback();
}

function syncScenarioLoop() {
  if (scenarioIndex !== 0 || reducedMotion.matches) return;
  if (!scenarioLoopInView || document.hidden) {
    if (scenarioTimer !== null) {
      scenarioResumeOnView = true;
      stopScenarioPlayback();
      renderScenarioPlayback();
    }
    return;
  }
  if (scenarioResumeOnView) {
    scenarioResumeOnView = false;
    scheduleScenarioPlayback();
    renderScenarioPlayback();
  } else if (scenarioStep === -1) {
    advanceScenario();
  }
}

function selectScenario(index) {
  if (index === scenarioIndex) return;
  scenarioResumeOnView = false;
  stopScenarioPlayback();
  scenarioTabs[scenarioIndex].setAttribute("aria-selected", "false");
  scenarioTabs[scenarioIndex].tabIndex = -1;
  scenarioPanels[scenarioIndex].hidden = true;

  scenarioIndex = index;
  scenarioStep = -1;
  scenarioTabs[index].setAttribute("aria-selected", "true");
  scenarioTabs[index].tabIndex = 0;
  scenarioPanels[index].hidden = false;
  renderScenarioPlayback();
  syncScenarioLoop();
}

function setupScenarios() {
  for (const [index, tab] of scenarioTabs.entries()) {
    tab.addEventListener("click", () => selectScenario(index));
    tab.addEventListener("keydown", event => {
      const count = scenarioTabs.length;
      const destinations = {
        ArrowLeft: (index + count - 1) % count,
        ArrowRight: (index + 1) % count,
        Home: 0,
        End: count - 1,
      };
      if (!Object.hasOwn(destinations, event.key)) return;
      event.preventDefault();
      const next = destinations[event.key];
      selectScenario(next);
      scenarioTabs[next].focus();
    });
  }

  scenarioPlay.hidden = false;
  scenarioPlay.addEventListener("click", () => {
    scenarioResumeOnView = false;
    if (scenarioTimer !== null) {
      stopScenarioPlayback();
      renderScenarioPlayback();
    } else if (scenarioStep >= 0 && scenarioStep < scenarioScenes[scenarioIndex].steps) {
      scheduleScenarioPlayback();
      renderScenarioPlayback();
    } else {
      scenarioStep = -1;
      advanceScenario();
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (scenarioIndex === 0 && !reducedMotion.matches) {
      syncScenarioLoop();
    } else if (document.hidden && scenarioTimer !== null) {
      stopScenarioPlayback();
      renderScenarioPlayback();
    }
  });
  new IntersectionObserver(([entry]) => {
    scenarioLoopInView = entry.intersectionRatio >= LOOP_VISIBLE_RATIO;
    syncScenarioLoop();
  }, { threshold: LOOP_VISIBLE_RATIO }).observe(scenarioScenes[0].demo);

  reducedMotion.addEventListener("change", () => {
    if (!reducedMotion.matches) {
      syncScenarioLoop();
      return;
    }
    scenarioResumeOnView = false;
    stopScenarioPlayback();
    scenarioStep = -1;
    renderScenarioPlayback();
  });

  renderScenarioPlayback();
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

const communityCode = document.querySelector("[data-community-code]");
if (communityCode) communityCode.href = communityCode.querySelector("img").src;

setupAgentList();
setupScenarios();
setupHeroMotion(reducedMotion);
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
    renderMessageSources();
    renderAgentSummary();
    renderAgentList();
  });
