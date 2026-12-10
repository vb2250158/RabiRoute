/* 官网文案与首屏语言判定。
 *
 * 这个文件用普通脚本（不是 ES module），因此可以在 <head> 里同步加载：
 * 浏览器解析完 head 就知道该显示哪种语言，首帧不会出现"先中文再切换"。
 * site.js 是 ES module，从 window.RR_TRANSLATIONS 读取同一份文案，
 * 两边不会出现两套翻译。
 */
window.RR_TRANSLATIONS = {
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
  flowBuild: ["构建检查", "Build check", "ビルド確認"],
  flowDelivery: ["消息投递", "Message delivery", "メッセージ配信"],
  flowSource: ["来源", "Source", "送信元"],
  flowTarget: ["目标", "Destination", "配信先"],
  flowStatus: ["状态", "Status", "状態"],
  flowBound: ["已绑定的 Codex 会话", "Bound Codex session", "紐付け済みの Codex セッション"],
  flowDelivered: ["已投递", "Delivered", "配信済み"],
  flowContext: ["依赖已检查，可以继续构建。", "Dependencies checked. Ready to build.", "依存関係を確認しました。ビルドを続行できます。"],
  flowProcessing: ["沿用当前会话，正在检查构建…", "Continuing the build check in this session…", "このセッションでビルド確認を続行中…"],
  downloadAndroid: ["下载 Android 版", "Download for Android", "Android 版をダウンロード"],
  androidPlatform: ["Android 12+ · ARM64", "Android 12+ · ARM64", "Android 12 以降 · ARM64"],
  flowPhone: ["手机", "Phone", "スマホ"],
  flowRoute: ["RabiRoute 路由", "RabiRoute routing", "RabiRoute ルーティング"],
  flowAgent: ["电脑上的原会话", "Original session on your computer", "PC の元セッション"],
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

window.RR_LANGUAGES = { zh: { index: 0, tag: "zh-CN" }, en: { index: 1, tag: "en" }, ja: { index: 2, tag: "ja" } };

(function () {
  const STORAGE_KEY = "rabiroute-lang";

  function detectLanguage() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved && Object.prototype.hasOwnProperty.call(window.RR_LANGUAGES, saved)) return saved;
    } catch (error) {
      // 存储不可用时按浏览器偏好选择。
    }
    const preferences = navigator.languages && navigator.languages.length
      ? navigator.languages
      : [navigator.language];
    for (const preference of preferences) {
      const base = String(preference || "").toLowerCase().split("-")[0];
      if (Object.prototype.hasOwnProperty.call(window.RR_LANGUAGES, base)) return base;
    }
    return "en";
  }

  function translate(key, language) {
    const entry = window.RR_TRANSLATIONS[key];
    if (!entry) return key;
    return entry[window.RR_LANGUAGES[language].index];
  }

  function applyLanguage(language) {
    const { tag } = window.RR_LANGUAGES[language];
    document.documentElement.lang = tag;
    document.documentElement.dataset.lang = language;
    const title = window.RR_TRANSLATIONS.title[window.RR_LANGUAGES[language].index];
    if (title) document.title = title;
    const description = document.querySelector('meta[name="description"]');
    if (description && window.RR_TRANSLATIONS.description) {
      description.content = window.RR_TRANSLATIONS.description[window.RR_LANGUAGES[language].index];
    }
    // 替换标记文案，让首屏在首帧就是正确的语言。
    for (const element of document.querySelectorAll("[data-copy]")) {
      element.textContent = translate(element.dataset.copy, language);
    }
    for (const element of document.querySelectorAll("[data-label]")) {
      element.setAttribute("aria-label", translate(element.dataset.label, language));
    }
  }

  window.RR_INITIAL_LANGUAGE = detectLanguage();
  // DOM 就绪后再替换文案，保证首帧绘制前就完成语言切换。
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => applyLanguage(window.RR_INITIAL_LANGUAGE));
  } else {
    applyLanguage(window.RR_INITIAL_LANGUAGE);
  }
})();
