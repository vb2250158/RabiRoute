---
name: rabiroute-build
description: 构建、实装和验收 RabiRoute。用于更新到最新、补装已验收改动、核对全部插件和多机同步，按实际安装选择宿主、插件、Web、中转或节点的交付入口。
---

# RabiRoute 打包与部署

## 交付与实装

用户要求安装或更新时，先读[安装更新规范](../../INSTALL.md)，核对实际机器、渠道和目标。稳定版采用该渠道已发布的产物，明确要求最新源码时沿[拉取流程](../rabi-github-pull/SKILL.md)核对远端并合并。首次安装、原配置升级与失败恢复见[发布验收规范](../../docs/windows-launcher-and-packaging.md#安装包发布与使用端验收)。

实现功能、修 Bug 或调界面时，按影响核对本机、中转和节点，只替换有差量的部分。远端完整主机按用户明确要求处理。遵守用户限定的范围、暂停和生产授权。

1. **列全目标。** 通过设备目录核对每台电脑、执行实例和安装根，区分完整主机和轻量节点。更新到最新、全部插件、多机或恢复中断时，按[逐机更新与插件核对](references/update-audit.md)保存升级前清单。每台核对原选装组件、固定和停用项。Git 已同步、安装器返回保留、宿主已启动时，也检查插件和实际资源。
2. **并行准备，按归属切换。** 独立核对 Git、活动版本、依赖和候选。每项记录冻结输入、包摘要、验证和回退入口。共享索引与同一目标的正式切换各由一人执行。通过原任务核对在途操作、未确认回执与交接后的新改动。输入一致时复用有效证据，变更后只重验受影响项。
3. **按下表选择最小发布单元。** 候选在独立端口、进程、数据和测试配置中实际启动，核对接口、依赖、资源与正常退出。`requires_review` 先查原请求和阻塞文件，能独立发布就以活动包的对应源码合入已验收差量。`requires_switch` 或确需换代时，先交付可独立验收项，再合并必须切换的改动。切前确认现场未变化、任务已安全交接、回退可用。
4. **采用后逐项回读。** 同时核对选版、实际运行包哈希、初始化、旧激活退出、Web 和原使用场景。启用项和停用项分别验收，未通过或离线项单列，不阻塞无关更新。授权允许时在安装版入口验收界面。工具或硬件受限时分别记录 HTTP、视觉及真机覆盖。切换超时先核对原操作，失败先恢复可用版本，再沿[生命周期故障恢复](../source-hot-patch-development/SKILL.md#生命周期故障恢复)隔离修复和复验。
5. **分别核实实装与送达。** 回读后按[提交规范](../rabi-github-submit/SKILL.md#workflow)精确提交、普通推送并核对远端 SHA。区分已合并、已构建、已安装、已运行与已验收。纯文档和测试按实际影响验证。已安装技能先按[技能分发流程](../../docs/project-skill-distribution.md#用户级技能与宿主分工)同步并回读实际加载路径。

## 按变更选择发布入口

基于当前 Host 安装版本、Manager PID、应用代际、目标组件版本和冻结差量逐项选路，完成采用和回读。

| 本次变更 | 实装入口 |
| --- | --- |
| 兼容插件及其页面 | [单包构建、导入和原实例选版](../../docs/plugin-source-layout.md#版本与构建)，回读运行包哈希和行为。 |
| Web 壳或随页资源 | [Web 热补丁](../../docs/web-hot-patches.md)，回读根 HTML 和资源 hash。 |
| Qt 托盘及托盘内桌宠 | [托盘单独换版](https://github.com/vb2250158/RabiRoute/blob/main/desktop/tray-task-window/README.md#托盘单独换版)，回读新托盘 PID 和原应用代。 |
| 共享后端 | [源码热补丁](../source-hot-patch-development/SKILL.md#按边界交付)，按已安装版能力验证兼容性和状态迁移，回读实际 revision。 |
| RabiLink 中转服务 | [Relay 部署入口](../../docs/rabilink-relay-server.md#启动与接入)，回读服务版本、公网 `/health`、连接目录和受影响的中转链路。 |
| 远端 Rabi Agent 节点 | [节点签名发布与更新](../../docs/lan-rabi-agent-bootstrap.md#安装与发布)，逐节点以原身份回读活动版本或发布摘要、重连状态及目标能力。 |

联动更新按接口兼容顺序发布。节点依赖新的中转合同或签名发布时，先验证中转服务和签名发布入口，再验收节点采用。

编译失败先修候选，受环境注入影响时定位变量并用支持的构建环境重试。需要切换 Host 时记录受影响文件、兼容诊断、进程和回退版本。

`Publish-RabiRouteDeveloperCandidate.ps1` 会更新安装指针并重启整代，即使复用 Host Core 和托盘构建。只在明确要求整代更新或已证实必须切代时使用；多个必须切代的改动用同一候选合并验收。完整安装包和首次安装按对应交付合同执行。

## 构建组成

| 部分 | 源目录 | 输出 | 命令 |
|------|--------|------|------|
| 后端（Node.js） | `src/` | `dist/manager.js` | `npm run build:backend` |
| 前端（Vue/Vite） | `ribiwebgui/src/` | `ribiwebgui/dist/` | `npm run webgui:build` |
| 全量构建 | 两者 | 两者 | `npm run build` |

**重要**：正式 Windows 验收必须用本机磁盘上的构建副本和输出目录；NAS 只保存源码，不能承载构建中间物或运行进程。

## 场景对应命令

构建验证与运行激活分别处理。按实际改动选包、构建 Web 或构建独立客户端。共享后端、宿主依赖和完整包使用 `npm run build`。在当前运行基线上验证候选并回读活动组件和目标行为。

共享后端按[源码热补丁工作流](../source-hot-patch-development/SKILL.md)准备不可变候选，通过完整性、兼容性和状态迁移校验后热替换，再回读活动版本与原场景。原生热补丁沿用现有发现和校验流程。当前运行版缺少热补丁覆盖时，按上面的切换流程推进本次实装，并由原维护 owner 跟进覆盖缺口。

发布端需要制作完整安装包或 portable 包时，执行完整打包与对应安装验收。候选准备期间保留旧服务；需要进程切换时按下方边界处理。

### 发布端完整打包与安装验收
```powershell
& "<repo>\scripts\build-windows-release.ps1"
```

### 仅前端构建
```powershell
cmd /c "cd /d <repo> && npm run webgui:build"
```
该命令只生成前端产物；运行激活按 Web 热补丁合同验收。明确交付安装包时另走完整打包。

### 兼容插件或独立 Android 客户端

插件沿[原生与 Web 选包构建](../../docs/web-hot-patches.md#独立插件-web-资源包)生成候选，在当前 Manager 验证导入、选版、运行包哈希和回滚。带 Web 资源的插件使用当前 Web 壳的 runtime manifest。

Android 精简手机包使用[独立 APK 导出入口](https://github.com/vb2250158/RabiRoute/blob/main/apps/rabi-mobile-android/README.md#构建)。对应 APK 用 Gradle `versionCode` 标识，通过导出 JSON 核对签名、体积和 SHA-256，再按需要验收目标设备。

### 仅后端构建
```powershell
cmd /c "cd /d <repo> && npm run build:backend"
```
该命令只生成后端产物；不替代项目要求的完整构建，也不隐含重启。运行激活按源码热补丁工作流处理。


### Windows 安装包和启动入口

Windows 完整包包含 Manager、PySide6 Qt 任务面板和系统托盘。仅更新托盘时使用独立托盘包。

启动方式（只启动本机已安装的唯一 Host）：
```powershell
Start-Process "$env:LOCALAPPDATA\Programs\RabiRoute\RabiRouteHost.exe" -WindowStyle Hidden
```

查询当前代状态和动态 Manager 地址：
```powershell
& "$env:LOCALAPPDATA\Programs\RabiRoute\RabiRouteHost.exe" --command status --json | Out-String
```

源码仓库不提供生产启动兼容入口。源码开发使用 `npm run dev`；Windows 安装器或 portable 包验收必须先在本机磁盘构建发行包，再启动构建或安装目录里的 `RabiRouteHost.exe`。不要为普通热补丁验收启动第二个 Manager。

### 5. 构建 Windows 完整包

```powershell
.\scripts\build-windows-release.ps1
```

默认输出到 `%LOCALAPPDATA%\RabiRoute\build\windows-release`。脚本构建后端、WebGUI、插件包、.NET Host 与隔离 Qt runtime，并生成 portable zip 和安装器；源码可以在 NAS，所有构建中间物与成品必须在本机磁盘。

Host 是唯一应用生命周期拥有者：每一代先以挂起状态创建 Manager、放入 Windows Job 后恢复，收到结构化 READY 才以同代身份启动 Tray。任一必需子程序异常退出都会结束整代，再按有界退避重建；用户退出走带 generation fence 的 Host 命令。

## 确需进程切换或明确要求重启时

Host/启动器、Node/Qt 或 native 二进制、当前进程无法安全更换的依赖 ABI，以及无法安全迁移的活动状态，须先给出具体文件、校验结果和不能热替换的原因。不能仅凭“后端改动”“共享合同变化”、构建产物摘要不同或尚未实现的热补丁覆盖，就断言必须重启。

确认确需切换后，先准备并验证候选、保留回退产物和活动任务，再在现有授权范围内通过 Host 正式入口切换。重启当前版本不能代替候选激活；下面命令仅用于明确要求重启当前已安装版本的场景。示例使用默认安装根，自定义安装先换成已核实的原 Host 路径。

```powershell
$hostExe = Join-Path $env:LOCALAPPDATA "Programs\RabiRoute\RabiRouteHost.exe"
$before = & $hostExe --command status --json | Out-String | ConvertFrom-Json
if (-not $before.applicationGenerationId) { throw "Host 未返回当前应用代身份。" }
& $hostExe --command restart --application-generation-id $before.applicationGenerationId --json | Out-String
```

通过原安装根验证当前代。
```powershell
$status = & $hostExe --command status --json | Out-String | ConvertFrom-Json
$identity = node scripts/resolve-manager.mjs | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or !$identity.managerBaseUrl) { throw "未发现 Manager" }
$meta = Invoke-RestMethod ($identity.managerBaseUrl + "/meta") -TimeoutSec 15
foreach ($key in "applicationGenerationId","managerInstanceId") {
    if (!$identity.$key -or $meta.$key -cne $identity.$key -or $status.$key -cne $identity.$key) { throw "代际已变，重新发现" }
}
if (!$meta.health.live -or $meta.health.state -notin @("healthy","degraded")) { throw "检查本代服务" }
$meta.health | Select-Object -Property state, live, requiredReady
```

## 端口说明

Manager HTTP API 与 WebGUI 默认请求端口 `0`，由 Windows 分配空闲回环端口。消费者只能从 Host status 或本代 READY 获得地址；不要缓存端口、扫描端口或读取旧 lock file。Gateway 与第三方 Adapter 的显式协议端口仍由各自配置管理，不属于 Manager 生命周期发现。

## 发布端完整包交付顺序

1. 运行 `scripts/build-windows-release.ps1`。
2. 安装生成的 setup，或解压 portable 包到本机磁盘。
3. 启动 `RabiRouteHost.exe`。
4. 用 `--command status --json` 和 `/meta` 核对 Manager/应用代身份、`live=true`，接受 `healthy` 或 `degraded`，记录 `requiredReady` 的声明能力状态，再由目标接口判断其功能依赖。
5. 通过托盘或 Host `activate` 打开本代 WebGUI。
