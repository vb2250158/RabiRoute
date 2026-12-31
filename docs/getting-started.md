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

浏览器打开 WebGUI 即完成安装。首页有「最近会话」时，核对电脑、项目和 Agent，点击会话即可继续。也可以按 **Ctrl+K** 搜索会话名。

### 首次连接 Agent

1. 首页还没有会话时，点「打开 Agent 服务」查看已授权的会话。还没连接 Agent 时，点「配置 Agent 端」。
2. 已启用「消息服务」时，点「添加消息端」连接聊天账号。独立账号可以不关联角色。
3. 要按角色投递时，在首页展开「通过角色投递」。也可以从「角色服务 → 角色列表」选中或创建本机角色，再到「角色配置 → 消息连接器」选择目标任务并保存。

更新配套宿主和网页后，启用「消息端发现」，就能从「消息服务」打开账号和聊天记录。管理账号无需创建角色。关闭「角色与人格」后，侧栏显示「连接概览」，消息服务和已启用的语音助手仍可单独打开。

启用「Agent 会话管理」插件并使用支持独立会话的 WebGUI 后，关闭「角色与人格」插件仍能进入「Agent服务」。自定义首页可能隐藏部分选项。也可以从侧栏打开相应服务。若服务缺失，到「插件」核对启用状态和访问权限。

### 从首页找到刚才的会话

1. 按[跑通第一条 Route](user-guide/first-route.md)验证角色投递时，先为 Codex 选择已有会话和工作区。设为主控 Agent 并保存，在「通道检查」中点击 Codex 的「投递测试」会向该会话发送一条带编号的真实消息。
2. 回到首页，打开原会话，核对测试编号。需要排查时，到「Agent服务」检查处理端。
3. 有第二台电脑时，在「我的设备」核对名称和在线状态，再打开[远程控制](user-guide/computer-control.md)。想调整首页或桌面，可先做一张[便签小组件](user-guide/interface-theme.md)。

投递测试无需登录 QQ。定时规则请另行验证。接入 QQ 后，可在 NapCat 卡片管理登录并检查 OneBot 连接。需要重新验证时按卡片提示操作。详见 [NapCat 登录说明](napcat-unattended.md)。

### 打开旧书签

原页面可用时，书签仍打开原页面。没有指定角色的链接可在兼容的会话页面之间切换，保留电脑、会话和共享工作区参数。

指定了角色的链接需要对应的角色页面。看到「插件页面暂不可用」时，确认「角色与人格」插件已启用且有权访问，再点「重新读取插件目录」。链接会保留原角色和来源电脑。

### 检查公开版更新

已有安装先比较当前版本和公开版，本机版本较新时继续使用当前版本。普通用户直接运行上面的安装包。Agent 已有源码时，可用下方命令查看安装位置、当前版本、目标版本及建议操作。追加 `-Install` 会下载、核对 SHA-256 并打开安装向导。自定义目录或便携安装请传 `-InstallRoot`。使用内部渠道的电脑沿用其渠道。

```powershell
.\scripts\Install-PublicWindowsRelease.ps1
```

### 页面只显示了部分数据

打开「设备互联」后，可以先查看已返回的电脑。其他设备暂时离线时，页面会标出上次读到的名称。等设备重新在线并显示为可操作后，再连接它。

如果打开书签后进入「插件恢复」，页面会在目录恢复后尝试回到原位置。遇到权限提示，先确认登录和访问权限，再点「重新读取插件目录」。

在「设置」的「系统」页里，目录和局域网访问分别读取。某一项失败时可以单独重试。生成或轮换访问密钥前，请等局域网设置读取成功。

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
