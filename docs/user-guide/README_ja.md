<!-- docs-language-switch -->
<div align="center">
<a href="./README_en.md">English</a> | <a href="./README.md">简体中文</a> | 日本語
</div>
<!-- /docs-language-switch -->

# RabiRoute ユーザーガイド

最初に指定したタスクへテストメッセージを送り、その後で普段使うチャットや端末を接続します。接続、配信先のセッション、配信結果は WebGUI で確認できます。

## はじめて使う

1. 通知領域から WebGUI を開き、左下でサービスの接続状態を確認します。
2. 「ペルソナ設定 → メッセージコネクター」で既存の Codex Desktop タスクを関連付けます。
3. 配信テストを実行し、元のタスクに同じテスト番号が表示されたことを確認します。 [詳しい手順](first-route_ja.md)

## 日常の操作

| やりたいこと | 画面とガイド |
| --- | --- |
| 会話を再開、PC を操作、ホームを設定、ウィジェットを作成 | **ホーム／設定** · [画面と操作](interface-and-status_ja.md) · [テーマとウィジェット](interface-theme_ja.md) |
| QQ などの接続を管理し、グループや個別の会話、転送メッセージを読む | **メッセージサービス** · [メッセージサービスと QQ の履歴](message-services_ja.md) |
| 特定のメッセージを指定タスクに配信する | **ロールサービス → ロール設定 → メッセージコネクター／自動化** · [メッセージルート](routes-and-adapters_ja.md) · [ペルソナとルール](personas-and-rules_ja.md) |
| Agent のプロジェクトや返信を表示し、元のタスクを続ける | **Agent サービス** · [Agent とセッション](agents-and-sessions_ja.md) |
| PC ごとのペルソナ、計画、メモリ、スキルを確認する | **ロールサービス → 計画と記憶** · [スキル](persona-skills_ja.md) · [計画とメモリ（英語）](../plan-and-memory-model_en.md) |
| 別の PC の画面、ターミナル、ファイルを操作する | **デバイス連携** · [PC の操作](computer-control_ja.md) |
| テーマ、プラグイン、スマートホームを設定する | **設定／プラグイン** · [テーマ](interface-theme_ja.md) · [プラグイン](plugins_ja.md) · [スマートホーム](home-devices_ja.md) |

## 接続や配信に問題があるとき

- 未接続や未保存の表示は[画面とステータス](interface-and-status_ja.md)を確認します。
- QQ のメッセージが Agent に届かない場合は[ログとトラブルシューティング](operations-and-troubleshooting_ja.md)でルール、配信先、配信結果を確認します。
- 外部への送信や診断情報の共有に進む前に[安全とデータ](safety-and-data_ja.md)と[サポート](faq-and-support_ja.md)を確認します。

WebGUI の「API リファレンス（開発者）」には稼働中のホストの API が表示されます。[プロジェクト文書](../README_ja.md)から開発資料へ進めます。プラットフォームの状況は[対応状況](../current-capabilities_ja.md)を参照してください。
