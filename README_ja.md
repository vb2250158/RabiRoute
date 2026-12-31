<!-- docs-language-switch -->
<div align="center">
<a href="./README.md">English</a> | <a href="./README_zh.md">简体中文</a> | 日本語
</div>
<!-- /docs-language-switch -->

# RabiRoute

![Agent の会話、PC、モデルサービスをつなぐ RabiRoute](assets/rabiroute-hero-connections.webp)

<h2 align="center">Agent で、身の回りのすべてをつなぐ。</h2>

<p align="center">手元の Agent セッション、PC、モデルサービスをつなぐセルフホスト型プラットフォーム。</p>

<p align="center">
  <a href="https://github.com/vb2250158/RabiRoute/commits/main"><img alt="Last commit" src="https://img.shields.io/github/last-commit/vb2250158/RabiRoute?color=19bfc1"></a>
  <a href="./LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-f2c744"></a>
  <img alt="Status: active development" src="https://img.shields.io/badge/status-active%20development-19bfc1">
  <a href="#コミュニティ"><img alt="QQ グループ：1130935416" src="https://img.shields.io/badge/QQ-1130935416-12b9bf?logo=qq&amp;logoColor=white"></a>
</p>

**[公式サイト](https://rabiroute.cottongame.com/)** · [Windows 版をダウンロード](https://github.com/vb2250158/RabiRoute/releases/latest) · [初回配信を試す](#使い始める) · [デモを見る](https://rabiroute.cottongame.com/#scenarios) · [ドキュメント](docs/README_ja.md)

スマートフォンから「さっきのビルド確認を続けて」と送ると、RabiRoute が作業中の Codex セッションに届けます。返信経路も設定しておくと、結果をスマートフォンで受け取れます。

## 使い始める

Windows PC を 1 台用意し、既存の Codex Desktop タスクにテストメッセージを送ります。チャットサービスのアカウントは不要です。

1. [最新リリース](https://github.com/vb2250158/RabiRoute/releases/latest)から Windows x64 インストーラー（`*.exe`）をダウンロードします。インストール後、スタートメニューから RabiRoute を起動し、通知領域のメニューから WebGUI を開きます。
2. Codex Desktop を開いたまま、**Agent サービス**でアクセス権のある PC を選びます。既存の Codex セッションを開き、作業フォルダーと直近のメッセージを確認します。
3. 番号を付けた短いテストメッセージを送信します。**元の Codex の会話に同じ番号が表示されたら、配信は成功です。**

チャットからタスクに自動転送するには、**メッセージサービス**でアカウントを接続し、自動化ルールを設定します。ペルソナを使う場合は、[ペルソナ経由で配信する手順](docs/user-guide/first-route_ja.md)でプライマリ Agent の設定とチャンネルの確認方法を参照してください。

[初回配信の手順とトラブルシューティング](docs/user-guide/first-route_ja.md) · [ソースから起動する](docs/getting-started_ja.md) · [Agent にインストールや更新を依頼する（英語）](INSTALL_en.md)

## 日常の作業

ホームで会話の続きや返信待ちを開き、オンラインの PC に接続できます。実行する PC と Agent は元のままです。**Ctrl+K** で会話、プロジェクト、デバイス、機能を検索します。

- [ホームとサイドバー](docs/user-guide/interface-and-status_ja.md)でメニューを並べ替えます。隠した項目は「すべての機能」から開けます。
- 「設定 → デスクトップ」でホームとメニューを編集できます。[テーマとウィジェット](docs/user-guide/interface-theme_ja.md)では、「外観」で壁紙に色を合わせる方法や「テーマ工房」でテーマを試す手順、メモや時計、記念日、写真フレームの作り方を紹介します。[テーマの共有（英語）](themes/README_en.md) · [ウィジェットの共有（英語）](widgets/README_en.md)

## 画面プレビュー

[![RabiRoute WebGUI のメッセージサービス。左にナビゲーション、右にサンプルの会話が表示されています](assets/readme-preview/message-services-ja.webp)](assets/readme-preview/message-services-ja.webp)

WebGUI にサンプルの会話、ペルソナ、端末を読み込んで表示したプレビューです。

| ナビゲーション | ページと用途 |
| --- | --- |
| サービス | **ロールサービス → ロール設定**でメッセージルートと Agent を関連付けます。**計画と記憶**では目標、タスクの進捗、後から検索したい決定を管理します。 [ペルソナとルール](docs/user-guide/personas-and-rules_ja.md) · [計画とメモリ（英語）](docs/plan-and-memory-model_en.md) |
| サービス | **メッセージサービス**で接続と会話履歴を確認できます。**モデルサービス**でモデルを選択します。**ロールサービス**から各 PC のペルソナや音声アシスタントを開けます。 [メッセージルート](docs/user-guide/routes-and-adapters_ja.md) · [会話履歴（英語）](docs/message-history_en.md) · [Agent とセッション](docs/user-guide/agents-and-sessions_ja.md) |
| 日常 | **ワークベンチ**で生成ワークフローを実行します。**デバイス連携**で PC やスマートフォンに接続し、対応する端末でターミナル、ファイル、デスクトップを操作できます。**Agent サービス**で元のセッションを開けます。 [ワークベンチ（英語）](docs/workbench-canvas_en.md) · [PC の操作](docs/user-guide/computer-control_ja.md) · [モデルサービス（英語）](docs/model-service-api_en.md) |
| システム | **ログと診断**で配信や動作上の問題を追跡します。**設定**でホストの動作を調整し、**プラグイン**で拡張機能を管理します。 [ログとトラブルシューティング](docs/user-guide/operations-and-troubleshooting_ja.md) · [設定（英語）](docs/configuration_en.md) · [プラグイン](docs/user-guide/plugins_ja.md) |

## 対応状況

ソースコードのバージョンは `0.15.273` です。インストーラーのバージョンは[リリースページ](https://github.com/vb2250158/RabiRoute/releases/latest)で確認できます。開発は継続中です。QQ（NapCat / OneBot）から Codex Desktop への配信は検証済みです。その他の Agent や端末の対応状況は[機能一覧](docs/current-capabilities_ja.md)を参照してください。

[ユーザーガイド](docs/user-guide/README_ja.md) · [ドキュメント一覧](docs/README_ja.md) · [変更履歴（英語）](版本更新日志_en.md)

## リポジトリの構成

メッセージを受信すると、RabiRoute はペルソナのルーティングルールに従ってコンテキストを追加し、配信を記録します。Agent アダプターは既存のセッションに届け、Agent ホストが実行します。返信経路を設定しておくと、結果を指定したチャネルで受け取れます。

| ソース | 役割 |
| --- | --- |
| [`src/`](src/) | Manager、Gateway のルーティング、配信記録、プラグイン基盤。 |
| [`src/plugins/`](src/plugins/) · [`plugins/`](plugins/) | メッセージ端、Agent アダプター、各サービスの実装。プラグイン SDK、カタログ、既定のプロファイル。 |
| [`ribiwebgui/`](ribiwebgui/) · [`desktop/`](desktop/) | WebGUI と共有 UI コンポーネント、Windows Host・ランチャー・通知領域。プラグインからページを追加できます。 |
| [`apps/`](apps/README_en.md) · [`packages/`](packages/README_en.md) | RabiLink モバイル、リモート Rabi Agent、Rabi MCP サーバーなどの独立アプリと、共有 SDK・API 仕様。 |
| [`site/`](site/) · [`docs/`](docs/README_ja.md) · [`examples/`](examples/README_en.md) | 公式サイト、利用・開発ドキュメント、設定例。 |

Agent やツールは HTTP、CLI、MCP から機能を検索して呼び出せます。[アーキテクチャ（英語）](docs/architecture_en.md) · [ソース構成（英語）](docs/project-function-map_en.md) · [API リファレンス（英語）](docs/api-reference_en.md) · [コントリビューションガイド（英語）](CONTRIBUTING.md)

## コミュニティ

QQ グループ **Rabi的信件整理站**、グループ番号 **1130935416**。設定例の共有や質問、RabiRoute の話題にどうぞ。スマートフォン版 QQ で読み取るか、グループ番号で検索してください。画像をクリックすると高解像度のコードを開けます。

[![RabiRoute コミュニティカード — QQ グループ 1130935416](assets/rabiroute-community-qq.png)](assets/rabiroute-community-qq-qr.png)

## ライセンス

[MIT ライセンス](LICENSE)で公開しています。
