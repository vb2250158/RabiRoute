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

[使い始める](#使い始める) · [別の PC を接続する（英語）](docs/lan-rabi-agent-bootstrap_en.md) · [対応状況（英語）](docs/current-capabilities_en.md)

## 接続した PC を見渡す

「デバイス制御」を開くと、ローカルの PC とリモートの PC、それぞれの接続状態が分かります。一覧から手動操作を開始できます。Agent も名前やタグで対象を探し、その機器で利用できる端末、ファイル、デスクトップ操作を使えます。誰がいつどの機器を操作したかは履歴で確認できます。[デバイス操作ガイド](docs/user-guide/computer-control_ja.md)

![サンプルの機器一覧。用途、OS、オンライン状態、手動操作の入口が並ぶ](assets/screenshots/readme-devices-ja.png)

*サンプルの機器一覧。GPU ワークステーションとテスト機はオンライン、Mac ビルド機はオフラインです。*

## 手掛かりから元の作業に戻る

「昨日ビルドに失敗した」ことだけ覚えていたら、まずキーワードで検索します。検索対象には、参照できるメッセージ、計画、メモリ、機器が含まれます。結果には出典が付き、元の記録を開いたり、利用できる操作を確認したりできます。どの情報源を検索できたかも画面に表示されます。[統合検索（英語）](docs/agent-search-architecture_en.md)

![架空の記録を検索し、キーワードに一致する結果と出典を表示した例](assets/screenshots/readme-search-ja.png)

画面のデータは架空のものです。一つの検索語でグループのメッセージ、Agent セッション、計画が見つかります。

対象の PC が分かったら、「メッセージ履歴」の Agent セッション一覧でそのノードを選びます。そこで参照できる会話を開き、元のタスクに続きを送れます。Agent 間の配信履歴では、やり取りしたタスクと配信結果を確認できます。[メッセージ履歴（英語）](docs/message-history_en.md)

<p align="center"><img src="assets/diagrams/connected-work-ja.svg" alt="記録を探し、元のタスクに戻り、対象機器を操作するまで" width="720"></p>

<details>
<summary>タスク間のやり取りを見る（中国語の画面例）</summary>

架空のリリースタスクがインストーラーとリソースの確認を依頼し、二つのタスクから結果を受け取ります。

![タスク間のやり取りを見る（中国語の画面例）](assets/screenshots/readme-history.png)

</details>

## 別の PC のモデルを使う

手元のワークベンチでプロジェクトを作成し、モデルを共有している認証済みの PC と、利用するモデルを選びます。動画生成なら、その PC に入力素材を渡して推論を実行します。完成した動画は手元のプロジェクトに戻り、プレビューやダウンロードができます。テキストノードでは登録済みのチャット API も使えます。[モデル共有とメディア生成（英語）](docs/video-generation-plugin_en.md)

<p align="center"><img src="assets/diagrams/remote-inference-ja.svg" alt="手元のプロジェクトから別の PC に素材を送り、完成した作品を受け取る流れ" width="720"></p>

モデルサービスで接続先を切り替えると、その PC が共有するモデルを確認できます。画面は架空の Studio GPU が提供する音声合成モデルの一覧です。

![サンプルの Studio GPU で共有された音声合成モデルの一覧](assets/screenshots/readme-models-ja.png)

キャンバス上でコマンド、Agent のタスク、生成処理、人による確認をつなぐと、同じ手順を繰り返し実行できます。[ワークベンチのキャンバス（英語）](docs/workbench-canvas_en.md)

## 使い始める

Windows PC と、すでに開いている Codex Desktop のタスクで配信を試せます。初回の確認にはチャットサービスのアカウントは不要です。

1. [インストールガイド](docs/getting-started_ja.md)に従って Windows 版の本体をインストールします。スタートメニューから RabiRoute を起動し、通知領域のメニューから WebGUI を開きます。ソースから起動する手順も同じガイドにあります。
2. ローカルのペルソナを選ぶか作成します。「ペルソナ設定」でメッセージコネクターを開き、「メッセージルートを追加」が表示されたら先にルートを作成します。Codex を追加して既存のタスクと作業フォルダーを選択し、プライマリ Agent に設定して保存します。
3. チャンネルチェックを開き、Codex ノードの「配信テスト」を選びます。実際にテストメッセージが送られます。**元の Codex の会話に同じテスト番号が表示されたら成功です。** [初回配信の手順](docs/user-guide/first-route_ja.md)

ペルソナごとに計画、メモリ、スキルをまとめられます。チャットやスケジュールを設定すると、選択した Agent に次の作業が届きます。

次に、[別の PC を接続](docs/lan-rabi-agent-bootstrap_en.md)したり、[チャットや定期実行のルール](docs/user-guide/personas-and-rules_ja.md)を設定したりできます。[クライアント一覧（英語）](apps/README_en.md)にはモバイルや音声の入口もあります。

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
