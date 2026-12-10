(() => {
  const translations = {
    skip: ["跳到正文", "Skip to content", "本文へ移動"],
    navigation: ["主导航", "Main navigation", "メインナビゲーション"],
    languages: ["切换语言", "Change language", "言語を切り替える"],
    features: ["功能", "Features", "機能"],
    downloads: ["下载", "Download", "ダウンロード"],
    docs: ["文档", "Docs", "ドキュメント"],
    license: ["开源 · 自行托管", "Open source · Self-hosted", "オープンソース · セルフホスト"],
    headlineFirst: ["让 Agent 连接", "Connect your agents", "AI エージェントを"],
    headlineLast: ["你身边的一切", "to your world.", "あなたの環境につなぐ"],
    intro: [
      "把聊天、电脑和模型服务接到正在工作的 Agent。换个设备，也能回到原来的会话继续。",
      "Connect your chats, computers, and model services to the agents you already use. Pick up the same conversation from another device.",
      "チャット、PC、モデルサービスを、使い慣れた AI エージェントにつなぎます。端末を替えても、同じ会話から作業を続けられます。",
    ],
    downloadWindows: ["下载 Windows 版", "Download for Windows", "Windows 版をダウンロード"],
    source: ["查看源码", "View source", "ソースコードを見る"],
    architecture: ["Windows x64 · 安装版", "Windows x64 · Installer", "Windows x64 · インストーラー"],
    featureTitle: ["在常用的设备上，继续手头的任务", "Keep working across your devices", "いつもの端末で、作業の続きを"],
    featureChatTitle: ["让消息回到原会话", "Keep the conversation going", "同じ会話にメッセージを送る"],
    featureChat: [
      "把聊天或定时消息送进已绑定的 Codex 等 Agent 会话，在原来的上下文里接着做。",
      "Route chat or scheduled messages to a connected Codex or other agent session and keep the context.",
      "チャットや予約メッセージを、連携済みの Codex などのエージェント会話に送り、文脈を引き継げます。",
    ],
    featureDeviceTitle: ["连上另一台电脑", "Reach another computer", "別の PC につなぐ"],
    featureDevice: [
      "找到已连接的电脑，按设备支持的能力使用桌面、终端和文件。",
      "Find a connected computer and use its desktop, terminal, or files where supported.",
      "接続済みの PC を探し、対応するデスクトップ、ターミナル、ファイルを利用できます。",
    ],
    featureModelTitle: ["在工作台编排任务", "Build a workflow", "ワークフローを組み立てる"],
    featureModel: [
      "在画布上串联素材、提示词和生成步骤，再查看运行结果。",
      "Link assets, prompts, and generation steps on a canvas, then review the output.",
      "キャンバス上で素材、プロンプト、生成の手順をつなぎ、実行結果を確認できます。",
    ],
    productTitle: ["从一条消息开始", "Start with one message", "まずはテストメッセージから"],
    productText: [
      "选择一个已有的 Agent 会话，发送第一条测试消息，在原会话里看到它到达。",
      "Choose an existing agent session and send a test message. Watch it arrive in the original conversation.",
      "既存のエージェント会話を選び、テストメッセージを送信します。元の会話で受信を確認できます。",
    ],
    screenshot: ["RabiRoute 角色设置与消息路由界面", "RabiRoute role settings and message routes", "RabiRoute のロール設定とメッセージルート"],
    firstRoute: ["配置第一条路由", "Set up your first route", "最初のルートを設定する"],
    downloadTitle: ["下载 RabiRoute", "Get RabiRoute", "RabiRoute を入手"],
    downloadText: [
      "运行安装向导，从系统托盘打开 RabiRoute。",
      "Run the installer, then open RabiRoute from the system tray.",
      "インストーラーを実行し、システムトレイから RabiRoute を開きます。",
    ],
    portable: ["便携版", "Portable edition", "ポータブル版"],
    checksums: ["SHA-256 校验", "SHA-256 checksums", "SHA-256 チェックサム"],
    guide: ["安装指南", "Installation guide", "インストールガイド"],
    releases: ["版本记录", "Release notes", "リリースノート"],
    title: [
      "RabiRoute · 让 Agent 连接你身边的一切",
      "RabiRoute · Connect your agents to your world",
      "RabiRoute · AI エージェントをあなたの環境につなぐ",
    ],
    description: [
      "把聊天、电脑与模型服务接到正在工作的 Agent。RabiRoute 可自行托管，采用 MIT 开源协议。",
      "Connect your chats, computers, and model services to the agents you already use. Self-hosted and MIT-licensed.",
      "チャット、PC、モデルサービスを AI エージェントにつなぐ、MIT ライセンスのセルフホスト型ツールです。",
    ],
  };

  const languages = { zh: { index: 0, tag: "zh-CN" }, en: { index: 1, tag: "en" }, ja: { index: 2, tag: "ja" } };
  const repository = "vb2250158/RabiRoute";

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
      // Browser preferences still work when storage is unavailable.
    }
    return browserLanguage();
  }

  function applyLanguage(language) {
    const { index, tag } = languages[language];
    document.documentElement.lang = tag;
    document.title = translations.title[index];
    document.querySelector('meta[name="description"]').content = translations.description[index];

    for (const element of document.querySelectorAll("[data-copy]")) {
      element.textContent = translations[element.dataset.copy][index];
    }
    for (const element of document.querySelectorAll("[data-label]")) {
      element.setAttribute("aria-label", translations[element.dataset.label][index]);
    }
    for (const image of document.querySelectorAll("[data-alt]")) {
      image.alt = translations[image.dataset.alt][index];
    }
    for (const link of document.querySelectorAll("[data-doc]")) {
      const suffix = language === "zh" ? "" : "_" + language;
      link.href = "https://github.com/" + repository + "/blob/main/" + link.dataset.doc + suffix + ".md";
    }
    for (const button of document.querySelectorAll("[data-language]")) {
      button.setAttribute("aria-pressed", String(button.dataset.language === language));
    }
  }

  applyLanguage(savedLanguage());
  for (const button of document.querySelectorAll("[data-language]")) {
    button.addEventListener("click", () => {
      const language = button.dataset.language;
      applyLanguage(language);
      try {
        localStorage.setItem("rabiroute-lang", language);
      } catch {
        // The selected language still applies to the current page.
      }
    });
  }

  async function resolveWindowsDownloads() {
    try {
      const response = await fetch("https://api.github.com/repos/" + repository + "/releases/latest", { credentials: "omit" });
      if (!response.ok) return;
      const release = await response.json();
      const tag = release.tag_name;
      if (release.draft || release.prerelease || typeof tag !== "string" || !/^v\d+\.\d+\.\d+$/.test(tag) || !Array.isArray(release.assets)) return;

      const prefix = "RabiRoute-" + tag.slice(1) + "-windows-x64";
      const names = { setup: prefix + "-setup.exe", portable: prefix + "-portable.zip", checksums: "SHA256SUMS.txt" };
      for (const link of document.querySelectorAll("[data-asset]")) {
        const name = names[link.dataset.asset];
        const url = "https://github.com/" + repository + "/releases/download/" + tag + "/" + name;
        if (release.assets.some(asset => asset.name === name && asset.browser_download_url === url)) {
          link.href = url;
        }
      }
    } catch {
      // Keep the verified release assets linked in the document.
    }
  }

  resolveWindowsDownloads();
})();
