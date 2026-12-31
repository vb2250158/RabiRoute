<!-- docs-language-switch -->
<div align="center">
简体中文 | <a href="./README_en.md">English</a>
</div>
<!-- /docs-language-switch -->

# Rabi Agent

## Windows 进程名称与独立运行包

0.4.55 起，使用原接入提示词或下载的接入脚本。标准安装在当前用户的开始菜单添加 **Rabi 节点端**。连接多台主机时，按主机标识分别显示。再次打开会显示原节点的状态与日志。托盘中可单独设置开机启动。已有节点完成更新后，下次正常启动主程序时创建入口。

节点沿用启动用户的权限。接入、打开和重连都不会主动请求管理员权限。普通接入使用电脑已有的 Node.js，因此任务管理器中主程序和连接器可显示为 `node.exe`。打开状态窗口可对照主程序、连接器、托盘和终端宿主的 PID。

Windows 独立运行包使用 `RabiAgent.Runtime.exe` 作为主程序与连接器解释器；托盘、终端宿主和电脑辅助程序分别为 `RabiAgent.Tray.exe`、`RabiAgent.Terminal.exe`、`RabiAgent.Computer.exe`，都包含 Rabi 图标与用途名称。它们仍由同一主程序管理；用户启动的 Codex、DSH 等独立应用保留各自生命周期。

Windows 运行包使用明确选择的 Node 版本与架构，随包携带 npm。开发者先执行完整构建，再运行：

```powershell
node scripts/build-agent-windows-runtime.mjs --node-root "<official-node-directory>" --expected-node-version 22.17.1 --expected-node-architecture x64 --output-root "<new-local-candidate>"
```

已有连接配置使用包内入口：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File "<windows-bundle>\desktop\start-windows.ps1" -Config "<private-data>\config.json"
```

首次接入在原安装提示配置好票据与环境后追加 `-Bootstrap`，沿原节点注册与凭据恢复流程。运行时准备到配置旁的固定 `runtime/windows-<arch>`，npm 位于同一运行时的 `node_modules/npm`；登录启动直接使用该品牌解释器。启动脚本完成移交后退出，不增加常驻 PowerShell 或备用 owner。重复启动复用原主程序。

运行时为 npm 包脚本提供同目录的 `node.exe` 兼容文件名，与品牌解释器使用相同文件内容、版本、图标和 Windows 显示名称，避免脚本回落到另一版本的系统 Node。

运行时更换先准备完整候选，再原子切换；原主程序仍在运行或可执行文件仍被 Windows 映射时保留旧运行时，先通过原 owner 正常退出后再采用新包。普通连接器代码更新继续沿原更新合同，不自动更换 Node 版本或批量升级电脑。Windows 二进制不进入通用 `node` 源码发布，Mac/Linux 保留原入口。

旧签名发布缺少原生 EXE 时保留原 PowerShell 宿主兼容；最低受支持发布要求原生资产后退役。构建、隔离运行与实际节点采用分别验收，本文不表示所有已接入节点已经切换。

连接器从经身份核验的 `/meta.timeoutOverrides` 获取超时设置，并由现有端点配置拥有者保存 `timeoutOverridesCache`。WebGUI 的超时设置可调整普通请求、发送、上传、下载、发现和本机投递控制等待；普通请求在核验后采用新值，上传/下载从操作开始固定预算，首次无缓存时使用默认值，下一次操作采用已验证缓存。显式调用 `timeoutMs` 和调用方取消信号仍控制该次操作。缓存只用于离线启动，不是独立配置真源；恢复默认会清除缓存中的覆盖值。

连接器 0.2.11 在升级提交后，由新版本生成并替换稳定启动器，再报告更新成功。准备／连接阶段不改旧启动器；提交后写入失败会异常退出并由原 owner 恢复，保留身份、凭据和任务，不会把旧控制代码留到下次手动重启。

连接器 0.2.10 修复启动器状态／恢复命令误用 512 字符握手上限的问题。已鉴权的状态回执可读取完整状态历史，并保留 Unicode 分块文本；握手验证、实例开关与配置均不变。

连接器 0.2.9 起默认以操作系统电脑名显示远端实例，已有未命名节点升级重连后自动补齐。手动别名优先，清空别名恢复电脑名；未上报电脑名的旧节点暂显示实例 ID。

连接器 0.2.6 中，复制接入提示词即包含本次接入和凭据修复授权，无需额外审批或主控 Agent 确认。已有有效凭据直接复用；凭据缺失或被拒绝时，用新票据修复原节点，保留 执行程序设置、工作目录及用户明确设置的禁用项。客户端在兑换前保存当前用户私有的 `config.json.enrollment.json` 恢复记录，只含节点身份与随机恢复凭据，不保存票据。响应丢失时自动用同一凭据查询自身状态；中断后重新运行同一个 `--bootstrap`，即使 Manager 已重启也可核对已完成的同次兑换。已删除节点或已被替换的旧凭据不能用失效票据恢复。恢复文件保持私有，成功后自动删除；只有票据失效或缺失时才需要重新复制提示词。

Rabi Agent 是远端电脑客户端。Windows 提供托盘和状态窗口，macOS/Linux 保持后台运行。它主动连接主控 Rabi Manager，提供电脑接口；可选关联远端 Agent 执行任务，Codex Desktop 使用 IPC，DSH 使用本机 `session.prompt`。

主机电脑的 Rabi 服务承担常驻管理职责，无需另设主控 Agent。普通已鉴权 Agent 也可查询计划、近期与沉淀记忆、Skill；Route 或是否为主角色不构成额外许可。电脑能力按实际平台提供，关联 Codex/DSH 无需启动。使用步骤见[主机与远端电脑客户端](../../docs/remote-computer-client.md)。

## Windows 远程画面

从 0.4.63 起，Windows 原生控制栏和录屏栏会跟随这台电脑的外观。主机提供 Rabi 主题时，切换主题或修改同一主题的颜色、圆角和透明度，已打开的工具栏会同步更新。没有主题设置时使用本机 Windows 配色。开启高对比度后优先使用系统颜色。

换肤时可继续控制或录屏，暂停状态和退出操作保持可用。主题只影响界面，远程画面和录制内容保留原色。工具栏只接收当前主题的配色和样式参数，壁纸、视频和 HTML 留在原处。

在[远程控制设置](../../docs/user-guide/computer-control.md)里选择自动，桌面组件会按控制端屏幕选择目标帧率和宽度。节点 0.4.58 会匹配被控显示器的设备名与边界，在支持的单屏上用 DXGI、D3D11 和 Media Foundation 采集并编码 H.264。手动设置是上限。发送端根据接收回报和积压调低码率与帧率，连续稳定后逐步恢复。显卡忙、驱动不支持或选择全部显示器时可沿用 FFmpeg。

从 0.4.59 起，远控窗口意外关闭或网络中断后，如果约 20 秒都没有收到新的控制请求或视频接收确认，被控电脑会自动结束会话。此时可从设备列表重新连接。

从 0.4.60 起，支持本地光标的桌面组件可请求不叠加系统光标的视频。同一画面上的连续鼠标移动最多有四个位置等待回执。节点只保留最新的待执行位置，点击、松开、滚轮和按键仍按顺序确认。旧组件和浏览器沿用原有方式。

Windows x64 视频运行包使用 Visual Studio C++ x64 工具链和 Windows 10 SDK 构建。脚本 `scripts/lib/build-agent-video-runtime.ps1` 的 `Build-AgentVideoRuntime` 同时准备 `RabiAgent.DesktopVideo.exe` 和 FFmpeg。原生编码器随节点版本签名校验，只给已建立的远控会话提供画面，不监听网络端口。旧版继续使用原有视频路径。

## Mac 接入与终端

Codex Desktop IPC 自动按显式 `CODEX_DESKTOP_IPC_PATH`、`$CODEX_HOME/ipc/ipc.sock`（未配置时为 `~/.codex/ipc/ipc.sock`）、旧版临时目录中的 `codex-ipc/ipc-<uid>.sock` 顺序连接。保留旧路径以兼容尚未迁移的 Desktop；以后移除旧版 Desktop 支持时一并删除。连接失败不修改环境、不创建 socket 别名，也不启动或重启 Desktop。

接入弹窗先选择 **Mac（macOS）**，再复制对应提示词；Windows 和 Linux 使用各自的选项。安装时无需关联当前 Agent，不设置默认任务。Mac 使用与 CPU 架构匹配的 Node.js 22.13+，安装在 `~/Library/Application Support/RabiAgent`，由当前用户 LaunchAgent 启动；没有 Windows 托盘。

连接器 0.2.4 增加 Zsh/Bash/sh 交互终端，列表仅返回该电脑实际存在的 shell。安装使用 `npm install --omit=dev --include=optional`；终端依赖固定版本 node-pty，原生编译可能需要 Xcode Command Line Tools。文件互传和明确类型/会话 ID 的 Agent 投递复用通用接口。窗口列表、截图及 CMD/PowerShell 当前仍是 Windows 能力。

POSIX 升级准备会修复 node-pty 预构建 `spawn-helper` 缺失的当前用户执行位，再实际启动一次空终端验证。不会改变辅助程序内容；验证失败继续保留原连接器。

Mac 原生终端与 Desktop IPC 仍需在线真机验收。`401 LAN_AGENT_CREDENTIAL_REQUIRED` 是节点凭据错误，应保留原 nodeId 和配置，不以创建主控 Agent、新节点或反复重装代替修复。

## 查询 Agent 与明确投递目标

`GET /api/lan-agent/instances` 返回电脑与 Agent 目录；向对应 Agent 的 `/threads` 接口提交 `action:list` 和明确的 `agentAdapter` 查询会话，再向 `/tasks` 每次提交 `provider`、完整 `threadId` 和正文。投递不再使用隐含 `default` 或先改绑固定任务。完整请求、分页和幂等要求见[远端目标合同](../../docs/rabi-agent-interfaces.md#远端-agent-的明确目标与列表查询)。

## 远端终端（0.2.2，实验实现）

### Agent 执行命令（0.4.55）

确认节点为 0.4.55 或更高版本。旧节点会忽略新增字段并打开交互终端。调用 `manager.lan-agent.terminals.execute`，在 `path.instanceId` 指定实例。下面是 `body` 示例，每次新任务生成独立的 UUID，`cwd` 可指定已有的绝对工作目录。

```json
{"action":"open","terminalId":"7ac5a2a2-4d8b-4dda-b12c-89b062411971","shell":"powershell","command":"Get-ChildItem -File | Measure-Object"}
```

| mode | 适用场景 | 结束方式 |
| --- | --- | --- |
| `background`（默认） | 隐藏运行批处理、编译 | 命令完成后回收。Windows 同时结束作业中的剩余子进程。 |
| `resident` | 在源码目录运行开发服务 | Windows 启动脚本退出后继续管理同一作业内的后代。按 ID 关闭或退出节点时清理。 |
| `detached` | 要独立于节点运行的软件 | 启动通道返回 `exited`、启动器 PID 和空退出码。应用独立运行，需用应用自身的方式核对和停止。 |

省略 `command` 和 `mode` 保留原交互终端。托管任务用 `get` 查询、`close` 结束，通过 `manager.lan-agent.terminals.read` 读取输出和退出码。超时后用原 ID 查询，改变命令或模式时使用新 ID。脱离模式不回传输出，只确认已创建启动器。Windows 脱离模式的 PowerShell 命令最长 2900 个 UTF-16 代码单元，长脚本请从文件运行。macOS 和 Linux 上的常驻服务请以前台命令运行。

### 交互终端

在主机 WebGUI 的 **互联设置 → 节点管理** 展开在线电脑，点击 **远端终端**。Windows 默认支持 **CMD** 和 **PowerShell**，无需额外功能开关。

1. 选择终端类型，可填写远端已有的绝对工作目录，点击 **新增终端**。
2. 在终端中直接输入，支持中文、粘贴、Ctrl+C 和窗口尺寸变化；目录和环境在同一会话中保留。
3. **查询终端** 读取远端真实会话列表和进程状态。关闭窗口保留会话，重新进入后可选择已有终端。
4. 点击会话旁的停止按钮 **退出终端**，结束该终端及其子程序。远端主程序退出或连接器停止时结束全部终端；Manager 短暂断连或 Host 切代保留原连接器进程内的终端、ID 和输入回执，不会自动重新执行命令。重连须重新鉴权，旧查看流结束后按原 ID 查询状态。 断连期间新增输出没有 SDK 回放缓存，可能存在缺口。Host 切代后查询同一 terminalId，并使用新 Manager 返回的游标，不重放输入；业务已重定向到文件的输出按原文件读取。

终端运行在连接器的 Windows 用户身份下；使用现有已鉴权连接，不增加第二套管理密码或逐功能授权。一个主程序拥有连接器，每个节点的所有终端共用一个按需启动的宿主。每个 CMD 或 PowerShell 会话保留独立的 ConPTY 和 Windows Job Object。关闭一个终端只结束该会话和它的子进程，最后一个终端关闭后宿主退出。宿主异常退出会影响该节点的所有终端，重新打开终端会启动新宿主。ConPTY 提供真实终端，网页使用 xterm.js。Windows 10 1809 或更新版本提供所需系统接口。

活动终端与查看者不设固定数量门槛。64 条只是已退出会话的热记录整理目标；需要整理时，已确认退出的记录无损归档到连接器配置旁的 `terminal-history/`，原 ID 仍可查询；再次打开返回原终态，不启动 shell。活动、关闭中和结果未知的会话继续保留。归档失败时保留原记录及诊断，独立的新建、查询和关闭仍可使用。归档不自动删除，因此热记录限额不代表磁盘用量有固定上限。Manager 输出回放属于临时缓存：没有查看者的结束流可被淘汰，再打开已退出终端时会报告输出缺口，不冒充完整空历史。输出仅在内存中保留最近 256 KiB，网页滚动缓存最多 2000 行，不写命令或输出日志。断线/超时后查询已有会话和输入序号，不自动重建或重放。活动终端须退出后再重启或更新连接器。

本机原生终端、HTTP/WebSocket/SSE 链路和输入回执已验证；安装版与真实双机验收另行记录。


## 同一台电脑接入多台主机

节点端 0.4.8 支持同机运行多个节点实例。分别从每台主机的「RabiLink → 节点管理 → 接入节点」复制接入提示词。新增另一台主机的配置保存在当前用户的 `RabiAgent/instances/<主机 GUID>/config.json`。接入同一主机时继续使用它的原配置。

节点包 0.4.9 包含更新后的原生 Agent 适配器与 Hook。Manager 更新保留已接入节点的原版本和签名选择，节点通过各自的正式更新入口采用新包。

Windows 节点包从 0.4.71 起会为 Codex、Antigravity 和 WorkBuddy 保留配套的 Hook 启动器。打包时只收录各自插件脚本目录中与 `windows-hook-worker.mjs` 同目录的 `rabi-hook.exe`。便携包可省略原生启动器。更新节点后，仍需在对应的 Agent 中核对已安装的 Hook。原有配置和用户审批保持不变。

0.4.73 修复了脱离运行的命令启动后，节点有时会一直显示忙碌的问题。连接器处理完最后一个启动请求后会重新核对忙碌状态。其他终端和任务仍按原规则阻止更新。连接器锁定的 WebSocket 依赖 ws 已更新至 8.23.4。

0.4.72 同步了连接器使用的插件加载逻辑和语音助手。Windows 首次启动会分块解压录像组件，核对完整长度和 SHA-256 后才替换文件，减少新进程等待时间。升级前核对本机正在执行的任务与终端。收到更新回执后，再从连接器的活动进程核对版本和包摘要。Windows 上同时检查托盘绑定。

Windows 为每个实例显示一个托盘图标。悬停可核对主机，暂停、重连、退出及登录自启按实例生效。macOS 和 Linux 分别注册实例的后台启动项。手工运行、管理或调用接口时，把该实例的绝对路径传给 `--config`。

## Windows 托盘（0.2.1，实验实现）

托盘和状态窗口使用随签名发布包分发的 Rabi 图标。

从 0.4.63 起，托盘菜单和“状态与日志”窗口跟随节点电脑的 Windows 浅色、深色和高对比度设置。双击托盘图标查看日志。切换外观时，窗口保留当前勾选项、日志选区和滚动位置。

登录启动和手动运行均进入同一个主程序。稳定启动器是唯一生命周期拥有者，连接器和托盘都是其子程序；状态窗口由托盘子程序内部创建。重复启动不创建第二套连接器，主程序退出或意外结束时子程序一并退出。

- 双击托盘图标打开状态与日志：连接状态、版本、绑定任务、最近投递结果，以及最多 120 条当前进程状态记录。Agent 在真实投递前显示“运行未核验”；不定时扫描宿主或会话。
- 菜单提供启动/停止/重启连接器、重新连接主机、检查/更新程序、打开主机管理页、开机启动和退出。停止连接器保留托盘，退出结束本应用全部子程序；Codex/DSH 仍由其自身管理。更新或已知任务执行期间，连接器控制暂不可用。
- 开机启动修改由主程序写入并回读；原启动文件留底，其他安装的启动项拒绝覆盖。打开管理页使用不带凭据的当前主机地址，由浏览器完成登录。
- 托盘仅经父子管道消费脱敏状态和提交操作，不读取私有配置、不连接 Manager、不另起 Agent Runtime。

节点 0.4.64 从连接建立开始等待主机确认注册。等待时间沿用「Agent 请求」（`agent.client.request`，默认 30 秒）。超时后节点会关闭这条未完成的连接并自动重试，保留原进程中的工作终端。已确认的连接不受这个时限影响。旧版长时间显示正在连接时，可从托盘选择「重新连接主机」。

从 0.4.65 起，如果托盘仍显示已连接，主机却收不到节点响应，节点也会主动检查已注册的连接。默认每 30 秒发一次检查，等待本次回包最多 15 秒。超过时限会在「状态与日志」中提示主机未响应，并自动重连。工作终端继续运行，断线期间的远控输入不会重发。两项间隔沿用主机的 `agent.remote.connectionProbeInterval` 与 `agent.remote.connectionPongTimeout` 设置。

已完成 Windows 原生托盘、菜单、单实例、进程退出和隔离发布资产测试；真实双机升级及登录启动仍待验收。旧签名版本升级后需正常退出原主程序，再从既有启动器启动一次，才采用新的主程序和托盘；不重新接入或更换任务绑定。

命令行控制也交给同一个主程序：`node rabi-agent-launcher.mjs --config <私有配置> --command status|start|pause|restart|reconnect|check-update|enable-startup|disable-startup`；`--stop` 退出整套应用。CLI 控制进程只执行单次请求。

> 状态：experimental（实验集成）。接入、授权及上传后群文件发送已通过本机测试、完整构建和 `0.3.4-4b5d30118b40` 部署健康核验。上传集成使用真实 HTTP 与模拟 NapCat，真实双机群文件尚未验收。本轮发现指引与内容摘要更新修复须另核最终运行版本；Windows ZIP 整包尚未验收。

## 本机计划与记忆 MCP（实验实现）

知识 MCP 已分离到 [`../rabi-mcp`](../rabi-mcp/README.md)，不包含在远端 Agent 更新依赖中。下述环境配置用于独立 MCP 应用，不是本工作进程的启动参数。

在 MCP 宿主的环境设置中配置：

- `RABIROUTE_HOST_EXE`：可选，本机 Host 可执行文件；未设置时使用当前用户默认安装位置。
- `RABI_MCP_ALLOWED_ROLES`：可选 JSON 字符串数组，例如 `["example"]`；未设置不限制角色，显式 `[]` 禁用全部角色，设置名单时只允许其中的角色。
- `RABI_MCP_ALLOW_WRITES`：默认 `true`；仅显式 `false` 关闭创建、更新及会更新阅读时间的近期记忆详情。

默认工具覆盖知识搜索、计划列表/详情/状态目录、记忆列表/详情，以及计划和近期记忆创建/更新；显式关闭写入后隐藏写操作与会更新阅读时间的近期详情。更新必须传原样强 ETag，写操作必须提供已保存的稳定幂等键。近期详情也按当前 Manager 的 touch 写入回执合同核对；只读 Manager 缺少该回执时不确认成功。工具不提供删除、沉淀执行、归档写入、附件、任务绑定或任意 HTTP 请求。

目前通过 35 项隔离模块、官方 SDK 内存及真实 stdio 子进程测试（正常退出，无日志混入协议），并已实测本机 Host 动态身份发现；测试未读写真实计划或记忆。尚未完成安装发布、外部 Agent 工具注册或手机/眼镜真机验收。手机的 Relay 管理页不是 MCP 宿主；此入口存在不代表眼镜所绑定的 Agent 已加载工具。

## 首次接入

1. 在主机 WebGUI 的 **互联设置 → 节点管理** 选择目标系统，再复制接入提示词。只安装电脑客户端，需要 Node.js 22.13+，不要求 Codex/DSH 已启动；安装工具不绑定自己的当前任务。
2. 提示词使用默认 30 分钟有效的一次性票据下载已签名程序，并由 `--bootstrap` 兑换独立 `nodeCredential`。凭据存入当前用户私有配置；Manager 只保存密钥 hash 与授权，登录启动项不含凭据。票据不是共享 WebGUI Token，成功兑换后不可重用。
3. 连接器自动核对原节点身份；`/api/lan-agent/self` 仅供诊断，`connected=false` 不等于凭据失效，不要求 Agent 手动核验或重绑。新接入的节点默认启用，启用后按本机 Agent 的方式使用，无需另开 API 或 skills 授权。需要消息投递时，打开「角色配置 → 消息连接器」，点击「添加 Agent」，选择远端电脑和目标 Agent，绑定会话后保存。

首次只安装客户端时，不设置 `RABI_AGENT_TYPE`、Codex 任务或 DSH 会话变量；`--bootstrap` 保存 `agents: []`，正常启动、登录自启和重连均不要求 Agent 任务。已有配置保留原 Agent 与节点身份。后续调用无需登记 Agent；普通已鉴权 Agent 可通过相同接口读取计划、记忆与 Skill，不以主控身份为条件。

远端启用状态只由 Manager 持有；开关修改后立即 PUT 生效，离线也可停用，不必保存执行参数。已接入节点的 CLI、Hook 与执行入口不再使用旧本地 `enabled` 形成第二道门禁。首次接入时，尚无 Manager 决定的旧显式停用状态迁入 Manager；已有启用或停用决定始终优先，重连不会覆盖。保存任务、工作目录和模型不修改启用状态，并移除远端配置中的旧字段。读取失败显示错误，不假定已启用。连接器更新与真实双机调用须分别验收。

完整安装步骤、私有目录、凭据迁移与排障见 [远端 Agent 接入与更新](../../docs/lan-rabi-agent-bootstrap.md)。安装使用统一提示词，不手工复制第二套模板：

```bash
node rabi-agent.mjs --bootstrap
```

仅为安装子进程提供 `RABI_MANAGER_URL`、`RABI_AGENT_BOOTSTRAP_TICKET`、`RABI_NODE_ID` 和 `RABI_AGENT_RELEASE_PUBLIC_KEY_SHA256`。Windows 节点自动创建 `%LOCALAPPDATA%\RabiRoute\Cache\Nodes\<节点 ID 的 SHA-256>\Workspace` 作为默认任务和终端目录。旧项目目录仍存在时，原有授权继续适用。其他平台沿用 `RABI_AGENT_DEFAULT_CWD`，额外项目根目录可通过 `RABI_AGENT_ALLOWED_CWDS` 声明。Codex 使用 `RABI_AGENT_TYPE=codex-desktop`、`RABI_AGENT_CODEX_THREAD_ID`；DSH 使用 `RABI_AGENT_TYPE=dsh`、`RABI_AGENT_DSH_URL`、`RABI_AGENT_DSH_SESSION_ID`。不要把凭据放入命令参数、日志或仓库；票据只用于私密安装。

从 0.4.67 开始，已连接的节点意外断线后，如果原主机地址立即无法访问，节点会在前 20 秒内更快地重试。每次重连都要重新核对主机和节点身份。长时间离线时，重试间隔逐步增加，最长为 30 秒。终端仍由原进程保留，输入不会重发。远控会话已结束时，请从设备列表重新连接。

从 0.4.66 开始，正在运行的节点会先等工作结束，再把连接交给新版本。终端启动或使用中、文件上传尚未提交、远控或录屏仍在进行时，可以继续操作。等待和交接前的任务收尾共用 `agent.update.drain` 的时限，默认 30 秒。到期仍有工作时，当前版本继续运行。请在工作结束后重新检查更新。首次从旧版升级时仍由旧版负责交接，请等传输、终端和远控空闲后再切换。

连接器默认根据 Manager 已签名内容摘要自动更新，显式 `autoUpdate=false` 关闭；同版本内容变化也可更新。唯一稳定启动器监管单一 worker；更新候选按 prepared → 排空 → 旧连接关闭 → 激活 → 指针提交 → 释放执行的顺序交接，失败保留旧版，不取消或重发业务。当前用户登录自启、异常保活、旧安装迁移与实机验收边界见[权威接入合同](../../docs/lan-rabi-agent-bootstrap.md)。已有有效凭据不重复兑换、不重绑；覆盖磁盘不等于宿主热更新。

## 分类发现与统一 CLI

终端 Agent 和脚本使用 `node apps/rabi-agent/rabi-cli.mjs`。本机通过当前 Host 发现 Manager，已接入远端通过原配置连接。CLI 与 MCP 共用 operation SDK。

```sh
node apps/rabi-agent/rabi-cli.mjs categories
node apps/rabi-agent/rabi-cli.mjs list --category agents --provider codex --limit 20
node apps/rabi-agent/rabi-cli.mjs search "聊天历史" --category agents
node apps/rabi-agent/rabi-cli.mjs describe agent.providers.codex.sessions.history.read --view input
node apps/rabi-agent/rabi-cli.mjs call agent.providers.codex.sessions.history.read --input-file request.json
```

远端命令追加 `--config <原私有配置> --agent-type <type> --id <完整会话ID>`。`--input-file`、`--input-json`、`--input-stdin` 使用与 MCP `input` 相同的结构，保留 `pathParams/query/body/headers`。本次写请求通过 `--request-id` 或 `--idempotency-key` 传递原身份，`--if-match` 传递原 ETag。

完整分类、自定义插件功能、原生 Codex/DSH 历史、文件与流，以及参数来源见 [CLI 与 MCP 统一接口](../../docs/unified-agent-api.md)。本节对应源码实现，安装版和目标电脑实际采用以发布验收为准。

## 从现有任务使用 Manager

**源码新增，安装版未验收：** `--operation <operationId>` 从当前 `GET /api/agent/help` 的 schema v2 目录取得 method/path；`--path-params` 和 `--query` 接受 JSON 对象，其余正文、文件输出与幂等选项复用 `--api`。例如 `--operation manager.api.help --agent-type <type> --id <fullSessionId>` 查询新目录。复用已验证的 operation 目录缓存，缺项或失效时再按需刷新；真实连接鉴权和服务端合同校验仍在每次调用边界执行；目录变更、事件重连与身份变化使缓存失效，业务调用不自动重放。旧部署尚无该目录时使用已知合同的原 `--api`，目录缺项不表示远端被禁用。完整覆盖与迁移状态见[目标架构](../../docs/api-contract-discovery-target-architecture.md)。

operation 接受合同中的旧 ID 别名，仍调用唯一 canonical 处理器。SSE 必须明确提供输出文件或模块 `onChunk` 消费者；模块回调会自动选择流模式。连接器在调用前拒绝当前不支持的 transport，只影响该操作，不将其解释为权限不足。已鉴权隔离 HTTP 已验证新插件自行声明的 JSON 与 SSE 接口无需新增客户端路径映射。

远端优先使用 Hook 提供的已安装连接器 `--api` 命令。本机 Host 发现规则只适用于 Manager 电脑，远端缺少 Host 不代表 Manager 离线。能力与资源入口是 `/api/lan-agent/capabilities`、`/api/lan-agent/resources`。目录只广告实际可读文件和 references；四份公共合同及其英文版均可按返回 ID 读取，不能把任意 Markdown 链接当作资源授权。

```bash
node rabi-agent.mjs --api GET /api/lan-agent/capabilities --agent-type <type> --id <fullSessionId>
node rabi-agent.mjs --api GET /api/lan-agent/resources --agent-type <type> --id <fullSessionId>
node rabi-agent.mjs --api GET "/api/lan-agent/resources/read?id=docs%2Frabi-agent-interfaces.md" --agent-type <type> --id <fullSessionId>
```

Agent 发送由原客户端持久受理；本地受理与目标已送达分开显示。确认尚未发送的准备失败可在原身份恢复后继续首次发送；发送结果不明或重启后的旧记录仅核对原回执，不重放正文。旧待确认记录不阻塞同目标的新授权发送。稳定启动器支持 `--delivery-submit`、`--delivery-query`、`--delivery-list`，原 `--api POST /api/agent/threads` 的 send 自动进入同一路径。其他 HTTP 写入仍不自动重放。见[可靠投递与记录](../../docs/reliable-agent-delivery.md)。

通用语法：`--api METHOD /path --agent-type TYPE --id FULL_SESSION_ID [--body-stdin] [--if-match ETAG] [--idempotency-key KEY]`。每次调用指定实际 Agent 类型和完整会话 ID，无需预注册或绑定；CLI 自动读取 `nodeCredential`，不接受旧共享凭据。写入先读现行合同，JSON 通过标准输入传入，按要求提供强 ETag 与稳定幂等键。CLI 前后核对 Manager `/meta`；超时、503、`uncertain` 或写后切代先权威读回，不自动重放，412 重新读取并确认原意。

连接器 0.2.12 的 `POST /api/agent/send` 默认沿用文件上传的 30 分钟等待预算，覆盖文件校验和平台上传；显式 `--timeout-ms` 仍优先。取消或超时不证明发送失败，必须按原 deliveryId 查询回执，不能自动重放。NapCat 失败回执保留动作、HTTP 状态、retcode 或安全传输错误码；不返回原始上游文字、凭据或主机路径。历史通用 502 无法补造缺失的底层诊断。

通用 HTTP 调用支持 `--raw-stdin`（原文）、`--body-file FILE`（二进制流）、重复 `--header 'Name: value'`（合法业务头）、`--output FILE`（二进制／文本下载）、`--stream --output FILE`（有期限流消费）、`--timeout-ms MS` 和 `--no-replay`。正文格式互斥；连接凭据、内部来源证明、Host 和代际头由传输拥有，不能由调用方覆盖。输出采用同目录临时文件与不覆盖提交，切代或失败不提交。流消费不自动重放；无限直播 stdout 不在此输出方式内；WebSocket 使用下述显式帧模式，不能将不支持解释为未授权。模块可显式使用回调消费流。下载技能继续使用原严格 ZIP 校验入口。

源码资源接口支持通过 `--header` 传入 `x-rabilink-resource-owner` 选择现有数据目标；它不是连接凭据。generation/instance 头由连接器自动填写，resources key 和内部转发证明仍受传输保护。模块二进制调用使用 `bodyBytes`、`responseMode: "bytes"` 与响应 `bodyBytes`；CLI 使用 `--body-file` / `--output`。见[资源接口合同](../../docs/rabi-agent-interfaces.md#资源缓存与录音归档的可执行合同源码已接入安装版待验收)。安装与真实双机验收待完成。

传输层将近期记忆详情 GET 视为会更新阅读时间的操作：失败或代际变化时不自动重试，并报告 `uncertain`。模块调用方也可通过 `replaySafe: false` 禁止其他有副作用查询的重试；该选项不能让 POST/PATCH 自动重放。`/meta` 的直接对象与 `data` 包装响应均按同一身份核对。本次变更为源码与隔离测试验证，尚未部署。

鉴权成功且未被用户显式禁用的远端 Agent 默认可使用全部公开 RabiPC 接口。操作目录用于发现，不是功能许可白名单；公共管理设置不因远端来源被额外拒绝。连接器自动处理凭据、当前代身份和代际请求头，Agent 无需手动核对身份或重新绑定。共同的参数、对象、Action Gate、文件根、版本和幂等合同仍适用；Host 私有控制协议不是公开 Manager 接口。资源只允许公开文档、技能及其同包直接引用的受控文本，不开放任意文件系统。按需读取 Manager 当前发布的最新技能与合同，不复制计划、记忆或消息处理状态为第二份业务真源。

远端连接器 0.2.6：电脑凭据认证整台实例，“是否启用Agent”控制整个实例，默认启用。启用后可直接使用主机全部公开接口，包括改名、计划、记忆、Skill、文件与任务；不要求浏览器登录、主控 Agent、会话登记、绑定或逐功能授权。每次 Agent 调用明确传入实际类型与完整会话 Id；目录和会话列表用于查询，不授予权限。

实例开关使用 `PUT /api/lan-agent/instances/:instanceId/enabled`，正文为布尔值 `{enabled, expectedEnabled}`；先读当前值，保存后读回。逐 Agent 的 `/authorization` 旧接口已删除。实例停用后再启用不会恢复旧在途请求。

- 跨 Agent 投递显式提供源和目标的类型、完整 Id 与电脑位置，沿同一原始投递和回执核对；不从历史 Agent 绑定猜会话。Hook 统一使用 `/api/codex-hook/context` 并携带本次实际类型与完整 Id。

渠道发送复用已鉴权实例连接，发送者明确提供本次实际类型和完整会话 Id；Route 主控及历史会话绑定不另作许可。保留原 deliveryId、准确目标、渠道参数及 Manager／渠道回执。

源码通用连接器支持目录合同中 `request.pathTails` 声明的多级参数：传入 `path.assetPath` 时保留多级目录并逐段编码，例如 `lib/manager-client.mjs`。资料与签名发布的四个读取 operation 见[Agent 资料与发布合同](../../docs/rabi-agent-interfaces.md#远端-agent-资料与发布文件合同源码已接入安装版待验收)。原签名下载校验与安装回执要求继续有效。

源码中的终端和电脑操作已进入统一接口发现，调用时继续选择原电脑与终端/上传 ID，无需绑定 Agent 后端。输出流断开后查询原状态，输入或文件提交结果不明时保留原序号与 ID。路径、动作和输出恢复见[终端与电脑接口合同](../../docs/rabi-agent-interfaces.md#远端终端与电脑操作合同源码已接入安装版待验收)。安装版与真实双机验收待完成。

## 上传远端文件，再发送到 QQ 群

> 实验合同：上传已通过本机真实 HTTP 与模拟 NapCat 集成、完整构建及部署健康核验；未向真实群发送测试文件，真实双机群文件仍待验收。

前提是独立节点凭据、总控批准的 primary Agent，以及允许发送 `file` 的准确 NapCat Route。上传和发送是两步，上传成功不会自动发群文件。在已校验的发布目录运行：

```bash
node rabi-agent.mjs --upload <file> --agent-type <type> --id <fullSessionId> --upload-id <UUID>
node rabi-agent.mjs --api GET /api/agent/uploads/<UUID> --agent-type <type> --id <fullSessionId>
node rabi-agent.mjs --api POST /api/agent/send --agent-type <type> --id <fullSessionId> --body-stdin
```

`--upload-id` 必须是预先保存的稳定 UUID，不自动生成。第三条命令从标准输入接收如下 JSON；将身份与目标换成当前模板的准确值，`fileId` 换成上传回执 `data.id`，并为发送保存独立、稳定的 `deliveryId`：

```json
{
  "deliveryId": "send-upload-example-001",
  "sender": { "agentType": "primary_persona", "sessionId": "<complete-session-id>" },
  "routeId": "<exact-route-id>",
  "channel": "napcat",
  "params": { "target": "group", "groupId": "<group-id>", "instanceId": "<napcat-instance-id>", "replyToMessageId": "" },
  "payload": { "type": "file", "fileId": "<upload-data.id>", "fileSha256": "<upload-data.sha256>" }
}
```

上传使用 `PUT /api/agent/uploads/<UUID>` 和原始二进制正文；`Idempotency-Key` 同 UUID，文件名为 URI 编码的 basename，内容附 SHA-256。`GET` 同路径返回 `{code:0,data:{id,fileName,size,sha256,expiresAt}}`，`expiresAt` 为 ISO 时间，不暴露 Manager `path`。默认单文件 2 GiB（2048 MiB）、总量至少 16 GiB 且能容纳一个配置上限文件、最多 100 个、TTL 24 小时；容量、记录数、TTL 和 HTTP 并发可通过 [Manager 环境设置](../../docs/connection-access.md) 修改。超时、503、切代或结果不确定时先核对当前 Manager，再 GET 原 ID；保留原键和文件，不自动重试或换 ID。

大文件上传使用有背压的流式传输和增量 SHA-256，期限 30 分钟。Manager 的「RabiLink → 配置」可保存 `agentUploads.maxFileMiB`（整数 `1..8589934591`，默认 `2048`；上界用于精确字节计数），写入 `data/Config.json`，重启 Manager 后生效；`PATCH /api/rabi/identity` 复用已鉴权连接，远端 Agent 同样可按强 ETag、幂等及参数合同修改；未设置额外功能白名单。客户端没有额外 2 GiB 上限；当前已核验 `/meta` 公布 `agentUploads.maxFileMiB` 时遵循该值，旧服务未公布时由服务端判断。

734 MiB（769654784 字节）文件已通过真实客户端 → loopback Manager → 文件存储 → 模拟 NapCat 的 size/SHA-256 集成测试，使用小块生成与读取并禁止大于 8 MiB 的 Buffer 分配/拼接。用 `RABI_TEST_LARGE_UPLOAD=1` 显式运行大文件用例；默认跳过且测试结束清理临时文件。真实 QQ 平台的大小/群权限限制尚未验收。已有旧连接器必须先按上文新版 bootstrap 迁移，缓存旧 Hook 的宿主重载后再试；服务端改限额不等于远端代码已升级。

使用 `fileId` 必须同时填写 `fileSha256=上传 data.sha256`（64 位小写十六进制），避免 24 小时到期后 UUID 复用使旧引用换成其它内容；发送 callback 在 lease 内核对实际 hash，不匹配拒发。

上传者身份用于审计和资源计量，不限制其他已鉴权实例读取或使用同一主机文件。以原 uploadId、fileId 和 SHA-256 查询和引用，继续核对实际字节、TTL、并发与容量。文件发送参数及回执见 [Agent 接口](../../docs/rabi-agent-interfaces.md)。

必须取得 Manager 和渠道发送回执；群文件上传与 caption／整次终态分别确认。caption 缺失不能把整次请求标成成功，不能自动补文字、重发文件或换 deliveryId；先用原请求只读核验，再按用户具体授权处理。异机 NapCat 仍需要能够读取 Manager 文件路径的共享目录，不代表支持任意跨机 NapCat。完整请求头、安全与回读合同见 [Agent 接口](../../docs/rabi-agent-interfaces.md#远端-agent-上传后发送群文件实验合同)。正式回复遵循当前 Agent 投递合同及原请求回执。

### WebSocket 命令行（源码已接入，安装版待验收）

使用 `--operation <operationId> --websocket --output frames.jsonl` 按活动目录建立连接；可继续使用 `--path-params`、`--query`、业务 `--header` 和实际调用来源。加入 `--frames-stdin` 后，标准输入逐行发送 JSONL 帧，不作为 HTTP 正文读取：

```bash
node rabi-agent.mjs --operation <operationId> --websocket --frames-stdin --output frames.jsonl --agent-type <type> --id <fullSessionId> --timeout-ms 30000
```

| 输入行 | 行为 |
| --- | --- |
| `{"type":"json","data":{"type":"example"}}` | 按目标 JSON 合同发送；字段由原协议决定 |
| `{"type":"text","data":"hello"}` | 发送文本；JSON 模式仍校验文本中的序列化 JSON |
| `{"type":"binary","data":"AAE="}` | 严格 Base64 解码后发送原字节 |
| `{"type":"close","code":1000,"reason":"done"}` | 显式请求关闭，不要求 stdin EOF |

目标合同决定支持的帧类型、Schema 和协议首帧。CLI 不生成登录、hello、任务或业务回执，不重新登记 Agent。stdin EOF 只停止发送，继续接收至远端关闭、显式 close 或超时；省略 `--frames-stdin` 为只接收。不能混用 HTTP 正文、`--upload` 或 `--stream`。

输出逐帧使用相同的 json/text/binary JSONL 包装；JSON 是解码值，二进制的 data 为 Base64。stdin 按原生写回调施加背压，输出按磁盘写入施加背压。正常远端 EOF 排空已接收帧，受控取消和异常关闭停止后续消费，并等待已接受写入收尾。JSON/文本中的本连接凭据会脱敏；二进制反射该凭据时失败，不提交文件。

`--timeout-ms` 为包含发现、握手和连接生命期的总期限，默认 30 秒。`--ws-max-output-bytes` 调整本机 JSONL 文件预算，默认 256 MiB；透明代理的本机消息/缓冲预算可用 `--ws-max-message-bytes`、`--ws-max-buffered-bytes` 调整。`--ws-protocols '["protocol.v1"]'` 显式选择子协议。这些预算不增加服务端业务限制或功能许可。

文件在正常 1000 关闭、写入完成及原 Manager generation/instance 复核通过后不覆盖提交；失败清理本次临时文件。stdout 只输出回执和文件摘要。`ok`、`framesSent` 与 `framesReceived` 说明本次传输/捕获；`businessOutcome: "not-evaluated"` 明示业务结果仍由原协议确认，`inputComplete` 说明输入是否消费完毕。任何失败均不重连或重放。

## 已安装版本的签名冷恢复

macOS 旧连接器的在线更新无法排空时，可由安装维护者使用独立的 `recover-release.mjs <frozen-request.json>`。先正常停止原 worker 与 launcher，保留配置、原回执和旧版资产；该入口不停止进程，也不启动替代 Runtime。

恢复请求绑定原配置与节点、原指针和校验器 SHA、冻结 manifest SHA、目标已安装目录、资产数量及私有快照目录。安装器取得与原 launcher 相同的独占 lease，使用原配置固定的公钥验证签名，并核对全部资产、版本与指针 CAS 后，仅提交版本选择。新 worker 由原启动器启动并自行更新 launcher/hook。lease 被占用、资产损坏或 CAS 冲突只使本次恢复失败。

启动失败后，先确认新 owner 正常退出，再用同一入口、原签名 manifest、保留的旧资产及当前指针 SHA 选择旧版。不得手写指针、清除未知回执或重投原消息。Manager 的节点专属发布选择须与采用版本一致；公共发布和其他节点保持原选择。进程采用、公共读取、原消息接收与原回执分别验收。

## 旧安装与运行边界

- 旧配置缺少 `nodeCredential` 时必须以新票据重新接入，不能迁移 `lanLinkToken` 为节点凭据；保留原实例、Agent、任务与允许的工作目录。已有独立凭据的重连不重复兑换。
- 新源码在 HTTP/WS 监听前检测旧 `lan-agent-tasks.json`：没有完成标记时，即使注册表为空也轮换 WebGUI Token，成功后写标记，失败中止启动。旧远程浏览器链接失效后须在本机取得新链接。检测范围外曾暴露的密钥也须确认撤销或轮换；未轮换的共享密钥仍可能绕过节点授权。整体部署与 Host 健康不等于旧节点迁移验收，仍须逐节点核对重新接入和旧密钥失效，不能宣称所有现有安装已自动安全迁移。
- 接入时固定发布公钥 SHA-256 指纹；内容摘要自动更新核对该指纹、Ed25519 与逐文件 hash。IPC 准备、排空、交接、指针提交及失败恢复使用[统一接入合同](../../docs/lan-rabi-agent-bootstrap.md)。
- 不包含 Manager、Gateway、WebGUI、配对码或设备密码；使用标准 DNS-SD 动态定位原 Manager，不扫描端口。不启动备用 Runtime；Codex owner 或 DSH 绑定不可用时失败，不互相回退。
- 电脑作为实例，每个实例可增加多个 Agent；不再从旧单任务配置自动生成 `default` Agent。已有目录身份保留，投递必须明确指定类型和完整会话 ID；执行配置保存在该电脑，Manager 统一管理。
- 节点在线、任务已入队或本机夹具通过都不等于真实回复完成。跨机连续投递、登录启动、断网与升级恢复，以及高级计划/记忆工作流仍需实机验收。

## 电脑上传的终态历史

源码能力：上传已确认提交或中止、原文件句柄已真正关闭且临时数据已清理后，客户端先保存原 ID 的不可变终态回执，再确认该操作。默认最多64条上传记录保留在热表；显式 `RABI_AGENT_COMPUTER_MAX_UPLOAD_RECORDS` 配置仍控制热表预算（0 表示不限制）；新上传需要容量时，只移出已有冷回执的已关闭终态。正在上传、清理未确认或归档未确认的记录不会被当作历史清掉；默认不限制并发文件操作和活动上传数量；仅用户显式设置的资源配置参与限制。热记录预算不会拒绝仍在执行或结果待确认的上传。

历史位于客户端原本机数据目录的「runtime/computer-upload-history/<config-file-hash>/v1/」，按上传 ID 的 SHA-256 分片直接查找，不在启动时加载全部历史。同目录的不同配置文件使用不同命名空间，沿用既有投递队列按配置文件路径派生的稳定身份，不依赖凭据或 Manager 代际。显式配置文件位于源码树时，历史仍留在客户端数据目录；数据根显式落在源码树时，「computer-upload-history」目录必须保持 Git 忽略且未跟踪。

同一 ID、同一参数的 begin/status/commit/abort 继续返回原事实；已中止上传不能重新提交，同 ID 不同参数拒绝。热整理不会重新写入上传内容、再次提交目标文件或换 ID。归档 I/O 失败只使该操作报错，原热记录和用户文件保留；若文件已经提交，先查询原 ID。已知真正关闭的失败临时元数据可以从同一终态事实重建到重试槽；原不完整槽在最终回执发布前保留该 ID。跨进程残缺或冲突证据报错并保留，不当作新上传。

这是容量触发的事实归档与缓存整理，覆盖通用24/72小时窗口：同一小时的连续完成也不能永久填满64条容量。活动时间取实际关闭完成时间，查询不续活历史。冷回执不自动过期或删除；磁盘故障和句柄关闭未知必须如实报告。历史功能不改变连接鉴权、用户禁用项或电脑接口权限，也不自动恢复旧版本无法证明的上传结果。安装版客户端升级、在用状态迁移与真实双机验收仍须分别验证。

## 管理请求的故障隔离

会话列表、会话读取及原投递回执核对使用独立且有界的读取通道；同一原投递回执仍串行处理。创建和修改使用独立且有界的管理写入队列，保留原先彼此的顺序；已准备正文派发使用独立且有界的处理通道，同一原回执继续互斥。它们不再等待旧任务的宿主接受回执，真实正文仍由原宿主和原投递回执确认，不重放未知结果。此改动不证明所有宿主管理超时已修复；超时或结果未知仍须核对原 ID，不自动重发。

当前连接器版本为 **0.4.0**。它修复完成上传长期占用容量、普通状态读取被误标为不确定写入，以及回执恢复逐条历史消息重复联网鉴权；原身份、撤权检查和投递 ID 保持。

## POSIX 本机实例归属与端口

Linux/macOS 使用配置目录内私有、稳定 inode 上的 `flock` 管理启动器与配置写入，不再把配置路径压缩为固定 TCP 端口。锁文件保留，不删除后重建；诊断文件、PID 与端口连通均不代表租约。自有连接器和候选进程继承同一租约，直到它们实际退出；Linux 同时启用原父进程死亡保护。Windows 保留原命名管道。

启动器控制通道只在 `127.0.0.1:0` 监听，把实际地址写入原私有 `0600` 诊断文件。停止、状态和可靠投递仍须完成原 nonce/HMAC 核验，不探测或回退旧固定端口。已安装的 Koffi `3.3.7` 原生模块按内容哈希复制到配置目录内私有、只读校验的固定路径；稳定启动器不从可替换版本导入租约代码。

新安装与同协议更新使用 owner protocol `2`。旧 TCP 启动器不能在线接管此协议：候选在原父子 IPC 的协议确认前拒绝准备依赖、迁移配置或提交版本。当前冷切换入口也拒绝跨协议；它没有旧 owner 受控退出的完整证明合同，不能仅凭 PID、缓存或迁移标记放行。请保留原 owner 与版本，使用具备受控退出证明的升级入口；此改动不宣称旧在线节点已迁移。
