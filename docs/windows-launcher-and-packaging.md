<!-- docs-language-switch -->
<div align="center">
<a href="./windows-launcher-and-packaging_en.md">English</a> | 简体中文
</div>
<!-- /docs-language-switch -->

# Windows 桌面启动与完整打包

Windows Host、源码切换和失败回滚使用当前用户的权限启动。小米家庭的本机 HAOS 授权由消息端初始化处理。安装插件、启动 Host 或打开设置页均可用普通权限完成。权限边界和回归步骤见[摄像头与 HA 恢复](home-camera-events.md)。

构建和打包使用普通权限，打包自检使用 `--self-test`。自动化安装验收使用 `RabiRouteHost.exe --command activate`，也适用于升级测试中的历史版本。源码切换复用已安装的 Bootstrap，旧版需要通过完整发行包更新后才采用新的后台启动行为。

已有的最高权限 Host 登录任务在下一次执行时核对归属，改用普通权限登录启动，并通过当前桌面启动本次 Host。任务的登录开关、动作、账号和优先级仍由原任务负责。

Host 在原任务归属核对通过后，发现登录自启值已经相同时直接返回，不重新注册计划任务，也不为同值更新要求管理员令牌。真正改变任务仍由原 Windows 权限边界处理；安装提交与快照恢复共用这一 owner。相邻原生回归：`dotnet run --project desktop/windows-bootstrap-autostart-tests/RabiRouteAutostartOwner.Tests.csproj -c Release`。这组使用受控 OS 适配器验证原 owner，不等同真实登录验收。

Windows 安装版只有一个应用生命周期入口：`RabiRouteHost.exe`。Manager 是业务与状态 owner，托盘/任务窗口是表现层；二者都是 Host 创建的同代子程序。托盘不是 Manager 的监督器，也不是另一套桌面应用。

Host 停止应用代时，等待原 Job 成员清空、Manager 与托盘原始内核进程句柄确认退出，再释放 owner 或启动下一代。退出未确认时撤销 Manager 地址，保留原句柄与清理操作，进入仍可查询的 `faulted` 状态；原 restart/quit 请求以原 operationId 返回 `generation_exit_unconfirmed`。带当前围栏的恢复继续同一清理，确认退出后才能切代；故障态 quit 也不能提前返回 `stopped`。身份重置不绕过该退出边界。

## 进程名称、图标与归属

构建阶段为实际可执行文件写入产品名称和 `assets/rabiroute-icon.ico`，在发布清单生成前完成；不通过修改命令行标题代替程序标识。

| 用途 | 任务管理器名称 | 运行文件 |
| --- | --- | --- |
| 应用生命周期 | RabiRoute Host | `RabiRouteHost.exe` |
| Manager 与后台工作进程 | RabiRoute Runtime | `runtime/RabiRoute.Runtime.exe` |
| 托盘和桌面窗口 | RabiRoute Desktop | `desktop-runtime/python/pythonw.exe` |
| 本机语音服务 | RabiSpeech | `runtime/speech/RabiSpeech.exe` |
| Windows 远端 Agent 主程序与工作进程 | Rabi Agent Runtime | 私有配置旁的 `runtime/windows-<arch>/RabiAgent.Runtime.exe` |
| 远端 Agent 桌面面板 | Rabi Agent Tray | `dist/native/RabiAgent.Tray.exe` |
| 远端 Agent 终端 | Rabi Agent Terminal | `dist/native/RabiAgent.Terminal.exe` |
| 远端 Agent 电脑操作 | Rabi Agent Computer | `dist/native/RabiAgent.Computer.exe` |

标准包的语音 Python 也写入相同品牌，不依赖可选语音模型包。修改过资源的解释器保留原引擎版本和版权，去掉不再有效的上游签名；品牌文件不冒充上游签名程序。首次从旧 `runtime/node.exe` 迁移会改变一次防火墙程序路径，之后保持稳定。第三方独立应用保留各自品牌。

安装包的语音服务由 Manager 直接启动品牌程序；源模式缺少便携 Python 时保留 PowerShell 兼容入口。各层后代同样继承 Host 的 Windows Job。进程树可以有多层，但整代始终由一个 Host 管理。任务管理器分组和父 PID 只提供线索；核对脱管需查询当前 Job 的实际成员。Host 状态中的成员列表是发布时快照，不是实时全量列表。

进程标识变更需要采用新可执行文件并通过 Host 切代；源码构建和隔离测试不表示安装版已经采用。

### 模块停用与进程树

Windows 共用进程租约在创建前先建立独立 Job。受信 Node 启动入口用自身原句柄入组后，才导入业务模块或启动 Python、PowerShell 等目标程序；原 Node IPC、参数和预载模块保持语义。根进程退出后仍持有后代租约，只有当前 Job 为空，且已持有的原成员句柄均确认退出后才释放。初始入组失败不执行业务；首次取消先停止尚未确认入组的原根进程，再清理 Job。

内部调用使用结构化的 `fork` / `spawn` 创建描述，代替先执行任意回调再接管进程。`--import`、`--require` 和 `NODE_OPTIONS` 的模块预载延后到入组后；裸包名按原工作目录及 ESM/CJS 条件解析。无法等效迁移的 fork loader/eval/env-file/config-file 等启动方式在创建前给出错误与迁移方法，不静默删除参数。该新增内核树证明针对 Windows；Linux 保持原实现，不据此宣称具备 cgroup 级清理保证。

- 模块拥有自己启动的进程、后代、在途任务和资源句柄。整代 Host 的退出兜底不能代替单独停用模块时的清理。
- 热替换显式交接同一资源拥有者；准备失败沿用原资源。最终停用先关闭新入口，再结束在途操作，确认自有进程树退出后释放记录、配置和设备会话。
- 停止失败、结果未知和身份不可读保留原记录与退役围栏，继续核对同一拥有者；不给未确认停止的资源创建替身。
- 原生 Windows 进程树证明来自内核 Job 与原句柄。根进程的 `exit`、IPC 断开、发出终止请求或固定延时都不能单独证明后代已关闭。
- 对接现有外部 QQ、用户独立应用或外部模型服务时只拥有本次连接；保留第三方名称、图标和独立生命周期。任务管理器应用分组与实际父子关系、Job 归属分别核对。

回归覆盖正常关闭、超时/取消、进程崩溃、根进程先退出、模块停用、热替换、停止失败后重试，以及外部实例不被误停。摄像头与模型在终止失败时保留原进程；编译器和辅助程序在真实关闭后才报告完成。新增或修改进程入口同时核对构建、签名资产目录和最终安装包中的实际文件。

远端 Windows 品牌运行包的构建、固定运行路径与自启入口见 [Rabi Agent](../apps/rabi-agent/README.md)。它显式采用已验证的同版本、同架构 Node 与 npm，不修改系统解释器，也不把架构专用二进制混入通用 Node 源码发行包。

### 启动画面

在[主题工坊](user-guide/interface-theme.md)为本机或主题设置启动图标和特效。Manager 从 `data/desktop/startup-designs` 读取本机设置与已选主题，将有效外观写入 `data/desktop/startup-theme.json`，并将图标发布到 `startup-theme-assets`。Windows 启动窗与桌面远控连接窗直接读取本机缓存。缺少或损坏的图标回退到 Rabi 图标。任务栏、快捷方式与程序文件图标保持原样。

## 启动按需加载

打开应用时，Bootstrap 根据 `current.json` 定位本机版本和 Host Core，不读取发布清单、不扫描整包文件，也不逐文件计算哈希。清单缺失、损坏、过期，额外备份文件或不相关资源变化，都不会成为整个应用的启动阻断条件。

发现旧生命周期文件时，Host 记录告警并继续启动，不执行旧入口。该检查或告警记录发生异常时，也不会中断 Host。各功能的加载错误应由对应功能报告和处理，不牵连无关功能。

构建和安装阶段仍可使用发布清单识别产物、验证候选和回退归属；这些离线操作不再成为每次打开应用的前置扫描。版本目录定位、实际 Host Core 装载、唯一 Host owner 和 generation fence 继续负责各自的运行边界。

## 无 Git 本机快照的受控文件清单

`build-windows-release.ps1 -TrackedFilesManifest <local-json>` 可替代发布树的 `git ls-files` 枚举；省略参数仍用原 Git 行为。清单为非空 `{ "version": 1, "files": [{ "path": "scripts/example.mjs", "sha256": "<64 hex>" }] }`，仅收现有发布树中的相对文件路径。操作者必须从已核实源码的 `git ls-files` 导出相应发布树，再对实际快照内容计算哈希；清单是本机运行工件，不提交个人路径。它不是签名，也不能自行证明文件确实被 Git 跟踪或获得发布授权。

清单模式拒绝重复、越界、私有数据/环境文件路径、reparse point、缺文件与哈希漂移，复制后再次核对哈希。不自动枚举未跟踪文件；新增运行依赖仍须独立审核并进入显式必需文件或运行依赖清单。不要用空清单或伪造 Git 仓库规避边界。完整性仍由最终 release manifest 与依赖闭包验收保证。本机测试入口为 `scripts/Test-ReleaseTrackedManifest.ps1`，不启动 Host 或安装器。打包与安装是不同动作；首次验证使用新的输出目录，不复用或清空现有运行目录。

## 安装、升级与恢复

日常升级可用[更新中心](update-center.md)。公开渠道从已签名目录选择正式版和恢复包。独立更新程序在切换前核对活动实例、空闲状态、插件设置和本地文件摘要，通过原安装事务传入选中的组件。启动后按新一代 Manager 和实际运行的插件版本验收，失败时尝试恢复原版。更换宿主需要当前版本和目标版本都在签名目录内。

### 安装包发布与使用端验收

Windows Setup 的基础安装包含 Host、Manager、Web 前端、托盘和公共运行时。自定义安装可逐项选择 Agent 端和消息端，也可选装「远程控制器」，让这台电脑接受远程桌面控制，并提供截图、录屏和标注。基础安装仍可从 WebGUI 控制已接入且装有执行器的其他设备。选装「角色」后，可独立选择「记忆」「计划」「桌面宠物」。安装器自动补齐所选模块的依赖，并校验各组件的 SHA-256。组件 ZIP 可放在 Setup 同一目录供离线安装。完整 portable ZIP 包含所有模块。

双击 Setup 后可选「推荐安装」或「自定义安装」。推荐安装沿用默认位置和模块，有旧版时沿用其位置和已安装模块。自定义依次选择安装位置和模块，所选文件夹已存在时先确认是否覆盖 RabiRoute 程序文件。两条路径均直接开始安装，成功后点击「完成」。升级自动保留现有登录启动设置。组件获取失败时 Setup 会自动重试，并在安装日志中保留详细错误。

静默安装可用 `/COMPONENTS="core,desktop"` 指定基础安装，或加入 `remote_controller`、`agents\agent_codex`、`messages\endpoint_webhook` 和 `roles\role_plans` 等项目。角色是通用搜索与投递的可选筛选或上下文参数。只有目标本身属于角色时，调用才需要提供具体角色。

接到用户安装或更新请求时，先按仓库根目录的[安装更新规范](../INSTALL.md)选择渠道和执行入口。

使用端通过[快速开始](getting-started.md#检查公开版更新)查询公开版。Windows 发布工作流按校验清单收集安装包、便携包和每个组件，在两台一次性 Windows 测试机上分别执行全新安装和从较早公开版升级，检查 Host、Manager 和 WebGUI。两个任务通过后才执行所选的公开发布步骤。发布者可在 GitHub Actions 运行 **Release Windows package**，保留默认的 `publish_release=false` 仅验证候选。安装失败时可在该次运行的附件中查看 Setup 日志。

“更新到最新”以这台电脑所选渠道中已发布、适用于该平台的最新版本为准。执行前核对当前版本、渠道和目标版本。普通安装和更新使用现成安装包或已发布的组件。用户指定的版本只有源码时，说明已发布版本与目标之间的差距，由发布端准备缺少的产物。

发布负责人在统一构建环境冻结源码、依赖和工具链，生成安装包及其所需组件。用同一份候选完成下表验证后，再将版本标为可安装。记录版本、产物摘要、测试起点、耗时、人工步骤和结果。源码编译、修改锁文件或调整构建防护都属于发布端排障；使用端需要这些步骤时，将该路径记为验收失败。

| 场景 | 通过条件 |
| --- | --- |
| 全新 Windows 安装 | 在干净的受支持系统上，从实际分发入口安装，按普通用户路径启动 Host 并打开本代 WebGUI。安装器处理运行依赖，测试机无需准备开发工具链。 |
| 已有安装升级 | 从受支持的旧版及有代表性的既有配置出发，经正式入口升级。确认目标版本实际运行，设备身份和用户配置保留，复查升级前正常且受此次变更影响的功能。按实际启用项选样，并记录升级前已有的离线或异常状态。 |
| 安装中断或失败 | Setup 自动重试可恢复的组件获取错误，记录失败阶段和诊断信息。升级切换前失败时确认旧版仍可用；切换后启动失败时恢复并核对旧版。发布验收检查原事务及回退状态，用户界面只显示简短的结果。 |

打包只重建输出目录中的 `version-payload`、`distribution` 和本版安装工件，不清空整个 `OutputRoot`。已有工件先完整复制到 `build-backups/<随机ID>` 并逐文件核对 SHA-256；新生成的 Desktop/Host Runtime 和其他兄弟文件保留。因此 Runtime 可以放在 `OutputRoot` 内的独立子目录；与 payload/distribution 重叠、路径越界或备份中的 reparse point 会在删除前拒绝。回归入口为 `scripts/release-output-lifecycle.test.mjs`。

发布页同时提供便携 ZIP 和 `SHA256SUMS.txt`。便携 ZIP 使用 `RabiRouteHost.exe + current.json + versions/<releaseId>` 布局，只能解压到新的空目录，不能覆盖旧 RabiRoute 目录；升级既有安装必须运行 Setup。Setup 嵌入同一份便携 ZIP，先在安装盘暂存并逐清单校验哈希、大小、私有路径、reparse point 与 Host 自检，再按当前 application generation 执行 fenced quit；只有候选通过后才原子切换 `current.json` 与 bootstrap，失败会恢复上一指针和 bootstrap。经精确识别的旧生命周期入口会以 `.retired` 后缀移入安装器所有的非执行 quarantine；事务失败或断电恢复会把它们原位还原，foreign 和相似后缀文件不移动。`data/`、`logs/` 与 foreign 文件不参与覆盖或卸载。当前 Windows 包尚未签名，遇到 SmartScreen“未知发布者”提示时先核对校验和。

旧安装事务恢复会先执行只读所有权检查，再允许任何指针/bootstrap 还原、登录启动或计划任务恢复、quarantine 移动、版本删除及事务清理。当前 `current.json` 必须与该旧事务保存的 backup 或 candidate 字节一致，且指针结构有效；bootstrap 也必须匹配该事务的 backup 或 candidate。原本不存在的文件只允许仍不存在或匹配 candidate，支持切换/回滚中途两文件分别处于旧、新状态。必要的备份、身份或匹配证据缺失时失败关闭；第三版本、损坏的指针或 bootstrap 漂移均拒绝恢复，保留日志、backup 和相关资源，不自动覆盖后续成功发布。`rolled-back` 仍可能表示回滚不完整，不能仅凭该状态删除或跳过日志。遇到所有权拒绝时，应保留证据并人工核对，不能删除日志后盲目重试。此检查不是完整终态重构，也不判断后续登录启动设置是否仍属于旧事务。

发布清单生成时会核对桌面 profile 中启用插件声明的进程内 Web 入口：入口必须在包内且实际存在，否则拒绝打包并指出插件与缺失路径。单独重建插件包会移除后续 Web 构建生成的入口，因此必须完成 Web Bundle 同步后再冻结发布产物；不能仅凭 Manager 健康或 HTML 可下载判断页面可用。安装验收还需读取与 HTML `webRelease` 一致的模块目录及模块入口。

只恢复已有事务而不继续安装时，在原 `Install-RabiRouteReleaseTransaction.ps1` 调用的完整参数后添加 `-RecoverOnly`。该入口复用相同的安装锁、只读所有权检查和恢复流程；拒绝后续版本或文件漂移，不跳过日志校验。恢复成功返回 `state: recovered`，不解压候选、不退出 Host，也不创建新的安装事务。没有待恢复事务时保持当前安装不变。

### 安装子进程失败证据

事务 `Invoke-Checked` 按 Windows 参数规则保留空参数、空格、引号与末尾反斜杠的边界；每次调用把唯一命名的 `*.stdout.txt`、`*.stderr.txt` 写入本次 `transactionRoot`。该目录在首次候选自检之前随 candidate/backup 创建，不借用旧事务或共享临时目录。非零退出仍立即失败，不自动重放或跳过 generation fence；失败 journal 只增加操作标签、退出码和证据路径，不复制原始输出。进程启动异常另存 `*.launch-error.txt`，无法取得退出码时按 `unknown` 失败关闭。

`Stop-RabiRouteHostFenced.ps1` 的内部 Host 调用在非零退出、JSON 无效或未返回 `ok:true` 时保留自己的 stdout/stderr，异常仅引用路径；成功调用仍清理内部证据。业务 JSON 错误可能位于 stdout，排障时应同时核对双流。失败事务保留目录供人工检查，成功事务仍按原规则删除整个 staging。原始文件可能包含敏感信息，不应直接上传。此前仅有 `Fenced Host stop ... ExitCode=1` 的日志不足以确定真实根因；参数修复本身不证明真实安装故障已解决。以下归档入口仍只接受原有精确旧错误文本，不扩展到带证据路径的新错误。

### 继承环境中的大小写重复名称

Setup 的 Windows PowerShell 子进程可能继承同时包含 `NO_PROXY` 与 `no_proxy` 的原生环境块；输出重定向使 .NET Framework 在 `ProcessStartInfo.get_EnvironmentVariables` 建立不区分大小写的字典，从而在候选 bootstrap 自检真正启动前抛出重复键 `ArgumentException`。这不是 bootstrap 自检失败，也不能据此修改 generation fence。

安装和停止脚本在每次重定向启动前检查全部环境变量：名称按 `OrdinalIgnoreCase` 分组，值按 `Ordinal` 精确比较。同值重复只删除多余条目，留下一个原始条目（包括空值）；不同值则在启动目标程序前失败，`*.launch-error.txt` 记录冲突名称和处理提示，不输出环境值。必须在启动 Setup 的上游环境中统一冲突值后再重试，不自动选择大写或小写版本。不清空代理、不禁用 proxy，也不修改用户或系统环境；规范化只作用于当前安装/停止脚本进程及其后续子进程。

两个脚本独立携带相同小函数，回归测试保证内容一致，现有 Setup 嵌入路径不变，不增加需要单独部署的 helper。`node --test scripts/windows-environment-case.test.mjs scripts/windows-invoke-checked.test.mjs` 使用临时原生 `CreateProcessW` 环境块启动 Windows PowerShell，覆盖真实重复继承、同值/异值/空值、无关值保留和原有参数/日志行为；不执行真实安装或 Host quit。

### 人工核验旧 rolled-back 日志后归档（窄场景）

独立维护入口 `scripts/Archive-RabiRouteRolledBackTransaction.ps1` **没有默认安装路径，不被 Setup 或 Developer Channel 自动调用**。必须先人工确认后续第三版本已经发布成功，并保存当前指针和旧日志的 SHA256。省略 `-Archive` 只读核验；实际归档必须另行显式授权并传入该开关：

```powershell
# 所有值来自人工核验；不要将占位值原样执行。
.\scripts\Archive-RabiRouteRolledBackTransaction.ps1 `
  -InstallRoot '<canonical-local-install-root>' `
  -ExpectedCurrentReleaseId '<verified-current-release-id>' `
  -ExpectedJournalSha256 '<64-hex-journal-sha256>' `
  -ExpectedCurrentPointerSha256 '<64-hex-current-json-sha256>'
# 核验通过不代表已归档；获准后用完全相同的参数追加 -Archive。
```

大包核验可显式追加 `-Verbose`，查看 `transaction-tree`、`release-tree`、`manifest-hash`、`extra-files` 和 `cas` 阶段的开始/完成；manifest 每校验完 1000 项报告一次计数；`scope=staged-candidate` 与 `scope=current` 标明正在验证哪份发布。默认不输出进度，不改变任何校验或准入条件。进度写入 PowerShell Verbose 流（流 4），成功流仍只返回最终 JSON；外部 `powershell.exe` 的控制台可能将进度呈现在标准输出，机器解析时须在 PowerShell 调用层用 `4> '<progress-log-path>'` 单独重定向，不能把合并后的控制台文本直接当 JSON。阶段完成仅表示该阶段检查通过，不代表归档完成或运行健康。

当前仅接受 `rolled-back`、空 `quarantineMoves`、`versionMoveState=not-started`、布尔 `versionCommitted=false`、`legacyTaskMigrationState=restored`、`autostartState=captured`，且错误精确为 `Fenced Host stop failed with ExitCode=1.`。还必须同时满足：

- 旧事务原本已有指针和 bootstrap；backup 完整；安装 `versions/<old-release>` 目标目录和 quarantine 目录必须不存在；当前不是旧 backup 或 candidate release。
- `not-started` 正常会把完整候选留在 `.install-staging/<transaction-id>/candidate`，不能把它等同于已提交的安装版本。现在要求该候选完整存在：根层仅有非空 bootstrap、有效 `current.json` 和 `versions`，后者仅有与旧 journal 一致的唯一版本。候选与当前发布复用同一个只读验证函数，逐项核验完整 manifest、大小/哈希、必需项、额外文件、canonical payload/releaseId 和 reparse 边界；损坏或缺失的候选拒绝。候选全部原位保留，不执行其中程序。候选 bootstrap 仅校验普通非空文件及路径，发布 manifest 不覆盖根 bootstrap，不能据此宣称其签名或独立来源已认证。
- 旧任务备份明确 `wasPresent=false, wasRunning=false` 且无 XML；登录启动和旧登录启动快照明确原本不存在，settings 快照若存在则校验原备份哈希。不会读取或恢复当前用户设置、快捷方式或计划任务。
- 当前完整 manifest 的必需文件、全部文件大小/哈希、额外文件、canonical payload/releaseId 与指针均通过校验；根 bootstrap 与旧 backup 字节一致。这里使用只读文件验证，不执行 Host、自检或运行期健康请求；运行健康仍需操作者独立核验。
- 安装根及证据路径必须是规范本机绝对路径；拒绝路径逃逸、别名形式和任意祖先/证据树 reparse point。缺失、冲突或其他状态只读拒绝，不提供强制绕过。

入口沿用安装/Developer 的同名 mutex，获取前后及提交前检查 journal/指针 SHA256。先用 `CreateNew`、`WriteThrough` 和 `Flush(true)` 持久化原始日志字节到原事务所有权目录 `.install-staging/<transaction-id>/journal-<sha256>.original.json`，再无覆盖移动活跃日志为同目录 `journal-<sha256>.removed.json`。版本、backup、candidate、快照和中断的 `.pending` 证据全部保留，不删除、不恢复、不改写旧日志状态。已持久化未移动及已移动重试均可识别；已有异值归档拒绝覆盖。此 `Local\` mutex/CAS 只约束同一 Windows 登录会话、相同 canonical-root 的协作安装写入者；执行前必须排除其他登录会话或不同文件系统别名的写入，不是跨会话互斥、恶意本机管理员并发替换或存储硬件断电语义的保证。原安装恢复门禁不变，不能推广为所有 `rolled-back` 均已完成。

## 生命周期所有权

后台任务故障与核心接口就绪分开判断：`health.state` 不因记忆整理等后台 incident 单独降级；`health.backgroundState` 和 `health.backgroundIncidentCount` 保留故障状态，详细原因仍在 `backgroundLifecycle` 和日志中。必需能力、计划存储启动和路线就绪检查不变。后台任务独立退避，不能阻断无关 API。记忆整理的投递结果不确定时持久化待核对状态，后续只读原投递回执；没有确认不能自动重发。移除的调度目标不再计入当前故障汇总。

健康探测单次期限为三十秒，仍要求连续三次进程探测失败才重建。计划存储冷启动时 `/health` 可能超过数秒，单次探测会等到本次请求结束。Host 保留有效 READY 对应的 generation、实例、PID、地址与事件循环存活检查；HTTP 正常且 `live=true` 时，`requiredReady=false` 只使该代报告为降级，不会因此拒绝启动或重建整个应用。Manager 仍如实报告缺少的能力；不可达、错误身份、非存活或损坏的探针数据仍判为失败。这不是对长时间卡顿的替代诊断。

Manager 为线程桥发现允许工作目录时，只从 Desktop 索引查询任务 ID、目录及归档标记，保留最近一万条记录的范围；不读取任务正文或侧栏名称索引。任务名称解析与模型设置仍由原 Desktop owner 合同负责，不能用目录发现替代投递身份检查。

Host 在十五分钟内累计五次 generation 失败后进入 `faulted`，停止自动重建并等待明确的 Host 重启命令，避免约一分钟一轮的失败绕过熔断。Manager 启动前三分钟使用 10 毫秒 CPU 采样，每十秒向 `logs/manager/manager-runtime-YYYY-MM-DD.jsonl` 写入 `startup_cpu_sample`：只含耗时、定时器延迟及前十二个函数位置，不含消息、参数或完整绝对路径。采样不开放调试端口，到期自动停止；采样失败不阻断业务启动。

| 组件 | 负责 | 不负责 |
| --- | --- | --- |
| RabiRoute Host | 当前用户单实例、应用代、子进程 Job、启动顺序、有界重启、本机控制命令 | Route、插件业务、WebGUI 状态、桌面表现 |
| Manager | HTTP API、业务事实、插件 generation、持久化、Route 与 Gateway | Windows 应用单实例、启动托盘、修复托盘 |
| 托盘/任务窗口 | 展示 Manager DTO、收集用户操作、打开当前 WebGUI、请求 Host 退出 | 启动或关闭 Manager、扫描端口、写业务文件、自行常驻 |
| Manager 插件 | 在 Manager generation 内提供声明过的能力 | 拥有 Host/Manager/托盘的应用生命周期 |

```mermaid
flowchart TD
    A[用户、登录启动或安装器] --> H[RabiRoute Host]
    H --> J[本代 Windows Job]
    J --> M[Manager 子程序]
    M -->|同代 READY: generation + instance + URL| H
    H --> T[托盘/任务窗口子程序]
    T -->|HTTP DTO / command| M
    T -->|命名管道：activate / quit| H
    M --> P[插件 generation]
```

Host 使用当前用户命名 Mutex 保证唯一实例，并通过当前用户命名管道接收 `activate`、`status`、`restart` 和 `quit`。第二次启动只激活现有 Host，不创建第二组 Manager 或托盘。

Manager 另持有按当前用户与产品安装身份派生的操作系统命名管道租约，防止旧版手工入口成为第二个状态写入者。租约随进程结束由 Windows 自动释放；`manager-instance.lock` 只保存诊断身份，不再根据“某个 PID 仍存在”判断所有权，因此断电、Job 强杀或 PID 复用不会把 Manager 永久锁死。

每次启动 generation 时，Host 创建新的 Windows Job。Manager 与托盘都以 `CREATE_SUSPENDED` 创建，先加入 Job，再恢复执行；因此 Host 退出或 Job 被关闭时，本代子程序不能变成孤儿。Manager 先启动，Host 只接受带匹配 `applicationGenerationId`、Manager PID、`managerInstanceId` 与回环 `baseUrl` 的结构化 READY；验证通过后才启动托盘。

工作台启动本机命令或原生 CLI 前会保存已核实的 Host Job 作用域。发生进程异常、重启或升级时，同一电脑、同一 Windows 会话和 Job 命名空间内的 Manager 可通过原命名 Job 已消失确认本地进程树退出。恢复只结清原执行占用，不推断退出码、产物或外部调用结果。缺少作用域的历史记录、其他 Windows 会话及访问失败仍需原执行证据。

发布包继续在 `versions/<releaseId>/node.exe` 保存经过清单校验的 Node.js。Host 启动 Manager 前会把该文件校验并同步到安装根目录固定的 `runtime/RabiRoute.Runtime.exe`，所有 Manager、Route 和工作进程都从这个固定路径启动。升级只切换版本内容，不再改变 Windows 看到的网络程序路径，因此启用局域网 WebGUI 或 RabiLink 局域网远端访问后，防火墙不会随每个 `releaseId` 重复询问。`runtime/RabiRoute.Runtime.exe` 与当前发布副本不一致时由 Host 修复；卸载只在哈希匹配时删除它，其他文件保持不动。

Host 同时向 Manager 与 Desktop 提供只读的发布目录（`RABIROUTE_PACKAGE_ROOT`）和稳定的运行数据目录（`RABIROUTE_STATE_ROOT`）。Desktop 从发布目录读取程序和图标，但截图图片、框选历史、贴图状态、滑词设置和 COM 生成缓存等可写内容只进入安装根目录。`versions/<releaseId>` 不接收运行数据；发布清单用于构建和安装工具，不在正常启动或状态读取时扫描整个版本。

## 实例身份重置

正常操作使用 [RabiLink 配置中的重置按钮](user-guide/instance-identity.md)。Manager 将确认请求交给安装根的正式 Host，Host 校验调用者、当前运行代与操作 ID，先保存 `queued` 状态，再停止整代并执行离线身份事务；备份不是公开资料。Manager 的 `RABIROUTE_HOST_EXECUTABLE` 由 Host 提供，页面不能指定执行路径。远程管理代理不能调用重置接口。

外机身份检查导致 Manager 启动失败时，可使用正式 Host 命令恢复。先执行 `RabiRouteHost.exe --command status --json`，从当前状态取得 `controlFenceGenerationId`（正常运行也可使用 `applicationGenerationId`）；从运行数据 `data/Config.json` 读取当前 `rabiGuid`。将这一个 GUID 和新生成的 UUID 写入私有 UTF-8 请求文件，内容为 `{ "operationId": "<新 UUID>", "expectedGuid": "<当前 GUID>" }`，再调用：

```text
RabiRouteHost.exe --command reset-instance-id --application-generation-id <当前 fence> --identity-reset-request <私有请求文件的绝对路径> --json
```

无 Host、缺少 fence、旧 fence 或 GUID 不符均不能无条件重置。`queued` 仅表示受理；结果记录在 `data/rabilink/identity-resets/<操作 ID>/host-status.json`，备份及身份事务回执在同目录。请求或回执丢失时只查原操作，不生成新操作重复执行。重启后通过 Host 重新发现 `managerBaseUrl`，核对 `/meta` 的 generation 与 instance，再读取新实例身份。

Host 冷启动发现 `identity-reset-pending.json` 时，先在无 Manager 的状态下恢复原操作。恢复使用备份及写入前后哈希核对全部文件，无法确认时保留事务并进入故障状态；不删除标记、无 fence 退出或单独启动 Manager。机器归属标记不是网络授权，也不新增其他电脑的服务权限。

## 可追溯的设计依据

这套边界参考的是生命周期不变量，不照搬参考项目的进程布局或端口：

- Sunshine 当前 `master` 的 [`src/system_tray.cpp`](https://github.com/LizardByte/Sunshine/blob/master/src/system_tray.cpp) 把托盘作为 Sunshine 进程内线程，托盘退出回调调用 [`lifetime::exit_sunshine`](https://github.com/LizardByte/Sunshine/blob/master/src/entry_handler.h)，因此托盘操作落回同一个应用退出边界，而不是成为独立常驻程序。
- Sunshine 的 Windows [`tools/sunshinesvc.cpp`](https://github.com/LizardByte/Sunshine/blob/master/tools/sunshinesvc.cpp) 给子程序使用带 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` 的 Job，监视子程序退出；正常停止先请求优雅终止并等待最多 20 秒，再用强制终止兜底。RabiRoute 保留单 owner、Job、统一 quit/restart 和“先优雅、后强制”的不变量。
- RabiRoute 的 Manager 是 Node.js，托盘是 Python/Qt，插件还需要独立故障域，因此采用 Host 加两个同代 child，而不是把托盘做成 Manager 线程。这是语言运行时和插件隔离造成的有意差异，不改变 Host 的唯一生命周期所有权。
- DSH 只提供插件 scope 与依赖感知卸载的设计参考：RabiRoute 据此用 generation、`readyRequires`、process lease 和依赖逆序释放管理插件。DSH 式进程内 isolate 不被当作安全沙箱；RabiRoute 的 `in_process` 是受信任扩展，`isolated` 是独立故障域，名称不能替代操作系统权限边界。

Sunshine 的固定 base-port 约定不属于这里采用的不变量。RabiRoute 不把端口写死为安装配置；Host 只缓存最近一次成功启动的端口，并由本代 Manager 重新绑定、发布和验证。

## 环境变量重复键导致启动失败

若 Host 日志出现 `An item with the same key has already been added. Key: NO_PROXY`，且堆栈指向 `BuildEnvironmentBlock`，表示旧版 Host 构造子进程环境时无法处理大小写不同的同名变量；并不表示知识库损坏或必须删除系统代理设置。修复后的 Host 按 Windows 的大小写不敏感规则合并继承变量（枚举中后出现的值覆盖先出现的值），然后应用 Host 显式覆盖；值为 `null` 的覆盖会删除该键。输出仍为按键排序、双 NUL 结尾的 UTF-16 环境块，不修改父进程或系统环境，也不记录变量值。

通过 Setup 或本机 Developer Channel 安装包含修复的 Host Core，保留既有数据与版本回滚点；只重试同一个旧 Host 不会修复此问题。恢复后从 Host `status` 动态取得 URL，核对 `/meta` 的 generation、实例和 PID，再检查 WebGUI 文档及其模块入口。不要扫描端口、单独启动 Manager 或原地替换活动版本 DLL。

## Host 状态查询未取得响应

`RabiRouteHost.exe --command status --json` 直接读取 Host 控制管道。Host 对有效 `status` 请求先返回当前状态，生命周期命令继续执行调用方身份核验和持久审计。查询超时、管道中断、权限拒绝或损坏响应会返回 `ok:false`、`state:"unknown"` 和退出码 2。未取得响应时无法确认 Host 是否存在，已有 Host 的 `faulted` 状态以实际响应为准。

首次启动时，未连接到 Host 的预检仍继续已有启动流程。启动窗口继续等待真实响应。排障时保留查询错误并查看 Host 日志，再使用正式启动或恢复入口。

从桌面打开 RabiRoute 时，启动窗里的标志随启动进度点亮。星轨配色跟随当前主题，关闭 Windows 动画后星光保持静止。启动器和远控桌面组件共用 `assets/rabi-starlight.json`。启动器将它嵌入可执行文件，远控组件安装时将它复制到本地。

## 动态 Manager 端点

Developer Channel 将 Qt 依赖的临时构建放在本机 `%TEMP%/rabi-qt-<唯一标识>` 短路径中，避免依赖裁剪时触发 Windows PowerShell 长路径限制；完整托盘仍重建并进入候选版本，安装地址和业务数据位置不变。

第一次启动时，Manager 把端口 `0` 交给操作系统，取得当前可用的回环端口。之后 Host 会把最近一次完成整代健康校验的端口保存到 Host 自己的状态目录；下一代会优先尝试该端口。该端口已被占用、已被浏览器禁止访问或缓存无效时，Manager 自动重新向操作系统申请安全端口，Host 在新一代完成健康校验后覆盖缓存。因此正常重启会保持 WebGUI 地址，端口冲突时仍能自行恢复。

缓存只保存端口，不保存 URL、`applicationGenerationId` 或 `managerInstanceId`。端点身份仍包含：

- `applicationGenerationId`：Host 创建的一代应用身份；
- `managerInstanceId`：本代 Manager 实例身份；
- `managerBaseUrl`：本代真实回环地址；
- Manager PID：READY 必须来自 Host 刚启动的子程序。

这些字段由 Host 状态与托盘持有，不通过端口扫描猜测，也不把旧实例的 URL 当成下一代地址。托盘调用 `/meta` 时必须同时验证应用代和 Manager 实例，失败时只显示离线；Host 的独立健康探针连续发现不可达或身份不匹配后，才按唯一 owner 的职责重建整代。

查询当前状态：

```powershell
& "$env:LOCALAPPDATA\Programs\RabiRoute\RabiRouteHost.exe" --command status --json
```

返回的 `managerBaseUrl` 才是当前 WebGUI 与本机 API 地址。用户从托盘选择“打开 RabiRoute WebGUI”时，也由托盘打开这条经过 Host 绑定的地址。

## 启动、重启与退出

安装版 RabiSpeech 通过固定的 `runtime/speech/RabiSpeech.exe` 启动，当前版本提供 `windows_host.py`、业务代码和依赖位置。首次启动从已验证版本准备入口，内容相同不重写，内容变化时原子替换；运行中无法替换就报错，不退回带版本号的可执行路径。这样普通更新不会因路径变化再次触发 Windows 防火墙提示。迁移到固定路径时仍可能需要一次授权；不自动创建或扩大公用网络放行规则，保留现有监听地址与手机连接配置。

安装版从开始菜单、桌面快捷方式或登录启动项直接运行 `RabiRouteHost.exe`。源码仓库不再提供生产启动兼容入口；开发时使用 `npm run dev`，需要 WebGUI 热更新时使用 `npm run dev:hot`。验证构建后的 Windows 运行态时，只启动本机构建或安装目录里的 `RabiRouteHost.exe`。

普通改动按[受影响组件选路](../skills/rabiroute-build/SKILL.md#按变更选择发布入口)，使用安装版支持的插件选版、Web 补丁、托盘换版或源码补丁入口。验收回读实际组件版本和目标行为。

明确要求整代更新，或活动基线的兼容性检查证实必须整代切换时，使用 Developer Channel。先把 NAS 源码物化到本机开发目录并安装锁定依赖，再从本机执行以下命令。

```powershell
.\scripts\Publish-RabiRouteDeveloperCandidate.ps1 -SourceRoot C:\path\to\local\RabiRoute
```

已有不可变候选时，可先用 `Invoke-RabiRouteDeveloperApply.ps1 -CandidateRoot <路径> -Preview` 读取当前应用代际、Manager PID、组件差异及 Host Core 是否变化。预览只读。兼容性与遗留补丁检查仍从各自规定入口取得结果。

开发版切换会保留安装程序写入 `current.json` 的 `componentsInstalled` 组件清单。原来没有清单的安装仍沿用默认行为。清单格式无效时，脚本会在停止现有 Host 前报错。切换失败时，回退会恢复完整的原版本指针。

开发版封装时会从同一次构建复制完整的内置 MCP 运行文件，包括版本信息、服务入口和电脑卡片。独立安装的 MCP 仍使用各自客户端配置的入口。

从 Git 工作区封装时，开发版按 Windows 安装包的公开文件规则更新 `src/plugins`，移除已退役源文件，保留语音服务原生程序。使用独立源码快照时，给 `new-rabiroute-developer-candidate.mjs` 传入 `--tracked-manifest <文件>`，使用 Windows 构建的版本 1 清单，包含所有受管插件源码的 `path` 和 `sha256`。没有 Git 和清单的纯编译产物仍沿用基底的源码副本。插件运行版本以当前 Manager 加载的包及其哈希为准。

开发版在封包前用本次构建的安装与恢复脚本替换旧版副本。含 Web 快照的候选根据最终的后台文件与页面资源重建 `web-release.json`、`web-release.zip` 和 `web-release-info.json`。构建器逐项解压到内存核对摘要，跳过源码目录的 `dist/web-patches` 缓存。缺少本次快照构建器或安装事务依赖时，保留当前安装并报告缺项。

Developer Channel 只在本机执行增量 build，以当前不可变版本为基底生成带完整 manifest 的新候选版本，然后通过唯一 Host 做 fenced quit、原子切换 `current.json`、启动完整新 application generation，并核对 Host→Manager/Tray、动态 URL 与 `/meta` 身份。失败时指针自动回滚并恢复上一版本。它不从 NAS 运行代码、不直接启动 Manager/Tray，也不生成发行压缩包；`package-lock.json`、根 Bootstrap 或依赖运行时变化仍必须走完整发行流程。默认会重新构建托盘 Desktop runtime 与 Host Core，避免候选版本夹带基底中的陈旧二进制；只有明确复用已安装构建时才传 `-RebuildDesktopRuntime:$false` 或 `-RebuildHostCore:$false`。

复用已安装的托盘运行时时，候选包跳过 Python 启动后生成的 `__pycache__`，避免把可变缓存写入发布清单。托盘源码随候选包交付。

重复激活时，核对安装指针、候选摘要和 Host 状态中的 `applicationReleaseId`，同时读取同一就绪应用代。旧 Host 未返回发行 ID 时，使用能读到的 Manager 启动路径。证据一致时返回 `changed=false` 并保留运行进程。完成候选切换时返回 `changed=true`。

候选版本同时完整替换本次源码中的 `docs/`、`plugins/`、`skills/` 和 `source-patches/`，删除候选内已退役的同层文件，避免新消息包指向旧接口合同、遗漏新模块开发指南或加载旧插件入口及清单；缺少任一目录时构造失败，旧版本保持不变。业务数据、补丁操作回执和动态注册记录不属于这些发行目录，不随构建清理。

根目录中英文 README 与版本更新日志也必须来自本次构建源码；缺少任一文件时构造失败，不沿用基底中的旧说明。

构造前和封存前都必须核对构建的 `dist/plugins/profiles/desktop.json`、全部已启用插件的清单、身份和运行入口，以及 Web Bundle 及其资源。插件目录或 profile 缺失时直接失败，不能将半成品构建封存后再停止旧服务。不要在构建或候选复制期间另行清理、重建同一源码目录；安装互斥锁只保护安装切换，不能替代构建产物的独占使用。

```powershell
& "$env:LOCALAPPDATA\Programs\RabiRoute\RabiRouteHost.exe"
```

显式重启整代：

```powershell
& "$env:LOCALAPPDATA\Programs\RabiRoute\RabiRouteHost.exe" --command restart --json
```

托盘的“退出 RabiRoute”通过 Host 控制管道提交带当前 `applicationGenerationId` 的退出请求。Host 先停止本代，再退出自己；旧托盘不能用过期 generation 关闭新应用。Manager 的普通 HTTP API 不提供应用启动/关闭入口。

Manager 或托盘意外退出时，Host 关闭整个 Job，并按有界退避创建完整新 generation。连续失败达到熔断阈值后 Host 留下日志并停止重试，避免无限复活和重启风暴。托盘不会在 Manager 离线时独自重连到任意端口。

## 从源码运行

跨平台或后端开发仍可单独运行 Manager：

```powershell
npm install
npm run build
npm run start:manager
```

这是开发入口，不代表 Windows 安装版生命周期。Manager 会把操作系统分配的真实 URL写到标准输出；源码模式的调用者显式使用该 URL，不存在产品级固定端口发现协议。

## 局域网动态发现

只有用户启用 WebGUI 局域网访问且 Manager 确实监听 LAN 时，Manager 才发布标准 DNS-SD 服务 `_rabiroute._tcp.local.`。SRV 记录携带本代操作系统实际分配的端口；TXT 包含协议版本、`/.well-known/rabiroute-manager` 路径、稳定 `guid`、`applicationGenerationId` 和 `managerInstanceId`，不发布 WebGUI 密钥、Host 控制令牌或私有路径。

Android SDK 的无参 `scanLan()` 消费该 DNS-SD 服务，从解析到的主机与端口读取 well-known 身份文档，并返回完整动态 Manager URL。协议缺失、身份不匹配、解析失败或超时时显式失败/返回空结果，不回退到 `8790..8799` 猜端口。局域网发现只负责定位与身份栅栏；其他 Manager API 仍按 WebGUI LAN 安全策略鉴权。

Manager 对每个非回环 IPv4 接口独立选择组播出口，`/meta.lanDiscovery.interfaces` 返回逐接口名称、地址、发布状态与错误；部分成功不隐藏其它接口失败。`published` 只证明本机发送路径，不证明客户端收到。新版远端连接器将同一 guid/generation/instance 的多个已核验网卡地址视为同一 Manager，不把多地址误判为多实例；不同在线代／实例仍拒绝歧义。发现、well-known、self 与 meta 自动核对由连接器负责，不要求 Agent 手动检查或重新授权。真实跨机发现须在目标网络验证，不用本机回环成功代替。

## 构建

Windows 构建必须在本机磁盘完成；NAS 只保存源码，不能作为应用、构建中间产物或运行日志位置。

发布包包含按当前 Agent 脚本源码计算标识的终端、电脑控制和托盘预编译组件。打包时校验组件存在、程序集格式和复制后的哈希；缺失时停止打包。

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\build-windows-release.ps1 `
  -OutputRoot C:\RabiRouteBuild
```

在受管 Windows 环境中，从获准的构建会话为已完成构建的源码单独生成安装包。

```powershell
.\scripts\build-windows-release.ps1 -SkipBuild -RespectPowerShellExecutionPolicy -OutputRoot C:\RabiRouteBuild-Managed
```

生成的 `*-managed-setup.exe` 沿用目标环境生效的 PowerShell 执行策略，覆盖安装、恢复、卸载预检、卸载和事务调用的脚本。普通安装包、组件选择及完整性校验保持原样。手动恢复时，在完整的事务参数中同时保留 `-RespectPowerShellExecutionPolicy` 和 `-RecoverOnly`。若策略拒绝执行，先检查安装日志及事务记录，使用组织批准的部署流程。

旧版穿戴设备计划任务的启动命令会覆盖执行策略。受管安装包在识别到该任务，或确认未完成事务需要恢复该任务时，会在切换程序或停止 Host 前中止，保留任务和恢复证据。请按原获准流程处理旧任务或完成原事务，再运行受管安装包。

GitHub Actions 通过 `RABIROUTE_RELEASE_OUTPUT` 显式指定 Runner 本机输出目录，并将同一目录传给打包脚本、构建产物上传和 Release 上传。依赖安装、完整构建、测试及公开配置检查分别执行；先构建 Agent runtime，再执行需要该产物的测试，任何步骤失败都阻止发布。

发布包包含：

- 单文件、自包含的 .NET 9 `RabiRouteHost.exe`；
- `dist/` Manager、RibiWebGUI 与所选插件包。完整便携包包含全部插件。
- 本机 Node.js runtime 与生产依赖；
- `desktop-runtime/` 中作为纯表现子程序的 PySide6/Qt Desktop；
- 默认配置和公开资源。

`RabiRouteHost.exe` 是开始菜单、桌面快捷方式、登录启动和卸载停止流程的唯一目标。安装器升级前通过 Host 控制命令停止现有 generation，并移除退役的并行生命周期入口和旧启动快捷方式；不保留能够复活旧架构的旁路。

便携 ZIP 只支持解压到新的空目录，不是原地覆盖升级介质。ZIP 无法删除旧目录里多余的 EXE、watcher、计划任务或登录启动入口；既有安装必须由 Setup 执行 fail-closed 停止与迁移。作为最后一道组合根门禁，Host 在创建 Manager 或托盘前同时检查当前版本包根与状态/安装根中的退役 Desktop、Tray 与 watcher 文件；发现任意精确旧入口就以 `legacy_overlay_blocked` 拒绝启动，不自动删除文件，并明确要求换空目录或运行 Setup。相似后缀备份文件不命中，干净的 Setup 安装也不会被误拦。

## 每日 Windows 发行

运行 [`daily-windows-release.ps1`](../scripts/daily-windows-release.ps1) 并加 `-PlanOnly`，可读取远端主线、目标版本和现有发行记录。正常运行时，脚本从已锁定的提交构建与生成发行说明，按 `SHA256SUMS.txt` 校验 Setup、便携包及组件。发布前再次核对远端。已有发行草稿或标签冲突、主线已变化时，保留原发行记录和已生成的产物。处理结果写入工作目录的 `report.json`。

## 日志与验收

Host 日志位于：

```text
%LOCALAPPDATA%\RabiRoute\diagnostics\host\host-YYYYMMDD.log
```

Desktop 的每次启动仍保存自己的崩溃证据包；Manager、插件与 Route 日志保持各自事实源。验收至少覆盖：

1. 连续双击只保留一个 Host 和一代 Manager/托盘；
2. 先占用任意常见本机端口，RabiRoute 仍取得新的动态端口；
3. Manager READY 身份匹配后才出现托盘；
4. 分别终止 Manager 与托盘，旧 generation 全部结束，只重建一代；
5. 退出后 Host、Manager、托盘与受租约管理的插件进程都消失，且不会复活；
6. `--command status --json` 与 Manager `/meta` 的 generation、instance 和 URL 一致；
7. 退役生命周期入口、固定端口默认值和 Manager HTTP 应用启停路由不在正式调用链与发布包中。
8. Manager 与其 Node.js 子进程的可执行文件路径固定为 `<install-root>/runtime/RabiRoute.Runtime.exe`，升级后不会回到 `versions/<releaseId>/node.exe`。

## 隔离 Host 验收

开发验收可在本机临时目录内准备独立发行目录：根目录只包含验证过的 `RabiRouteHost.exe`、`current.json` 和 `versions/`，不复制 `.env`、`data/`、路由、角色或凭据。在根目录创建 `.rabiroute-acceptance`，内容必须为 `RabiRoute isolated acceptance fixture v1`（无换行）。启动器进程的 `TEMP` / `TMP` 必须指向该目录的本机父级，并使用不包含业务凭据的环境。

用该目录的 Host 执行 `--acceptance` 启动；查询和受代号约束的退出命令同样附加 `--acceptance`。验收入口使用独立单例与控制管道、只读 Manager、独立锁和不继承业务环境的子进程，关闭路由自启动；它不注册或修改正式的提权任务。普通启动与状态查询保持原有行为。验收应核对独立 generation、Manager 与托盘身份、页面资源及正常退出，并另行确认正式 Host 的身份和健康未变。验收目录不是正式安装，验收成功不代表已完成版本切换。
