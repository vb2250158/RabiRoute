import { setupHeroMotion } from "./hero-motion.js";
import adaptersZh from "./media/webgui-adapters-zh.png";
import adaptersEn from "./media/webgui-adapters-en.png";
import devicesZh from "./media/readme-devices-zh.png";
import devicesEn from "./media/readme-devices.png";
import devicesJa from "./media/readme-devices-ja.png";
import workbench from "./media/guide-workbench.png";

import cursorLogo from "./media/brands/cursor.svg";
import openCodeLogo from "./media/brands/opencode.svg";
import geminiLogo from "./media/brands/gemini-cli.png";
import codexLogo from "../src/plugins/io.rabiroute.agent.codex/web/assets/codex.png";
import dshLogo from "./media/brands/dsh.png";
import workBuddyLogo from "../src/plugins/io.rabiroute.agent.workbuddy/web/assets/workbuddy.png";
import antigravityLogo from "../src/plugins/io.rabiroute.agent.antigravity/web/assets/antigravity.png";
import astrbotLogo from "../src/plugins/io.rabiroute.agent.astrbot/web/assets/astrbot.svg";
import copilotLogo from "../src/plugins/io.rabiroute.agent.copilot-cli/web/assets/copilot.svg";
import marvisLogo from "./media/brands/marvis.png";

const brandLogos = {
  "antigravity-cli": antigravityLogo,
  "copilot-cli": copilotLogo,
  "cursor-cli": cursorLogo,
  "gemini-cli": geminiLogo,
  antigravity: antigravityLogo,
  astrbot: astrbotLogo,
  codex: codexLogo,
  dsh: dshLogo,
  marvis: marvisLogo,
  opencode: openCodeLogo,
  workbuddy: workBuddyLogo,
};

// 发布数据单独加载：读取失败时页面其余部分（语言切换、演示、下载）仍然可用。
let agentData = null;
let agentDataState = "loading";

const translations = {
  skip: ["跳到正文", "Skip to content", "本文へ移動"],
  navigation: ["主导航", "Main navigation", "メインナビゲーション"],
  languages: ["切换语言", "Change language", "言語を切り替える"],
  docs: ["文档", "Docs", "ドキュメント"],
  compatibility: ["兼容性", "Compatibility", "対応 Agent"],
  github: ["GitHub", "GitHub", "GitHub"],
  downloads: ["下载", "Download", "ダウンロード"],
  license: ["开源 · 自行托管 · MIT", "Open source · Self-hosted · MIT", "オープンソース · セルフホスト · MIT"],
  headlineFirst: ["让 Agent 连接", "Let Agents connect", "Agent で、"],
  headlineLast: ["我们的一切。", "everything around us.", "身の回りのすべてをつなぐ。"],
  intro: [
    "连起你的聊天、电脑与模型服务。换个设备，回到原来的 Agent 会话接着做。",
    "Connect your chats, computers, and model services. Switch devices and pick up the same agent session.",
    "チャット、PC、モデルサービスをひとつにつなぎます。端末を替えても、元の Agent セッションから作業を続けられます。",
  ],
  downloadWindows: ["下载 Windows 版", "Download for Windows", "Windows 版をダウンロード"],
  watchDemo: ["观看演示", "Watch the demo", "デモを見る"],
  platform: ["Windows x64 · 安装版", "Windows x64 · Installer", "Windows x64 · インストーラー"],
  agentsTitle: ["Agent 适配器", "Agent adapters", "Agent アダプター"],
  agentsCountTail: ["个 Agent 适配器", "agent adapters", "個の Agent アダプター"],
  agentsNote: [
    "主线共收录这些适配器。Windows 发行版 {tag} 已包含 {release} 个，其余 {pending} 个待发布。",
    "Windows release {tag} includes {release}; the other {pending} are available in the main branch.",
    "Windows リリース {tag} には {release} 個が含まれ、残り {pending} 個は main ブランチで公開しています。",
  ],
  agentsNoteAll: [
    "发行版 {tag} 已含全部 {release} 个。",
    "Release {tag} ships all {release} of them.",
    "リリース {tag} に {release} 個すべてが含まれます。",
  ],
  agentBadges: ["代表性 Agent 端", "Featured agent endpoints", "代表的な Agent エンドポイント"],
  viewFullList: ["查看完整兼容列表", "View the full compatibility list", "対応一覧を見る"],
  hideFullList: ["收起兼容列表", "Hide the compatibility list", "一覧を閉じる"],
  filterStatus: ["筛选接入状态", "Filter by status", "対応状況で絞り込む"],
  filterAll: ["全部", "All", "すべて"],
  filterRelease: ["发行版已含", "In this release", "リリース収録"],
  filterVerified: ["已验证", "Verified", "検証済み"],
  filterExperimental: ["实验支持", "Experimental", "実験的"],
  filterStub: ["人工接力", "Manual handoff", "手動引き継ぎ"],
  searchLabel: ["搜索 Agent 名称", "Search agent names", "Agent 名で検索"],
  searchPlaceholder: ["搜索 Agent 名称", "Search agent names", "Agent 名で検索"],
  legendVerified: [
    "已验证：项目内有完整实现、配置入口和自动化契约测试。",
    "Verified: full implementation, configuration entry and automated contract tests in the project.",
    "検証済み：完全な実装、設定入口、自動契約テストがプロジェクト内にあります。",
  ],
  legendExperimental: [
    "实验支持：代码链路和配置入口已存在，真实环境端到端仍需按环境验收。",
    "Experimental: the code path and configuration entry exist; end-to-end still needs verification in your environment.",
    "実験的：実装と設定入口は存在しますが、実環境での端到端検証は別途必要です。",
  ],
  legendStub: [
    "人工接力：只有有限集成，不应视为可靠后台投递。",
    "Manual handoff: limited integration only; not a reliable background delivery.",
    "手動引き継ぎ：限定的な統合のみで、信頼性の高いバックグラウンド配信ではありません。",
  ],
  listEmpty: ["没有匹配的 Agent 端。", "No matching agent endpoints.", "該当する Agent エンドポイントがありません。"],
  listSource: [
    "数据来自仓库的 plugins/profiles/desktop.json 与各适配器清单，数量与列表共用这一份发布数据。",
    "Data comes from the repository's plugins/profiles/desktop.json and each adapter manifest; the count and the list share this one release dataset.",
    "データはリポジトリの plugins/profiles/desktop.json と各アダプターマニフェストから取得し、件数と一覧は同じリリースデータを共有します。",
  ],
  maturityVerified: ["已验证", "Verified", "検証済み"],
  maturityExperimental: ["实验支持", "Experimental", "実験的"],
  maturityStub: ["人工接力", "Manual handoff", "手動引き継ぎ"],
  sessionResume: ["可续接原会话", "Resumes the original session", "元セッションを継続"],
  sessionNew: ["每次新会话", "New session each time", "毎回新規セッション"],
  sessionManual: ["人工接力", "Manual handoff", "手動引き継ぎ"],
  noHost: ["未声明宿主", "No host declared", "ホスト未宣言"],
  releaseIn: ["发行版已含", "In this release", "リリース収録"],
  releasePending: ["主线待发布", "On main, pending release", "main で次版待ち"],
  loading: ["正在读取发布数据…", "Loading release data…", "リリースデータを読み込み中…"],
  loadFailed: ["发布数据读取失败。", "Could not load the release data.", "リリースデータを読み込めませんでした。"],

  scenariosTitle: ["看看 RabiRoute 怎么用", "See RabiRoute in action", "RabiRoute の使い方を見る"],
  scenariosNote: [
    "从手机续接会话，到在电脑上编排任务。以下演示使用示例数据。",
    "Resume a session from your phone, switch computers or run a workflow. The demos use sample data.",
    "スマホで会話を継続したり、別の PC を使ったり、ワークフローを実行したりできます。デモではサンプルデータを使います。",
  ],
  scenarioTabs: ["演示场景", "Demo scenarios", "デモシーン"],
  scenario1Title: ["续接 Agent 会话", "Resume an agent session", "Agent セッションを継続"],
  scenario2Title: ["跨设备查看任务", "Check tasks across devices", "端末をまたいでタスクを確認"],
  scenario3Title: ["在工作台编排任务", "Orchestrate tasks in the workbench", "ワークベンチでタスクを組み立て"],
  scenario1Desc: [
    "手机发消息，电脑上的原会话继续处理，手机看到结果。",
    "Send from your phone; the original session on your computer keeps working and the result comes back.",
    "スマホから送信すると、PC の元セッションが処理を続け、結果が戻ります。",
  ],
  scenario1Step1: ["手机发出「继续刚才的构建检查」", "The phone sends “Continue the build check”", "スマホから「ビルド確認を続行」と送信"],
  scenario1Step2: ["RabiRoute 把消息投进已绑定的 Codex 会话", "RabiRoute delivers it to the bound Codex session", "RabiRoute が紐付け済みの Codex セッションに配信"],
  scenario1Step3: ["原会话在原有上下文里继续处理", "The original session continues with its context", "元セッションが文脈を保ったまま処理"],
  scenario1Step4: ["结果回到手机", "The result returns to the phone", "結果がスマホに戻る"],
  demoMessage: ["继续刚才的构建检查", "Continue the build check", "ビルド確認を続けて"],
  demoReply: ["构建检查完成，0 个错误。", "Build check complete. 0 errors.", "ビルド確認完了。エラーは 0 件です。"],
  demoPcTitle: ["Codex · 构建检查", "Codex · Build check", "Codex · ビルド確認"],
  scenario1Cap: ["查看会话绑定界面", "View the session binding screen", "セッションの紐付け画面を見る"],
  scenario2Desc: [
    "从一台设备找到另一台电脑上的 Agent 会话，打开并查看进展。",
    "Find an agent session on another computer from this device, open it and check its progress.",
    "この端末から別の PC の Agent セッションを探し、開いて進捗を確認します。",
  ],
  scenario2Step1: ["打开设备列表，找到另一台电脑", "Open the device list and find the other computer", "デバイス一覧を開き、別の PC を探す"],
  scenario2Step2: ["选中这台电脑，列出它的 Agent 会话", "Select it and list its agent sessions", "その PC を選び、Agent セッションを一覧表示"],
  scenario2Step3: ["打开会话，查看当前进展", "Open a session and check its progress", "セッションを開いて進捗を確認"],
  scenario2Alt: ["RabiRoute 的设备列表界面", "RabiRoute device list screen", "RabiRoute のデバイス一覧画面"],
  scenario2Cap: ["已连接设备列表界面", "Connected device list", "接続済みデバイス一覧画面"],
  scenario3Desc: [
    "把素材、提示词和生成步骤连起来，运行后看到产物。",
    "Link assets, prompts and generation steps, run them and see the output.",
    "素材・プロンプト・生成手順をつなぎ、実行して成果物を確認します。",
  ],
  scenario3Step1: ["把素材和提示词放到画布", "Place assets and prompts on the canvas", "素材とプロンプトをキャンバスに配置"],
  scenario3Step2: ["连上生成步骤", "Connect the generation steps", "生成手順をつなぐ"],
  scenario3Step3: ["运行，查看产物", "Run it and review the output", "実行して成果物を確認"],
  scenario3Alt: ["RabiRoute 的工作台画布界面", "RabiRoute workbench canvas", "RabiRoute のワークベンチキャンバス"],
  scenario3Cap: ["工作台画布界面", "Workbench canvas", "ワークベンチのキャンバス画面"],
  pause: ["暂停", "Pause", "一時停止"],
  play: ["继续", "Resume", "再開"],
  replay: ["重播", "Replay", "もう一度"],
  scenarioStatus: [
    "场景 {scene}/{scenes} · 步骤 {step}/{steps}",
    "Scenario {scene}/{scenes} · Step {step}/{steps}",
    "シーン {scene}/{scenes} · ステップ {step}/{steps}",
  ],
  paused: ["已暂停", "Paused", "一時停止中"],

  downloadTitle: ["下载 RabiRoute", "Get RabiRoute", "RabiRoute を入手"],
  downloadText: [
    "运行安装向导，从系统托盘打开 RabiRoute。",
    "Run the installer, then open RabiRoute from the system tray.",
    "インストーラーを実行し、システムトレイから RabiRoute を開きます。",
  ],
  releaseTag: ["发行版 {tag}", "Release {tag}", "リリース {tag}"],
  portable: ["便携版", "Portable edition", "ポータブル版"],
  checksums: ["SHA-256 校验", "SHA-256 checksums", "SHA-256 チェックサム"],
  guide: ["安装指南", "Installation guide", "インストールガイド"],
  releases: ["版本记录", "Release notes", "リリースノート"],
  noscript: [
    "本页的兼容列表与演示需要启用 JavaScript 才能显示。下载与文档入口仍可直接使用。",
    "The compatibility list and demos need JavaScript. Download and docs links still work without it.",
    "対応一覧とデモの表示には JavaScript が必要です。ダウンロードとドキュメントはそのまま使えます。",
  ],
  title: [
    "RabiRoute · 让 Agent 连接我们的一切。",
    "RabiRoute · Let Agents connect everything around us.",
    "RabiRoute · Agent で、身の回りのすべてをつなぐ。",
  ],
  description: [
    "把聊天、电脑与模型服务接到正在工作的 Agent。RabiRoute 可自行托管，采用 MIT 开源协议。",
    "Connect your chats, computers, and model services to the agents you already use. Self-hosted and MIT-licensed.",
    "チャット、PC、モデルサービスを AI エージェントにつなぐ、MIT ライセンスのセルフホスト型ツールです。",
  ],
};

const languages = { zh: { index: 0, tag: "zh-CN" }, en: { index: 1, tag: "en" }, ja: { index: 2, tag: "ja" } };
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
      toggle.textContent = translate(open ? "hideFullList" : "viewFullList");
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
