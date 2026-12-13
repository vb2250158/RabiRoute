---
name: rabiroute-build
description: 用于 RabiRoute 功能、修复和界面改动的实装与验收，默认覆盖本机、RabiLink 中转服务器和远端节点。按活动基线选择发布入口。
---

# RabiRoute 打包与部署

## 交付与实装

用户要求安装或更新已有 Rabi 环境时，先核对已安装版本和目标渠道，使用该渠道已发布的产物。全新安装、原配置升级与失败恢复按[发布验收规范](../../docs/windows-launcher-and-packaging.md#安装包发布与使用端验收)执行。下文完整打包步骤供发布端制作候选时使用。

实现功能、修 Bug、调界面时，默认把本机在用版本、RabiLink 中转服务器和远端节点纳入实装和验收。远端完整主机仅在用户明确要求时实装。用户限定范围或暂停时按其指示执行。生产环境和真实数据按目标授权处理。

1. 开工发现本机 Host、Manager、中转服务和已配置远端节点，记录各目标入口和活动版本或 hash。通过 Rabi 设备目录核对节点与实例归属，按下表确定采用路径。涉及多个组件时确认各自的兼容边界，明确谁负责最后采用和回读。测试与验收使用同一冻结候选。
2. 测试通过后直接采用。自动更新返回 `requires_review` 时，核对原请求、阻塞文件和当前活动基线。能够独立更新时，从活动包对应的源码冻结本次差量，走组件入口。需要并入同组件的在用改动时，复用其确切源码与构建记录，沿当前开发线合并。切换前回读基线，变更后重验受影响范围。
3. 遇到 `requires_switch` 或活动版确实缺少目标模块的热补丁入口，先实装可独立验收的部分。需要统一切换时准备候选和回退，通过正式 Host 入口按同一发布 owner 合并采用。并行变更有实际交集时，沿原任务核对缺失来源、协调合入和验收。已受理或结果未明时先查原操作回执。失败时先恢复可用版本，再按[生命周期故障恢复](../source-hot-patch-development/SKILL.md#生命周期故障恢复)沿原任务修复和复验。回读服务恢复后继续推进故障修复。
4. 逐个目标部署本次受影响的组件，回读活动版本或 hash、运行健康和本次目标行为。插件换版同时核对实际实例、只读业务接口和已加载资源。检查 `initialization.state` 和旧 activation 的退出状态；活动宿主缺少阶段字段时，以目标只读接口和连续状态回读确认业务就绪。无需替换产物的目标，核对当前版本及相关链路。节点离线或某目标未通过时，保留该项待验收并记录具体阻塞。用户界面验收打开本机安装版入口，检查实际资源和改动场景。交接采用时由原任务跟到运行回执，一并核对所用版本确实包含本次差量。只能停在候选时，将实装保留为原任务待办，写清阻塞证据、负责人和具体恢复动作。仍有可执行路径时继续执行。
5. 实装范围验收后按[提交规范](../rabi-github-submit/SKILL.md#workflow)提交本次差量，推送到已配置的 Git 上游并回读。纯文档和仅测试改动走对应验证和提交。技能有本机安装副本时，先按[技能分发流程](../../docs/project-skill-distribution.md#用户级技能与宿主分工)同步，并从宿主实际读取路径回读。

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

协作按实际交集处理：默认沿当前统一开发线，不为避开已有改动另建分支、worktree 或重复记录。文件、接口和语义互不影响时各自推进，无需找人或通知；确有交集、冲突或集成依赖才查 Agent 归属和完成状态，直接向原会话协调改法并请其完成验证收尾，未完成项向用户说明。在已有授权内及时整合验证与同步，不积压差异；提交、推送、运行切换各守原授权。

项目根目录：`<repo>`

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

确认确需切换后，先准备并验证候选、保留回退产物和活动任务，再在现有授权范围内通过 Host 正式入口切换。重启当前版本不能代替候选激活；下面命令仅用于明确要求重启当前已安装版本的场景。

```powershell
$hostExe = Join-Path $env:LOCALAPPDATA "Programs\RabiRoute\RabiRouteHost.exe"
$before = & $hostExe --command status --json | Out-String | ConvertFrom-Json
if (-not $before.applicationGenerationId) { throw "Host 未返回当前应用代身份。" }
& $hostExe --command restart --application-generation-id $before.applicationGenerationId --json | Out-String
```

验证当前代：
```powershell
$status = & "$env:LOCALAPPDATA\Programs\RabiRoute\RabiRouteHost.exe" --command status --json | Out-String | ConvertFrom-Json
Invoke-RestMethod ($status.managerBaseUrl + "/meta") -TimeoutSec 3
```

## 端口说明

Manager HTTP API 与 WebGUI 默认请求端口 `0`，由 Windows 分配空闲回环端口。消费者只能从 Host status 或本代 READY 获得地址；不要缓存端口、扫描端口或读取旧 lock file。Gateway 与第三方 Adapter 的显式协议端口仍由各自配置管理，不属于 Manager 生命周期发现。

## 发布端完整包交付顺序

1. 运行 `scripts/build-windows-release.ps1`。
2. 安装生成的 setup，或解压 portable 包到本机磁盘。
3. 启动 `RabiRouteHost.exe`。
4. 用 `--command status --json` 和 `/meta` 核对 Manager/应用代身份、`live=true`，接受 `healthy` 或 `degraded`，记录 `requiredReady` 的声明能力状态，再由目标接口判断其功能依赖。
5. 通过托盘或 Host `activate` 打开本代 WebGUI。
