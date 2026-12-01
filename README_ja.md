<!-- docs-language-switch -->
<div align="center">
<a href="./README.md">English</a> | <a href="./README_zh.md">简体中文</a> | 日本語
</div>
<!-- /docs-language-switch -->

# RabiRoute

![RabiRoute mascot connecting communication, smart devices, and desktop automation to Agents](assets/rabiroute-hero-connections.webp)

<h2 align="center">Agent で、身の回りのすべてをつなぐ。</h2>

<p align="center">手元の Agent セッション、複数の PC、モデルサービスをつなぐセルフホスト型プラットフォーム。</p>

<p align="center">
  <a href="https://github.com/vb2250158/RabiRoute/commits/main"><img alt="Last commit" src="https://img.shields.io/github/last-commit/vb2250158/RabiRoute?color=19bfc1"></a>
  <a href="./LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-f2c744"></a>
  <img alt="Status: active development" src="https://img.shields.io/badge/status-active%20development-19bfc1">
  <a href="#コミュニティ"><img alt="QQ グループ：1130935416" src="https://img.shields.io/badge/QQ-1130935416-12b9bf?logo=qq&amp;logoColor=white"></a>
</p>

ノート PC で、昨日失敗したビルドの調査を再開するとします。相談の記録はチャットに、Codex の会話はテスト機に、素材の生成に使う GPU は別の PC にあります。**RabiRoute を使うと、人も Agent も、こうした記録や機器、サービスを一か所から探せます。** 元の会話に続きを送ったり、Agent に履歴を調べてもらい、そのまま対象の PC で作業を進めたりできます。

[使い始める](#使い始める) · [機能一覧](#機能一覧) · [対応状況と拡張](#対応状況と拡張)

<img src="assets/diagrams/connected-work-ja.svg" alt="あなた / 既存の Agent → RabiRoute → 記録を探す / タスクを再開 / 端末を操作" width="100%">

## 使い始める

Windows PC と、すでに開いている Codex Desktop のタスクで配信を試せます。初回の確認にはチャットサービスのアカウントは不要です。

1. [インストールガイド](docs/getting-started_ja.md)に従って Windows 版の本体をインストールします。スタートメニューから RabiRoute を起動し、通知領域のメニューから WebGUI を開きます。ソースから起動する手順も同じガイドにあります。
2. ローカルのペルソナを選ぶか作成します。「ペルソナ設定」でメッセージコネクターを開き、「メッセージルートを追加」が表示されたら先にルートを作成します。Codex を追加して既存のタスクと作業フォルダーを選択し、プライマリ Agent に設定して保存します。
3. チャンネルチェックを開き、Codex ノードの「配信テスト」を選びます。実際にテストメッセージが送られます。**元の Codex の会話に同じテスト番号が表示されたら成功です。** [初回配信の手順](docs/user-guide/first-route_ja.md)

ペルソナごとに計画、メモリ、スキルをまとめられます。チャットやスケジュールを設定すると、選択した Agent に次の作業が届きます。

次に、[別の PC を接続](docs/lan-rabi-agent-bootstrap_en.md)したり、[チャットや定期実行のルール](docs/user-guide/personas-and-rules_ja.md)を設定したりできます。[クライアント一覧（英語）](apps/README_en.md)にはモバイルや音声の入口もあります。

## 機能一覧

画面例は中国語 UI と架空のデータを使用しています。画像を選ぶと原寸で表示できます。

**現在のペルソナ**　[ペルソナ設定](#ペルソナ設定) · [計画とメモリ](#計画とメモリ)

**ローカルサービス**　[ロール一覧](#ロール一覧) · [音声アシスタント](#音声アシスタント) · [ワークベンチ](#ワークベンチ)

**接続サービス**　[メッセージ履歴](#メッセージ履歴) · [デバイス制御](#デバイス制御) · [接続設定](#接続設定) · [モデルサービス](#モデルサービス)

**システム**　[ログ診断](#ログ診断) · [設定](#設定) · [プラグイン](#プラグイン)

## 現在のペルソナ

### ペルソナ設定

チャットや定期実行の条件を選び、担当する Agent、作業フォルダー、既存タスクを指定します。配信テストで宛先を確認できます。

[ペルソナとルールを設定する](docs/user-guide/personas-and-rules_ja.md) · [図解を見る](assets/feature-guide/role-settings-ja.svg)

[![ペルソナ設定の WebGUI 画面例](assets/screenshots/guide-role-settings.png)](assets/screenshots/guide-role-settings.png)

### 計画とメモリ

ペルソナの計画から目標、進捗、関連タスクを確認します。次回も使う決定事項はメモリに残し、後から検索できます。

[計画・メモリとタスクの関係（英語）](docs/plan-and-memory-model_en.md) · [図解を見る](assets/feature-guide/plans-memory-ja.svg)

[![計画とメモリの WebGUI 画面例](assets/screenshots/guide-plans-memory.png)](assets/screenshots/guide-plans-memory.png)

## ローカルサービス

### ロール一覧

ローカルと接続先の PC ごとにペルソナを一覧できます。同じ名前でも所属する PC を確認して設定を開けます。

[ペルソナを探して切り替える](docs/user-guide/interface-and-status_ja.md) · [図解を見る](assets/feature-guide/roles-ja.svg)

[![ロール一覧の WebGUI 画面例](assets/screenshots/guide-roles.png)](assets/screenshots/guide-roles.png)

### 音声アシスタント

マイクに話しかけると音声が文字になり、選択した対話モデルの返答が読み上げられます。会話履歴は音声アシスタントで確認できます。

[音声アシスタントとモデルを設定する（英語）](src/plugins/io.rabiroute.manager.voice-assistant/README_en.md) · [図解を見る](assets/feature-guide/voice-ja.svg)

[![音声アシスタントの WebGUI 画面例](assets/screenshots/guide-voice.png)](assets/screenshots/guide-voice.png)

### ワークベンチ

素材、プロンプト、生成ステップをキャンバスでつなぎ、結果をプロジェクト内で確認します。コマンド、Agent タスク、人による確認も組み込めます。

[キャンバスの作成と実行（英語）](docs/workbench-canvas_en.md) · [図解を見る](assets/feature-guide/workbench-ja.svg)

[![ワークベンチの WebGUI 画面例](assets/screenshots/guide-workbench.png)](assets/screenshots/guide-workbench.png)

## 接続サービス

### メッセージ履歴

キーワードからメッセージ、計画、検索対象のセッションを探し、出典を開けます。PC を選んで元の会話を開いたり、タスク間の配信結果を確認したりできます。

[会話と配信履歴をたどる（英語）](docs/message-history_en.md) · [情報源を指定して検索する（英語）](docs/agent-search-architecture_en.md) · [図解を見る](assets/feature-guide/history-ja.svg)

[![メッセージ履歴の WebGUI 画面例](assets/screenshots/guide-history.png)](assets/screenshots/guide-history.png)

### デバイス制御

オンラインの PC を見つけて手動操作を開始します。Agent も名前やタグで対象を探し、その機器で使える端末、ファイル、デスクトップ操作を利用できます。

[機器を選択し、操作履歴を確認する](docs/user-guide/computer-control_ja.md) · [図解を見る](assets/feature-guide/devices-ja.svg)

[![デバイス制御の WebGUI 画面例](assets/screenshots/guide-devices.png)](assets/screenshots/guide-devices.png)

### 接続設定

別の RabiRoute ホストは RabiLink でペアリングします。PC の操作機能を提供するだけなら軽量コネクターを導入できます。接続済みの機器と共有範囲を管理します。

[別の PC を接続する（英語）](docs/lan-rabi-agent-bootstrap_en.md) · [RabiLink ホストをペアリングする（英語）](docs/rabilink-pc-pairing_en.md) · [図解を見る](assets/feature-guide/connections-ja.svg)

[![接続設定の WebGUI 画面例](assets/screenshots/guide-connections.png)](assets/screenshots/guide-connections.png)

### モデルサービス

接続先と用途を選び、対話・音声・メディア生成のモデルを確認します。ワークベンチでは登録した対話 API を利用でき、別の PC で生成した作品を手元のプロジェクトに戻せます。

[接続先と共有モデルを選ぶ（英語）](docs/video-generation-plugin_en.md) · [リモート音声サービスの利用](docs/user-guide/speech-api_ja.md) · [図解を見る](assets/feature-guide/models-ja.svg)

[![モデルサービスの WebGUI 画面例](assets/screenshots/guide-models.png)](assets/screenshots/guide-models.png)

## システム

### ログ診断

返答が届かないときは、受信イベント、Agent への配信結果、送信記録を順に確認し、どこで止まったかを調べます。

[配信の段階ごとに原因を調べる](docs/user-guide/operations-and-troubleshooting_ja.md) · [図解を見る](assets/feature-guide/diagnostics-ja.svg)

[![ログ診断の WebGUI 画面例](assets/screenshots/guide-diagnostics.png)](assets/screenshots/guide-diagnostics.png)

### 設定

現在のホストのショートカット、保存先、LAN アクセスを設定します。複数の PC を接続しているときは設定対象のホストを確認します。

[ホストの設定項目を確認する（英語）](docs/configuration_en.md) · [テーマとデスクトップ操作](docs/user-guide/interface-and-status_ja.md) · [図解を見る](assets/feature-guide/settings-ja.svg)

[![設定の WebGUI 画面例](assets/screenshots/guide-settings.png)](assets/screenshots/guide-settings.png)

### プラグイン

インストール済みのプラグインと稼働中のバージョンを確認します。更新時はインスタンスのパッケージを切り替え、必要に応じて元に戻せます。

[プラグインを導入・切り替え・復元する](docs/user-guide/plugins_ja.md) · [図解を見る](assets/feature-guide/plugins-ja.svg)

[![プラグインの WebGUI 画面例](assets/screenshots/guide-plugins.png)](assets/screenshots/guide-plugins.png)

## 対応状況と拡張
Windows のインストーラーとソースは個別に公開されます。ダウンロード時はリリースページに記載されたバージョンを確認してください。

| 用途 | 対応範囲 |
| --- | --- |
| チャットからの配信 | QQ（NapCat / OneBot）から Codex Desktop への基本経路は検証済みです。WeChat、WeCom、Feishu や他の Agent の接続条件は[対応表（英語）](docs/current-capabilities_en.md)を参照してください。 |
| デバイスとモデル | 利用できる操作は OS、接続されたサービス、モデルの準備状態によって異なります。Linux Host、モバイル、ウェアラブルについては[クライアント一覧（英語）](apps/README_en.md)と[対応表（英語）](docs/current-capabilities_en.md)にまとめています。 |
| 拡張 | Rabi が接続、役割のコンテキスト、配信記録を管理し、Agent 側がタスクの実行とツールの権限を管理します。プラグインの機能は共通カタログに登録され、HTTP、CLI、MCP から利用できます。[API（英語）](docs/api-reference_en.md) · [アーキテクチャ（英語）](docs/architecture_en.md) |

[ユーザーガイド](docs/user-guide/README_ja.md) · [ドキュメント一覧](docs/README_ja.md) · [変更履歴（英語）](版本更新日志_en.md) · [コントリビューション（英語）](CONTRIBUTING.md)

## コミュニティ

QQ グループ **Rabi的信件整理站**、グループ番号 **1130935416**。設定例の共有や質問、RabiRoute の話題にどうぞ。スマートフォン版 QQ で読み取るか、グループ番号で検索してください。画像をクリックすると高解像度のコードを開けます。

[![RabiRoute コミュニティカード — QQ グループ 1130935416](assets/rabiroute-community-qq.png)](assets/rabiroute-community-qq-qr.png)

## ライセンス

[MIT ライセンス](LICENSE)で公開しています。
