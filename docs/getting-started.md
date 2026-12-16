<!-- docs-language-switch -->
<div align="center">
<a href="./getting-started_en.md">English</a> | 简体中文 | <a href="./getting-started_ja.md">日本語</a>
</div>
<!-- /docs-language-switch -->

# 快速开始

想让 Agent 帮你安装？发给它[首次使用的一句话](../INSTALL.md)。它会读完提示词、检查前置，再问你想接入哪个消息端和 Agent。

## Windows 安装包

1. [Windows 安装包](https://rabiroute.cottongame.com/#windows-download) — 点击下载并运行安装向导。若打开 GitHub 发布页，在 **Assets** 选择 `RabiRoute-<版本号>-windows-x64-setup.exe`。
2. 从 Windows 开始菜单打开 **RabiRoute**。
3. 在任务栏通知区域右键点击 RabiRoute 图标，选择 **打开 RabiRoute WebGUI**。如果图标被折叠，先展开隐藏图标。

浏览器打开 WebGUI 即完成安装。接下来可以按[跑通第一条 Route](user-guide/first-route.md)创建角色、绑定 Codex，并用投递编号确认同一个任务收到消息。第一次验证可只用定时触发，QQ 按需接入。绑定 QQ 后可在 NapCat 卡片管理登录并检查 OneBot 连接。需要重新验证时按卡片提示操作。[NapCat 登录说明](napcat-unattended.md)

### 从首页找到刚才的会话

1. 打开「角色服务 → 角色列表」，选中或创建本机角色。在「角色配置 → 消息连接器」中选择目标任务并保存，完成上面的投递测试。
2. 返回首页，在「最近会话」核对电脑、项目和 Agent，打开原会话找到测试编号。没有显示时按 **Ctrl+K** 搜任务名，或到「Agent服务」检查处理端。
3. 有第二台电脑时，在「我的设备」核对名称和在线状态，再打开[远程控制](user-guide/computer-control.md)。想调整首页或桌面，可先做一张[便签小组件](user-guide/interface-theme.md)。

### 检查公开版更新

已有安装先比较当前版本和公开版，本机版本较新时继续使用当前版本。普通用户直接运行上面的安装包。Agent 已有源码时，可用下方命令查看安装位置、当前版本、目标版本及建议操作。追加 `-Install` 会下载、核对 SHA-256 并打开安装向导。自定义目录或便携安装请传 `-InstallRoot`。使用内部渠道的电脑沿用其渠道。

```powershell
.\scripts\Install-PublicWindowsRelease.ps1
```

## Windows 源码启动

先装好 Windows 发布包，并准备 Node.js 22.13+（含 npm）和 .NET 9 SDK。在源码根目录双击 `Start-RabiRoute-FromSource.bat`。脚本构建并通过 Host 切换到源码版，沿用安装版的配置与数据。

启动失败时看 `logs/source-start/`。如果脚本报告依赖锁文件和安装版不一致，先更新到匹配的完整安装包。更多构建方式见 [Windows 桌面启动与完整打包](windows-launcher-and-packaging.md)。

## Linux 源码启动

准备 Node.js 22.13+、npm 和 util-linux 的 `flock`，在源码根目录运行：

```bash
bash Start-RabiRoute-FromSource.sh
```

脚本完成构建并启动 Host 后，运行 `npm run status:linux -- --json`，在浏览器打开返回的 `managerBaseUrl`。只读启动、停止和日志见 [Linux Host](linux-host.md)。Linux 接 QQ 时，先按 [Linux NapCat 指南](napcat-linux.md)用官方脚本或 Docker 安装 NapCat。

## 仅启动后端（开发）

在 Windows 或 macOS 的源码根目录依次运行 `npm ci`、`npm run build`、`npm run start:manager`，然后打开 Manager 本次输出的地址。查看[路由配置](routing-configuration.md)了解手动配置。
