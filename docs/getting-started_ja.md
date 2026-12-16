<!-- docs-language-switch -->
<div align="center">
<a href="./getting-started_en.md">English</a> | <a href="./getting-started.md">简体中文</a> | 日本語
</div>
<!-- /docs-language-switch -->

# はじめに

Agent に初回インストールを依頼する場合は、[インストール案内（英語）](../INSTALL_en.md)の初回利用向けの文を送ってください。Agent が手順を読み、前提条件を確認してから、接続したいメッセージ端と Agent を尋ねます。

## Windows にインストールする

1. [Windows インストーラー](https://rabiroute.cottongame.com/#windows-download) — セットアップをダウンロードして実行します。GitHub のリリースページが開いた場合は、**Assets** の `RabiRoute-<バージョン>-windows-x64-setup.exe` を選びます。
2. Windows のスタートメニューから **RabiRoute** を開きます。
3. 通知領域の RabiRoute アイコンを右クリックし、**RabiRoute WebGUI を開く**（打开 RabiRoute WebGUI）を選びます。アイコンが見当たらない場合は、隠れているインジケーターを表示します。

ブラウザーに WebGUI が開いたら、[最初のルートを動かす](user-guide/first-route_ja.md)に従ってロールを作成し、Codex のタスクを紐付けます。送信テストの ID がそのタスクに届いたことを確認してください。まずは定期トリガーで試せます。QQ を使う場合は、アカウントを紐付け、NapCat カードでログインと OneBot の接続状態を確認します。再認証が必要なときはカードの案内に従ってください。[NapCat のログインガイド（英語）](napcat-unattended_en.md)

### ホームから会話を開く

1. 「ロールサービス → ロール一覧」でローカルのロールを選択または作成します。「ロール設定 → メッセージコネクター」で既存タスクを選び、保存して配信をテストします。
2. ホームの最近の会話で PC、プロジェクト、Agent を確認します。元の会話にテスト ID が表示されます。見つからない場合は **Ctrl+K** で名前を検索するか、Agent サービスで確認します。
3. 別の PC は名前とオンライン状態を確認してから[遠隔操作](user-guide/computer-control_ja.md)を始めます。[デスクトップのメモを作成](user-guide/interface-theme_ja.md)して外観も変更できます。

### Windows 公開版の更新を確認する

手元のバージョンが公開版より新しければそのまま使用します。通常は上のインストーラーを実行します。ソースを取得済みの Agent は次のコマンドでインストール先、現在のバージョン、公開版と推奨操作を確認できます。`-Install` を付けると SHA-256 を照合してセットアップを開きます。独自の場所やポータブル版は `-InstallRoot` で指定します。内部更新チャネルを設定している場合はそのチャネルを使用してください。

```powershell
.\scripts\Install-PublicWindowsRelease.ps1
```

## Windows でソースから起動する

先に Windows 版をインストールし、Node.js 22.13 以降（npm を含む）と .NET 9 SDK を用意します。ソースのルートにある `Start-RabiRoute-FromSource.bat` をダブルクリックします。設定とデータを引き継いだまま、スクリプトがビルドして Host 経由で切り替えます。

起動に失敗した場合は `logs/source-start/` を確認します。依存関係のロックファイルがインストール済みのバージョンと合わない場合は、まず対応するインストーラーで更新してください。別のビルド方法は [Windows の起動とパッケージ作成（英語）](windows-launcher-and-packaging_en.md)を参照してください。

## Linux でソースから起動する

Node.js 22.13 以降、npm、util-linux の `flock` を用意し、ソースのルートで次を実行します。

```bash
bash Start-RabiRoute-FromSource.sh
```

ビルドと Host の起動が完了したら、`npm run status:linux -- --json` を実行し、表示された `managerBaseUrl` をブラウザーで開きます。読み取り専用での起動、停止、ログについては [Linux Host（英語）](linux-host_en.md)を参照してください。QQ を使う場合は、[Linux の NapCat ガイド（英語）](napcat-linux_en.md)に従って、公式スクリプトまたは Docker で NapCat を先にインストールします。

## 開発用にバックエンドだけを起動する

Windows または macOS のソースのルートで、`npm ci`、`npm run build`、`npm run start:manager` を順に実行し、Manager が出力する URL を開きます。手動設定は [ルーティング設定（英語）](routing-configuration_en.md)を参照してください。
