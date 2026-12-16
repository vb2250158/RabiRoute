import { languages, messageSourceCopy, translations } from "./i18n.js";
import { setupDirectory } from "./directory.js";
import { setupHeroMotion } from "./hero-motion.js";
import { setupReveal, setupSpotlight, setupTabIndicator } from "./motion.js";
// 品牌素材由 site/generate-agent-data.mjs 连同清单一起生成，来源登记见 site/media/brands/SOURCES.md。
import { agentLogos, endpointIcons } from "./brand-assets.js";
// 消息服务页面截图：按语言各一张。
import realEn from "../assets/readme-preview/message-services-en.webp";
import realJa from "../assets/readme-preview/message-services-ja.webp";
import realZh from "../assets/readme-preview/message-services-zh.webp";
// 社区二维码与 README 用同一张图。开发预览不处理页面里指向根目录的相对路径，这里显式引入保证预览也能显示。
import communityQr from "../assets/rabiroute-community-qq-qr.png";
import faviconUrl from "./favicon.png";
import phoneIcon from "./media/brands/devices/phone.svg";
import linuxIcon from "./media/brands/devices/linux.svg";
import macosIcon from "./media/brands/devices/macos.svg";
import windowsIcon from "./media/brands/devices/windows.svg";

// 发布数据单独加载：读取失败时页面其余部分（语言切换、演示、下载）仍然可用。
let agentData = null;
let agentDataState = "loading";

const repository = "vb2250158/RabiRoute";
const realShots = { zh: realZh, en: realEn, ja: realJa };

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

function renderVersion() {
  const tag = currentReleaseTag();
  document.querySelector("[data-version]").textContent = tag;
  document.querySelector("[data-release-tag]").textContent = translate("releaseTag", { tag });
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

  renderVersion();

  const realShot = document.querySelector("[data-real-shot]");
  realShot.src = realShots[language] ?? realShots.zh;
  document.querySelector("[data-open-shot]").href = realShot.src;
  renderScenarioPlayback();

  renderAll();
}

/* ---------- 图标与名称 ---------- */

const ICON_PATHS = {
  shield: '<path d="M12 3.5 19 6v5.5c0 4.2-2.8 7.4-7 9-4.2-1.6-7-4.8-7-9V6z"/><path d="m9 12 2.2 2.2L15.5 10"/>',
  code: '<path d="m8.5 8-4.5 4 4.5 4M15.5 8l4.5 4-4.5 4M13.5 5.5l-3 13"/>',
  devices: '<rect x="3" y="5" width="13" height="9" rx="1.5"/><path d="M6.5 17.5h6M9.5 14v3.5"/><rect x="16.5" y="9" width="4.5" height="9.5" rx="1.2"/>',
  plug: '<path d="M9 3.5v4M15 3.5v4M6.5 7.5h11v3.5a5.5 5.5 0 0 1-11 0zM12 16.5v4"/>',
};

function createIcon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.6");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = ICON_PATHS[name] ?? ICON_PATHS.code;
  return svg;
}

function maturityLabel(maturity) {
  if (maturity === "verified") return translate("maturityVerified");
  if (maturity === "stub") return translate("maturityStub");
  return translate("maturityExperimental");
}

function sessionLabel(agent) {
  if (agent.maturity === "stub") return translate("sessionManual");
  return agent.resumesSessions ? translate("sessionResume") : translate("sessionNew");
}

// 清单名称常带括号说明（如「DSH（DeepSeek Harness）」），图上只放主名。
function splitLabel(label) {
  const match = label.match(/^(.*?)[（(](.*)[)）]\s*$/);
  return match ? { name: match[1].trim() || label, note: match[2].trim() } : { name: label, note: "" };
}

function sourceCopy(source) {
  return messageSourceCopy[source.type]?.[languages[currentLanguage].index] ?? [source.label, source.description];
}

function createAgentLogo(agent) {
  if (Object.hasOwn(agentLogos, agent.type)) {
    const image = new Image(24, 24);
    image.alt = "";
    image.className = "brand-icon";
    image.dataset.brand = agent.type;
    image.src = agentLogos[agent.type];
    return image;
  }
  // 没有登记品牌素材的适配器用首字母，不借用其他产品的图标。
  const monogram = document.createElement("span");
  monogram.className = "monogram";
  monogram.setAttribute("aria-hidden", "true");
  monogram.textContent = agent.label.trim().charAt(0);
  return monogram;
}

function renderMarquee() {
  const band = document.querySelector("[data-marquee]");
  const track = document.querySelector("[data-marquee-track]");
  if (!band || !track) return;
  if (agentDataState !== "ready" || !agentData) {
    band.hidden = true;
    return;
  }

  band.querySelector("[data-marquee-title]").textContent = translate("marqueeTitle", {
    agents: agentData.agents.length,
    sources: agentData.messageSources.length,
  });
  const items = agentData.agents.map(agent => {
    const item = document.createElement("li");
    const name = document.createElement("span");
    name.textContent = splitLabel(agent.label).name;
    item.append(createAgentLogo(agent), name);
    return item;
  });
  // 第二份只用于无缝循环，不重复朗读。
  const copies = items.map(item => {
    const copy = item.cloneNode(true);
    copy.setAttribute("aria-hidden", "true");
    return copy;
  });
  track.replaceChildren(...items, ...copies);
  band.hidden = false;
}

/* ---------- 一张网：消息端、Agent 端和设备都连到 RabiRoute ---------- */

const SVG_NS = "http://www.w3.org/2000/svg";
const CAPABILITY_KEYS = {
  messageProcessingAgent: "capMessageProcessing",
  planAssistantSessions: "capPlanAssistant",
  memoryConsolidationAgent: "capMemoryConsolidation",
  hooks: "capHooks",
  agentThreads: "capAgentThreads",
  imageAttachments: "capImageAttachments",
  deliveryReceiptRecovery: "capDeliveryReceiptRecovery",
};

const mapRoot = document.querySelector("[data-map]");
const mapSvg = document.querySelector("[data-map-svg]");
const mapTip = document.querySelector("[data-map-tip]");
const mapPortrait = window.matchMedia("(max-width: 900px)");
let mapNodes = new Map();
let mapPinned = null;
let mapMessages = null;
let mapTimer = null;
let mapAnimations = [];
let mapInView = false;
let mapSize = { width: 1200, height: 760 };

function svgEl(name, attributes = {}) {
  const element = document.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
  return element;
}

// 同一个键每次得到同一串伪随机数：页面刷新或切换语言，布局都不变。
function seeded(key) {
  let state = 2166136261;
  for (const character of key) state = Math.imul(state ^ character.codePointAt(0), 16777619);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function buildMapNodes() {
  const nodes = [];

  for (const source of agentData?.messageSources ?? []) {
    const [label, description] = sourceCopy(source);
    const known = Object.hasOwn(endpointIcons, source.type);
    const receiving = translate(source.egress ? "sourceEgress" : "sourceIngressOnly");
    nodes.push({
      key: `app:${source.type}`,
      kind: "app",
      entry: source,
      label: splitLabel(label).name,
      tag: receiving,
      lines: [description, `${translate(source.group === "chat" ? "archGroupChat" : "archGroupOther")} · ${receiving}`],
      icon: known ? endpointIcons[source.type] : endpointIcons.fallback,
    });
  }

  for (const agent of agentData?.agents ?? []) {
    const capabilities = Object.entries(agent.capabilities ?? {})
      .filter(([, enabled]) => enabled === true)
      .map(([name]) => CAPABILITY_KEYS[name])
      .filter(Boolean)
      .map(key => translate(key));
    nodes.push({
      key: `agent:${agent.type}`,
      kind: "agent",
      entry: agent,
      label: splitLabel(agent.label).name,
      tag: sessionLabel(agent),
      lines: [
        agent.label,
        agent.host ?? translate("noHost"),
        `${maturityLabel(agent.maturity)} · ${sessionLabel(agent)}`,
        capabilities.join(" · "),
      ].filter(Boolean),
      icon: Object.hasOwn(agentLogos, agent.type) ? agentLogos[agent.type] : null,
      monogram: agent.label.trim().charAt(0).toUpperCase(),
      maturity: agent.maturity,
    });
  }

  return nodes;
}

// 设备节点只放图标：电脑用各自的系统图标，手机用手机图标。
const DEVICE_ICONS = { windows: windowsIcon, macos: macosIcon, linux: linuxIcon, phone: phoneIcon };
const ROUTE_MS = { read: 1200, travel: 1900, work: 700, control: 1400, rest: 1300 };
let routeCount = 0;

function buildMapDevices() {
  const computers = ["devComputer1", "devComputer2", "devComputer3", "devComputer4"].map(key => translate(key));
  const phone = ["devPhone1", "devPhone2", "devPhone3"].map(key => translate(key)).join(" · ");
  const device = (key, copyKey, os, capabilities) => ({
    key: "device:" + key,
    kind: "device",
    label: translate(copyKey),
    os,
    lines: [capabilities, ...(os === "phone" ? [] : [translate("deviceMeshLine")])],
  });
  return [
    device("phone", "archDevicePhone", "phone", phone),
    device("work", "archDeviceWork", "windows", computers.join(" · ")),
    device("home", "archDeviceHome", "macos", computers.join(" · ")),
    device("station", "archDeviceStation", "linux", computers.join(" · ")),
  ];
}

// 网状结构：里层是设备，设备两两直连。每台电脑外面挂它自己的消息服务（外侧左扇）和 Agent 服务（外侧右扇）；
// 手机只是连进来的客户端，没有消息适配器。哪个服务挂在哪台电脑上是示意，实际由你的路由决定。
// 设备不排成矩形，每台电脑的扇区朝向、大小和节点位置都带固定偏移：看起来是一张真实的网，而不是一张模板图。
const MAP_SHAPES = {
  landscape: {
    size: { width: 1200, height: 820 },
    places: { phone: [228, 176], work: [902, 262], home: [818, 578], station: [342, 548] },
    reach: [92, 215],
    spread: 52, // 扇区半宽（度）
    gap: 36, // 相邻节点圆心的最小间距
  },
  portrait: {
    size: { width: 600, height: 1040 },
    places: { phone: [190, 250], work: [410, 300], home: [420, 740], station: [180, 700] },
    reach: [72, 185],
    spread: 50,
    gap: 30,
  },
};

// 沿某个方向到画布边缘还有多远：靠近边缘的扇区自然收短，不排成一条直线。
function roomAlong(device, angle, bounds) {
  const limit = (value, delta, low, high) => (delta > 0 ? (high - value) / delta : delta < 0 ? (low - value) / delta : Infinity);
  return Math.min(limit(device.x, Math.cos(angle), bounds.left, bounds.right), limit(device.y, Math.sin(angle), bounds.top, bounds.bottom));
}

// 在扇区里为每个节点取若干候选位置，挑离已占位置最远的一个：分布不规则，但彼此不挤。
function scatter(device, list, middle, spread, reach, bounds, occupied, spacing) {
  for (const node of list) {
    const random = seeded(node.key);
    let best = null;
    let bestGap = -Infinity;
    for (let attempt = 0; attempt < 36; attempt += 1) {
      const angle = (middle + (random() * 2 - 1) * spread) * Math.PI / 180;
      const far = Math.min(reach[1], roomAlong(device, angle, bounds));
      if (far <= reach[0]) continue;
      const radius = Math.sqrt(reach[0] ** 2 + random() * (far ** 2 - reach[0] ** 2));
      const candidate = { x: device.x + radius * Math.cos(angle), y: device.y + radius * Math.sin(angle) };
      let gap = Infinity;
      for (const point of occupied) {
        gap = Math.min(gap, Math.hypot(candidate.x - point.x, candidate.y - point.y) - (point.clearance || spacing));
      }
      if (gap > bestGap) {
        best = candidate;
        bestGap = gap;
      }
    }
    // 扇区被画布挤没时（极少见），退回设备外沿。
    best ??= { x: Math.min(Math.max(device.x + reach[0], bounds.left), bounds.right), y: Math.min(Math.max(device.y, bounds.top), bounds.bottom) };
    occupied.push({ ...best, clearance: 0, node });
  }
}

// 落位后互相让开几轮，保证圆心间距不小于 spacing，也不压到设备图标和名称。
function relax(points, bounds, spacing) {
  for (let round = 0; round < 120; round += 1) {
    let moved = false;
    for (let a = 0; a < points.length; a += 1) {
      for (let b = a + 1; b < points.length; b += 1) {
        const first = points[a];
        const second = points[b];
        if (first.fixed && second.fixed) continue;
        const dx = second.x - first.x;
        const dy = second.y - first.y;
        const distance = Math.hypot(dx, dy) || 0.01;
        const overlap = Math.max(spacing, first.clearance + second.clearance) - distance;
        if (overlap <= 0.01) continue;
        const firstShare = first.fixed ? 0 : second.fixed ? 1 : 0.5;
        const secondShare = second.fixed ? 0 : first.fixed ? 1 : 0.5;
        first.x -= dx / distance * overlap * firstShare;
        first.y -= dy / distance * overlap * firstShare;
        second.x += dx / distance * overlap * secondShare;
        second.y += dy / distance * overlap * secondShare;
        moved = true;
      }
    }
    for (const point of points) {
      if (point.fixed) continue;
      point.x = Math.min(Math.max(point.x, bounds.left), bounds.right);
      point.y = Math.min(Math.max(point.y, bounds.top), bounds.bottom);
    }
    if (!moved) break;
  }
}

function layoutMap(nodes, devices) {
  const { size, places, reach, spread, gap } = mapPortrait.matches ? MAP_SHAPES.portrait : MAP_SHAPES.landscape;
  mapSize = size;
  const center = { x: size.width / 2, y: size.height / 2 };
  const bounds = { left: 16, right: size.width - 16, top: 16, bottom: size.height - 16 };
  const computers = devices.filter(device => device.os !== "phone");

  devices.forEach(device => {
    const [x, y] = places[device.key.split(":")[1]];
    Object.assign(device, { x, y });
    device.outward = Math.atan2(y - center.y, x - center.x) * 180 / Math.PI;
    device.messages = [];
    device.agents = [];
    device.mesh = new Map();
  });

  nodes.forEach((node, index) => {
    const device = computers[index % computers.length];
    node.host = device;
    node.bend = (node.kind === "app" ? 1 : -1) * (0.05 + seeded(node.key + ":link")() * 0.17);
    (node.kind === "app" ? device.messages : device.agents).push(node);
  });

  // 设备图标和名称先占位，后面的节点会绕开它们。
  const occupied = devices.flatMap(device => [
    { x: device.x, y: device.y, clearance: 46, fixed: true },
    ...[-20, 0, 20].map(offset => ({ x: device.x + offset, y: device.y + 41, clearance: 25, fixed: true })),
    ...(device.os === "phone" ? [-44, -22, 0, 22, 44].map(offset => ({ x: device.x + offset, y: device.y + 58, clearance: 22, fixed: true })) : []),
  ]);
  for (const device of computers) {
    const random = seeded(device.key);
    const tilt = (random() - 0.5) * 20;
    const width = spread + (random() - 0.5) * 10;
    const far = reach[1] * (0.92 + random() * 0.18);
    scatter(device, device.messages, device.outward - 55 + tilt, width, [reach[0], far], bounds, occupied, gap);
    scatter(device, device.agents, device.outward + 55 + tilt, width, [reach[0], far], bounds, occupied, gap);
  }
  relax(occupied, bounds, gap);
  for (const point of occupied) if (point.node) Object.assign(point.node, { x: point.x, y: point.y });

  return {
    appCount: nodes.filter(node => node.kind === "app").length,
    agentCount: nodes.filter(node => node.kind === "agent").length,
  };
}

// 从 from 到 to 的二次曲线（不含起点）；反向走同一条线时 bend 取相反数。
function curve(from, to, bend) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const controlX = (from.x + to.x) / 2 - dy * bend;
  const controlY = (from.y + to.y) / 2 + dx * bend;
  return "Q" + controlX.toFixed(1) + " " + controlY.toFixed(1) + " " + to.x.toFixed(1) + " " + to.y.toFixed(1);
}

// 两条连线的交点：标签放在交点上，线从字的后面穿过。
function crossing(first, second) {
  const points = ({ from, to, bend }) => {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const controlX = (from.x + to.x) / 2 - dy * bend;
    const controlY = (from.y + to.y) / 2 + dx * bend;
    return Array.from({ length: 121 }, (_, index) => {
      const t = index / 120;
      const u = 1 - t;
      return { x: u * u * from.x + 2 * u * t * controlX + t * t * to.x, y: u * u * from.y + 2 * u * t * controlY + t * t * to.y };
    });
  };
  const firstPoints = points(first);
  const secondPoints = points(second);
  let best = { distance: Infinity, x: 0, y: 0 };
  for (const a of firstPoints) {
    for (const b of secondPoints) {
      const distance = Math.hypot(a.x - b.x, a.y - b.y);
      if (distance < best.distance) best = { distance, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    }
  }
  return best;
}

function linkPath(from, to, toRadius, bend) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const distance = Math.hypot(dx, dy) || 1;
  const end = { x: to.x - dx / distance * toRadius, y: to.y - dy / distance * toRadius };
  return "M" + from.x.toFixed(1) + " " + from.y.toFixed(1) + curve(from, end, bend);
}

function routePath(points, bends) {
  let d = "M" + points[0].x.toFixed(1) + " " + points[0].y.toFixed(1);
  for (let index = 0; index < points.length - 1; index += 1) {
    d += curve(points[index], points[index + 1], bends[index]);
  }
  return d;
}

function createNodeElement(node) {
  const group = svgEl("g", { class: "map-node map-node-" + node.kind, transform: "translate(" + node.x.toFixed(1) + " " + node.y.toFixed(1) + ")" });
  group.dataset.key = node.key;
  group.setAttribute("role", "button");
  group.setAttribute("aria-label", node.label);
  group.setAttribute("tabindex", "-1");
  const device = node.kind === "device";
  // 图标和底圈放进 body，收到消息时整体放大；名称留在外面，不跟着放大。
  const body = svgEl("g", { class: "map-node-body" });
  // 收到消息时扩散的光环、执行时环绕的圈：默认不显示。
  const ripples = [0, 1].map(() => svgEl("circle", { class: "map-ripple", r: device ? 26 : 12 }));
  const orbit = svgEl("circle", { class: "map-orbit", r: device ? 34 : 18 });
  group.append(...ripples, orbit, body);
  node.parts = { body, ripples, hold: null };

  if (device) {
    body.append(svgEl("circle", { r: 26 }));
    body.append(svgEl("image", { href: DEVICE_ICONS[node.os], x: -11, y: -11, width: 22, height: 22, preserveAspectRatio: "xMidYMid meet" }));
    if (node.os !== "phone") {
      // 每台电脑各自运行 RabiRoute。
      body.append(svgEl("circle", { class: "map-badge", cx: 20, cy: -20, r: 11 }));
      body.append(svgEl("image", { href: faviconUrl, x: 13, y: -27, width: 14, height: 14 }));
    }
    const name = svgEl("text", { y: 45 });
    name.textContent = node.label;
    group.append(name);
    if (node.os === "phone") {
      const capabilities = svgEl("text", { class: "map-device-os", y: 61 });
      capabilities.textContent = node.lines[0];
      group.append(capabilities);
    }
    return group;
  }

  body.append(svgEl("circle", { r: 12 }));
  if (node.icon) {
    body.append(svgEl("image", { href: node.icon, x: -7.5, y: -7.5, width: 15, height: 15, preserveAspectRatio: "xMidYMid meet" }));
  } else {
    const text = svgEl("text", { class: "map-monogram", y: 4 });
    text.textContent = node.monogram;
    body.append(text);
  }
  if (node.maturity) {
    body.append(svgEl("circle", { cx: 9.5, cy: -9.5, r: 3.2, class: "map-status " + node.maturity }));
  }
  return group;
}

function renderMap() {
  if (!mapSvg) return;
  stopMapRoutes();
  const nodes = buildMapNodes();
  const devices = buildMapDevices();
  const { appCount, agentCount } = layoutMap(nodes, devices);
  const deviceRadius = 28;

  const links = [];
  const pulses = [];
  const elements = [];
  mapNodes = new Map();

  const addPulse = (path, index, reverse) => {
    const pulse = svgEl("circle", { class: "map-pulse", r: reverse ? 2.2 : 2.6 });
    pulse.style.offsetPath = 'path("' + path + '")';
    pulse.style.setProperty("--map-delay", "-" + ((index * 37) % 90) / 10 + "s");
    pulse.style.setProperty("--map-duration", 8 + index % 5 + "s");
    if (reverse) pulse.style.animationDirection = "alternate-reverse";
    pulses.push(pulse);
  };

  nodes.forEach((node, index) => {
    const link = svgEl("path", {
      class: "map-link " + (node.kind === "app" ? "is-message" : "is-agent"),
      d: linkPath(node, node.host, deviceRadius, node.bend),
    });
    node.links = [link];
    node.element = createNodeElement(node);
    links.push(link);
    elements.push(node.element);
    mapNodes.set(node.key, node);
    addPulse(link.getAttribute("d"), index, false);
  });

  // 设备两两直连：没有中心节点。
  for (const device of devices) device.links = [];
  const meshRandom = seeded("mesh");
  const meshCurves = [];
  let pairIndex = 0;
  for (let from = 0; from < devices.length; from += 1) {
    for (let to = from + 1; to < devices.length; to += 1) {
      const bend = (pairIndex % 2 ? 1 : -1) * (0.04 + meshRandom() * 0.07);
      meshCurves.push({ from: devices[from], to: devices[to], bend });
      const path = linkPath(devices[from], devices[to], deviceRadius, bend);
      const link = svgEl("path", { class: "map-link map-link-mesh", d: path });
      devices[from].links.push(link);
      devices[to].links.push(link);
      devices[from].mesh.set(devices[to].key, { link, bend });
      devices[to].mesh.set(devices[from].key, { link, bend });
      links.push(link);
      addPulse(path, pairIndex, false);
      addPulse(path, pairIndex + 3, true);
      pairIndex += 1;
    }
  }
  for (const device of devices) {
    device.element = createNodeElement(device);
    elements.push(device.element);
    mapNodes.set(device.key, device);
  }

  // 设备顺序是手机、办公电脑、家里电脑、工作站，两条对角线是第 2 条和第 5 条连线。
  const middle = crossing(meshCurves[1], meshCurves[4]);
  const meshLabel = svgEl("text", { class: "map-mesh-label", x: middle.x.toFixed(1), y: middle.y.toFixed(1) });
  meshLabel.textContent = translate("mapMeshLabel");

  const makeMessage = kind => {
    const group = svgEl("g", { class: "map-message map-message-" + kind });
    const rect = svgEl("rect", { rx: 11, y: -11, height: 22 });
    const badge = svgEl("circle", { class: "map-message-badge", r: 8 });
    const icon = svgEl("image", { y: -6, width: 12, height: 12, preserveAspectRatio: "xMidYMid meet" });
    const monogram = svgEl("text", { class: "map-monogram", y: 3, "text-anchor": "middle" });
    const label = svgEl("text", { y: 4 });
    group.append(rect, badge, icon, monogram, label);
    return { group, rect, badge, icon, monogram, label };
  };
  mapMessages = {
    request: makeMessage("request"),
    reply: makeMessage("reply"),
    control: makeMessage("control"),
    result: makeMessage("result"),
  };
  const messageGroups = Object.values(mapMessages).map(message => message.group);

  mapSvg.setAttribute("viewBox", "0 0 " + mapSize.width + " " + mapSize.height);
  mapSvg.replaceChildren(...links, ...pulses, meshLabel, ...elements, ...messageGroups);
  elements[0]?.setAttribute("tabindex", "0");
  mapPinned = null;
  hideMapTip();

  const setCount = (selector, count) => {
    const element = document.querySelector(selector);
    if (element) element.textContent = String(count);
  };
  setCount("[data-map-message-count]", appCount);
  setCount("[data-map-agent-count]", agentCount);
  syncMapRoutes();
}

// 标签带上发出它的那个端的图标：消息端、Agent 端或设备；没有图标时用首字母。
function fitMessage(message, node, text) {
  message.label.textContent = text;
  const width = message.label.getComputedTextLength() + 37;
  const left = -width / 2;
  message.rect.setAttribute("width", width.toFixed(1));
  message.rect.setAttribute("x", left.toFixed(1));
  message.badge.setAttribute("cx", (left + 12).toFixed(1));
  message.icon.setAttribute("x", (left + 6).toFixed(1));
  message.monogram.setAttribute("x", (left + 12).toFixed(1));
  message.label.setAttribute("x", (left + 26).toFixed(1));
  const icon = node.icon ?? (node.kind === "device" ? DEVICE_ICONS[node.os] : null);
  if (icon) {
    message.icon.setAttribute("href", icon);
    message.monogram.textContent = "";
  } else {
    message.icon.removeAttribute("href");
    message.monogram.textContent = node.monogram ?? "";
  }
}

const liveSourceTitle = document.querySelector("[data-live-source-title]");
const liveSourceChat = document.querySelector("[data-live-source-chat]");
const liveTargetTitle = document.querySelector("[data-live-target-title]");
const liveTargetChat = document.querySelector("[data-live-target-chat]");
const liveLink = document.querySelector("[data-live-link]");

const liveRoot = document.querySelector("[data-live]");
const liveSourceFrame = liveSourceChat?.closest(".live-frame");
const liveTargetFrame = liveTargetChat?.closest(".live-frame");
const livePacket = document.querySelector("[data-live-packet]");
const liveLinkBar = liveLink?.parentElement;

function mapAnimate(element, keyframes, options) {
  const animation = element.animate(keyframes, options);
  mapAnimations.push(animation);
  return animation;
}

function popBubble(element) {
  if (!reducedMotion.matches) element.animate(POP_KEYFRAMES, { duration: 560 });
}

function liveBubble(chat, role, text, hidden) {
  const bubble = document.createElement("p");
  bubble.className = "sync-message " + role + (hidden ? " sync-unseen" : "");
  bubble.textContent = text;
  chat.append(bubble);
  if (!hidden) popBubble(bubble);
  return bubble;
}

// 收到消息的窗口抬起并发光，另一边暗下去；刚抬起时带一下回弹。
function focusLive(frame, other) {
  if (!frame) return;
  const fresh = !frame.classList.contains("is-focus");
  frame.classList.remove("is-dim");
  frame.classList.add("is-focus");
  other?.classList.remove("is-focus");
  other?.classList.add("is-dim");
  if (fresh && !reducedMotion.matches) {
    mapAnimate(frame, [
      { transform: "scale(1)", easing: "cubic-bezier(.3, 1.5, .5, 1)" },
      { transform: "scale(1.085)", offset: 0.35, easing: "cubic-bezier(.4, 0, .2, 1)" },
      { transform: "scale(1.035)" },
    ], { duration: 560 });
  }
}

function restLive(frame) {
  frame?.classList.remove("is-focus", "is-dim");
}

function resetLive() {
  restLive(liveSourceFrame);
  restLive(liveTargetFrame);
  liveLinkBar?.classList.remove("is-returning");
}

// 消息在两个窗口之间移动时，一个光点沿连线滑过去或滑回来。
function sendLivePacket(returning) {
  if (!livePacket) return;
  liveLinkBar?.classList.toggle("is-returning", returning);
  mapAnimate(livePacket, [
    { left: returning ? "100%" : "0%", opacity: 0, transform: "translate(-50%, -50%) scale(.5)" },
    { left: returning ? "86%" : "14%", opacity: 1, transform: "translate(-50%, -50%) scale(1)", offset: 0.14 },
    { left: returning ? "14%" : "86%", opacity: 1, transform: "translate(-50%, -50%) scale(1)", offset: 0.86 },
    { left: returning ? "0%" : "100%", opacity: 0, transform: "translate(-50%, -50%) scale(.5)" },
  ], { duration: ROUTE_MS.travel, easing: "cubic-bezier(.4, 0, .2, 1)" });
}

// 联动画面：网里正在传递的这条消息，在来源和目标两台设备的窗口里同步显示。
function startLive({ source, from, target, to, kind, firstText, secondText }) {
  if (!liveSourceChat || !liveTargetChat) return { send() {}, arrive() {}, answer() {}, depart() {}, back() {} };
  if (liveRoot) liveRoot.dataset.kind = kind;
  liveSourceTitle.textContent = source.label + " · " + from.label;
  liveTargetTitle.textContent = (target.kind === "device" ? "" : target.label + " · ") + to.label;
  liveLink.textContent = translate(kind === "control" ? "liveControl" : kind === "handoff" ? "liveHandoff" : "liveMessage");
  liveSourceChat.replaceChildren();
  liveTargetChat.replaceChildren();
  let typing = null;
  let returned = null;
  return {
    // 消息在来源窗口发出；回复气泡先占位，回来时直接显示。
    send() {
      focusLive(liveSourceFrame, liveTargetFrame);
      liveBubble(liveSourceChat, "sync-user", translate(firstText));
      returned = liveBubble(liveSourceChat, "sync-answer", translate(secondText), true);
    },
    // 消息到达：目标窗口抬起，气泡弹入，Agent 开始输入。
    arrive() {
      focusLive(liveTargetFrame, liveSourceFrame);
      liveBubble(liveTargetChat, "sync-user", translate(firstText));
      typing = liveBubble(liveTargetChat, "sync-answer", translate(secondText), true);
    },
    // Agent 回复：输入中的气泡变成回复。
    answer() {
      if (!typing) return;
      typing.classList.remove("sync-unseen");
      popBubble(typing);
    },
    // 回复出发：目标窗口落回。
    depart() {
      restLive(liveTargetFrame);
    },
    // 回复回到来源窗口。
    back() {
      focusLive(liveSourceFrame, liveTargetFrame);
      if (!returned) return;
      returned.classList.remove("sync-unseen");
      popBubble(returned);
    },
  };
}

const SPRING = "cubic-bezier(.3, 1.5, .5, 1)";
const RING = "cubic-bezier(.2, .7, .3, 1)";

function rippleNode(node, delays, reach) {
  delays.forEach((delay, index) => {
    mapAnimate(node.parts.ripples[index], [
      { transform: "scale(1)", opacity: 0.95 },
      { transform: "scale(" + reach + ")", opacity: 0 },
    ], { duration: 1000, delay, easing: RING });
  });
}

// 发出或收回时的短促反馈：放大一下再弹回，扩散一圈光环。
function pingNode(node, peak = 1.24) {
  mapAnimate(node.parts.body, [
    { transform: "scale(1)", easing: SPRING },
    { transform: "scale(" + peak + ")", offset: 0.35, easing: "cubic-bezier(.4, 0, .2, 1)" },
    { transform: "scale(1)" },
  ], { duration: 560 });
  rippleNode(node, [0], node.kind === "device" ? 1.9 : 2.7);
}

// 收到消息：放大并保持，扩散两圈光环。
function hitNode(node, peak = 1.5) {
  node.parts.hold?.cancel();
  node.parts.hold = mapAnimate(node.parts.body, [
    { transform: "scale(1)", easing: SPRING },
    { transform: "scale(" + peak + ")", offset: 0.3, easing: "cubic-bezier(.4, 0, .2, 1)" },
    { transform: "scale(1.18)" },
  ], { duration: 640, fill: "forwards" });
  rippleNode(node, [0, 180], node.kind === "device" ? 2.3 : 3.3);
}

// 处理完：回落到原大小。
function settleNode(node) {
  node.parts.hold?.cancel();
  node.parts.hold = null;
  mapAnimate(node.parts.body, [{ transform: "scale(1.18)" }, { transform: "scale(1)" }], { duration: 460, easing: "cubic-bezier(.22, 1, .36, 1)" });
}

// 网里交替演示三种传递，每种都是「过去 → 对方处理 → 回来」，并且都跨设备：
// 1 消息服务 → 另一台电脑上的 Agent；2 Agent → 另一台电脑上的 Agent；3 Agent 直接操作另一台电脑。
function playMapRoute() {
  if (!mapInView || document.hidden || reducedMotion.matches || !mapMessages) return;
  const apps = [...mapNodes.values()].filter(node => node.kind === "app");
  const agents = [...mapNodes.values()].filter(node => node.kind === "agent");
  const computers = [...mapNodes.values()].filter(node => node.kind === "device" && node.os !== "phone");
  if (!agents.length || !computers.length) return;

  const kind = ["message", "handoff", "control"][routeCount % 3];
  routeCount += 1;
  const pick = list => list[Math.floor(Math.random() * list.length)];

  const source = pick(kind === "message" ? apps : agents);
  if (!source) return;
  const others = kind === "control"
    ? computers.filter(node => node !== source.host)
    : agents.filter(node => node.host !== source.host);
  if (!others.length) return;
  const target = pick(others);

  const from = source.host;
  const to = target.kind === "device" ? target : target.host;
  const mesh = from.mesh.get(to.key);
  const points = [source, from, to];
  const bends = [source.bend, mesh.bend];
  const activeLinks = [source.links[0], mesh.link];
  if (target.kind !== "device") {
    points.push(target);
    bends.push(target.bend);
    activeLinks.push(target.links[0]);
  }

  const firstText = kind === "message" ? "demoMessage" : kind === "handoff" ? "handoffMessage" : "mapControlChip";
  const secondText = kind === "message" ? "demoReply" : kind === "handoff" ? "handoffReply" : "mapControlResult";
  const live = startLive({ source, from, target, to, kind, firstText, secondText });
  const clear = () => {
    for (const node of points) node.element.classList.remove("is-active", "is-working", "is-controlled");
    for (const link of activeLinks) link.classList.remove("is-active");
  };
  // 标签先在起点上方弹出并停一下，让人看清写了什么，再沿连线滑过去；到达时收进节点。
  const travel = (message, node, text, path) => {
    fitMessage(message, node, text);
    message.group.style.offsetPath = 'path("' + path + '")';
    const hold = ROUTE_MS.read / (ROUTE_MS.read + ROUTE_MS.travel);
    const rest = 1 - hold;
    const lifted = "translateY(-22px) scale(.6)";
    const shown = "translateY(-22px) scale(1)";
    const landed = "translateY(0) scale(1)";
    const absorbed = "translateY(0) scale(.45)";
    mapAnimations.push(message.group.animate([
      { offsetDistance: "0%", opacity: 0, transform: lifted, offset: 0 },
      { offsetDistance: "0%", opacity: 1, transform: shown, offset: hold * 0.22, easing: "cubic-bezier(.3, 1.6, .5, 1)" },
      { offsetDistance: "0%", opacity: 1, transform: shown, offset: hold },
      { offsetDistance: "6%", opacity: 1, transform: landed, offset: hold + rest * 0.06, easing: "cubic-bezier(.4, 0, .2, 1)" },
      { offsetDistance: "92%", opacity: 1, transform: landed, offset: hold + rest * 0.92, easing: "cubic-bezier(.6, 0, .9, .4)" },
      { offsetDistance: "100%", opacity: 0, transform: absorbed, offset: 1 },
    ], { duration: ROUTE_MS.read + ROUTE_MS.travel }));
  };

  for (const node of points) node.element.classList.add("is-active");
  for (const link of activeLinks) link.classList.add("is-active");

  const first = kind === "control" ? mapMessages.control : mapMessages.request;
  const second = kind === "control" ? mapMessages.result : mapMessages.reply;
  const forward = routePath(points, bends);
  const backward = routePath(points.slice().reverse(), bends.slice().reverse().map(bend => -bend));

  // 发出：来源节点闪一下，标签在它上方弹出，来源窗口抬起。
  pingNode(source);
  live.send();
  travel(first, source, translate(firstText), forward);
  mapTimer = setTimeout(() => {
    // 标签出发，来源窗口落回。
    restLive(liveSourceFrame);
    sendLivePacket(false);
    mapTimer = setTimeout(() => {
      // 到达：目标节点放大并扩散光环，开始执行；目标窗口抬起并发光。
      hitNode(target, kind === "control" ? 1.32 : 1.5);
      target.element.classList.add(kind === "control" ? "is-controlled" : "is-working");
      live.arrive();
      mapTimer = setTimeout(() => {
        // 回复：输入中的气泡变成回复，回复标签在目标上方弹出。
        target.element.classList.remove("is-working", "is-controlled");
        live.answer();
        travel(second, target, translate(secondText), backward);
        mapTimer = setTimeout(() => {
          // 回复出发：目标节点和窗口落回。
          settleNode(target);
          live.depart();
          sendLivePacket(true);
          mapTimer = setTimeout(() => {
            // 回到来源：来源节点和窗口再亮一次。
            pingNode(source, 1.32);
            live.back();
            mapTimer = setTimeout(() => {
              clear();
              resetLive();
              mapTimer = setTimeout(playMapRoute, 350);
            }, ROUTE_MS.rest);
          }, ROUTE_MS.travel);
        }, ROUTE_MS.read);
      }, kind === "control" ? ROUTE_MS.control : ROUTE_MS.work);
    }, ROUTE_MS.travel);
  }, ROUTE_MS.read);
}

function stopMapRoutes() {
  clearTimeout(mapTimer);
  mapTimer = null;
  for (const animation of mapAnimations) animation.cancel();
  mapAnimations = [];
  for (const node of mapNodes.values()) {
    node.element.classList.remove("is-active", "is-working", "is-controlled");
    node.parts.hold = null;
  }
  resetLive();
  // 视口变化只控制自动演示，保留用户选中的节点。
  if (!mapPinned) hideMapTip();
}

function syncMapRoutes() {
  stopMapRoutes();
  if (!mapInView || document.hidden || reducedMotion.matches || !mapMessages) return;
  mapTimer = setTimeout(playMapRoute, 800);
}

let mapTipElements = [];

function hideMapTip() {
  if (!mapTip) return;
  mapTip.hidden = true;
  for (const element of mapTipElements) element.classList.remove("is-selected");
  mapTipElements = [];
}

function showMapTip(node, pinned) {
  if (!mapTip) return;
  hideMapTip();
  node.element.classList.add("is-selected");
  for (const link of node.links) link.classList.add("is-selected");
  mapTipElements = [node.element, ...node.links];

  const title = document.createElement("strong");
  title.textContent = node.label;
  const tag = document.createElement("em");
  tag.textContent = node.tag ?? "";
  const lines = node.kind === "device"
    ? [...(node.os === "phone" ? [] : [translate("deviceServices", { messages: node.messages.length, agents: node.agents.length })]), ...node.lines]
    : node.lines;
  mapTip.replaceChildren(title, tag, ...lines.map(line => {
    const item = document.createElement("span");
    item.textContent = line;
    return item;
  }));
  mapTip.hidden = false;

  if (pinned || mapPortrait.matches) return;
  // 鼠标悬停：提示框贴着节点，靠近边缘时收回容器内。
  const scale = mapSvg.getBoundingClientRect().width / mapSize.width;
  const width = mapTip.offsetWidth;
  const height = mapTip.offsetHeight;
  const x = Math.min(Math.max(node.x * scale - width / 2, 0), mapRoot.clientWidth - width);
  const above = node.y * scale - height - 22;
  mapTip.style.left = x + "px";
  mapTip.style.top = (above > 0 ? above : node.y * scale + 24) + "px";
}

function setupMap() {
  if (!mapSvg) return;
  const nodeOf = event => {
    const element = event.target instanceof Element ? event.target.closest(".map-node") : null;
    return element ? mapNodes.get(element.dataset.key) : null;
  };

  mapSvg.addEventListener("pointerover", event => {
    if (event.pointerType !== "mouse" || mapPinned) return;
    const node = nodeOf(event);
    if (node) showMapTip(node, false);
  });
  mapSvg.addEventListener("pointerout", event => {
    if (event.pointerType !== "mouse" || mapPinned) return;
    if (nodeOf(event)) hideMapTip();
  });
  mapSvg.addEventListener("click", event => pin(nodeOf(event)));
  mapSvg.addEventListener("keydown", event => {
    const key = event.key;
    if (key === "Escape") pin(null);
    if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(key)) {
      event.preventDefault();
      const nodes = [...mapNodes.values()];
      const delta = key === "ArrowLeft" || key === "ArrowUp" ? -1 : 1;
      const current = nodeOf(event);
      const next = nodes[(nodes.indexOf(current) + nodes.length + delta) % nodes.length];
      current?.element.setAttribute("tabindex", "-1");
      next.element.setAttribute("tabindex", "0");
      next.element.focus();
      if (mapPinned) pin(next);
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      pin(nodeOf(event));
    }
  });
  function pin(node) {
    if (!node || mapPinned === node) {
      mapPinned = null;
      hideMapTip();
      mapTip.style.left = "";
      mapTip.style.top = "";
      return;
    }
    mapPinned = node;
    mapTip.style.left = "";
    mapTip.style.top = "";
    showMapTip(node, true);
  }

  mapSvg.addEventListener("focusout", event => {
    if (!mapSvg.contains(event.relatedTarget)) pin(null);
  });
  new IntersectionObserver(([entry]) => {
    mapInView = entry.isIntersecting;
    syncMapRoutes();
  }, { threshold: 0.35 }).observe(mapRoot);
  document.addEventListener("visibilitychange", syncMapRoutes);
  reducedMotion.addEventListener("change", syncMapRoutes);
  mapPortrait.addEventListener("change", renderMap);
}

const renderDirectory = setupDirectory({ translate, createAgentLogo, buildMapNodes });

function renderAll() {
  renderMarquee();
  renderDirectory(agentData, currentLanguage, agentDataState);
  mapRoot.hidden = agentDataState !== "ready";
  document.querySelector(".map-heading").hidden = mapRoot.hidden;
  if (!mapRoot.hidden) renderMap();
}

/* ---------- 场景演示 ---------- */

const TRANSFER_MS = 820;
const MESSAGE_MS = 1150;
const LOOP_RESULT_MS = 2800;
const LOOP_VISIBLE_RATIO = .45;
const SCENARIO_STEP_MS = 2300;
// 气泡弹入：带一点过冲，同时向外扩散一圈光。
const POP_KEYFRAMES = [
  { opacity: 0, transform: "translateY(10px) scale(.7)", boxShadow: "0 0 0 0 transparent", easing: "cubic-bezier(.2, .9, .3, 1)" },
  { opacity: 1, transform: "translateY(-1px) scale(1.07)", boxShadow: "0 0 0 7px var(--rr-glow)", offset: 0.5, easing: "cubic-bezier(.4, 0, .2, 1)" },
  { opacity: 1, transform: "none", boxShadow: "0 0 0 16px transparent" },
];

const scenarioTabs = [...document.querySelectorAll("[data-scenario]")];
const scenarioPanels = [...document.querySelectorAll("[data-panel]")];
const scenarioPlay = document.querySelector("[data-scenario-play]");
const scenarioPlayLabel = document.querySelector("[data-scenario-play-label]");
const phaseBar = document.querySelector("[data-phase-bar]");
const phaseItems = [...document.querySelectorAll("[data-phase]")];
const tabIndicator = setupTabIndicator(document.querySelector("[data-tabs]"));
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

// 播放到某一步时点亮的阶段：1 发出消息，2 投递，3 Agent 执行，4 回复回到聊天。
function phasesAtStep(scene, step) {
  const phases = new Set();
  if (step < 0 || !scene.demo) return phases;
  for (const track of scene.tracks) {
    if (Number(track.dataset.send) === step) phases.add(2);
    if (Number(track.dataset.return) === step) phases.add(4);
  }
  for (const message of scene.messages) {
    if (Number(message.dataset.reveal) !== step) continue;
    if (message.classList.contains("sync-answer")) phases.add(message.closest(".sync-host") ? 3 : 4);
    else phases.add(message.closest(".sync-host") ? 2 : 1);
  }
  return phases;
}

function renderScenarioPlayback() {
  const scene = scenarioScenes[scenarioIndex];
  const { demo, messages, cards, tracks, steps } = scene;
  for (const [index, card] of cards.entries()) {
    card.classList.toggle("is-current", index === Math.min(scenarioStep, steps - 1));
  }

  const playing = scenarioTimer !== null;
  if (demo) {
    demo.dataset.playing = String(playing);
    for (const message of messages) {
      const unseen = scenarioStep >= 0 && Number(message.dataset.reveal) > scenarioStep;
      // 气泡刚出现时给一个短促的弹入，其余时间保持占位。
      if (!unseen && message.classList.contains("sync-unseen")) popBubble(message);
      message.classList.toggle("sync-unseen", unseen);
    }
    for (const track of tracks) {
      track.classList.toggle("is-sending", Number(track.dataset.send) === scenarioStep);
      track.classList.toggle("is-returning", Number(track.dataset.return) === scenarioStep);
    }
  }

  const phases = phasesAtStep(scene, scenarioStep);
  for (const item of phaseItems) item.classList.toggle("is-active", phases.has(Number(item.dataset.phase)));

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
  phaseBar.hidden = !scenarioScenes[index].demo;
  tabIndicator.move(scenarioTabs[index]);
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

  phaseBar.hidden = !scenarioScenes[0].demo;
  renderScenarioPlayback();
}

/* ---------- 导航 ---------- */

function setupNavigation() {
  const top = document.querySelector("[data-top]");
  const toggle = document.querySelector("[data-menu-toggle]");
  const links = document.querySelector("#nav-links");

  if (top) {
    const sync = () => top.classList.toggle("is-scrolled", window.scrollY > 12);
    window.addEventListener("scroll", sync, { passive: true });
    sync();
  }
  const sections = [...links.querySelectorAll('a[href^="#"]')].map(link => [link, document.querySelector(link.hash)]);
  let highlighted;
  const highlight = () => {
    const active = sections.find(([, section]) => {
      const { top, bottom } = section.getBoundingClientRect();
      return top <= 130 && bottom > 130;
    });
    if (highlighted === active?.[0]) return;
    highlighted?.removeAttribute("aria-current");
    highlighted = active?.[0];
    highlighted?.setAttribute("aria-current", "location");
  };
  window.addEventListener("scroll", highlight, { passive: true });
  highlight();

  const setOpen = open => {
    links.classList.toggle("is-open", open);
    toggle.setAttribute("aria-expanded", String(open));
    if (open) links.querySelector("a")?.focus({ preventScroll: true });
  };
  toggle.addEventListener("click", () => setOpen(!links.classList.contains("is-open")));
  links.addEventListener("click", event => {
    if (event.target instanceof Element && event.target.closest("a")) setOpen(false);
  });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && links.classList.contains("is-open")) {
      setOpen(false);
      toggle.focus();
    }
  });
  document.addEventListener("click", event => {
    if (links.classList.contains("is-open") && !top.contains(event.target)) setOpen(false);
  });
  window.matchMedia("(min-width: 1041px)").addEventListener("change", event => {
    if (event.matches) setOpen(false);
  });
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
    renderVersion();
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

for (const element of document.querySelectorAll("[data-icon]")) element.append(createIcon(element.dataset.icon));

const communityCode = document.querySelector("[data-community-code]");
if (communityCode) {
  const codeImage = communityCode.querySelector("img");
  codeImage.src = communityQr;
  communityCode.href = codeImage.src;
}

setupNavigation();
setupScenarios();
setupMap();
const themeToggle = document.querySelector("[data-theme-toggle]");
const syncHero = setupHeroMotion(reducedMotion);
function applyTheme(dark) {
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  themeToggle.setAttribute("aria-pressed", String(dark));
  document.querySelector('meta[name="theme-color"]').content = getComputedStyle(document.documentElement).getPropertyValue("--rr-surface").trim();
  syncHero();
}
// 正式站只允许运行同源脚本，主题的读取与写入都留在这个模块。
function savedDarkMode() {
  try {
    return localStorage.getItem("rabiroute-theme") === "dark";
  } catch {
    return false;
  }
}
applyTheme(savedDarkMode());
themeToggle.addEventListener("click", () => {
  applyTheme(document.documentElement.dataset.theme !== "dark");
  try {
    localStorage.setItem("rabiroute-theme", document.documentElement.dataset.theme);
  } catch { /* Keep this tab's selection. */ }
});
const pauseLogos = document.querySelector("[data-marquee-toggle]");
pauseLogos.addEventListener("click", () => {
  const paused = pauseLogos.getAttribute("aria-pressed") !== "true";
  pauseLogos.setAttribute("aria-pressed", String(paused));
  document.querySelector("[data-marquee-track]").classList.toggle("is-paused", paused);
});
setupReveal();
setupSpotlight();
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
  .finally(renderAll);
