# 逐机更新与插件核对

适用于“更新到最新”“全部插件”“几台电脑同步”和中断恢复。先核实用户选定的渠道与机器范围。已有更新任务沿原记录办理。

## 每台设备一份清单

| 对象 | 开始时核对 | 实装后验收 |
| --- | --- | --- |
| 完整主机 | 原设备和用户、安装根、渠道、选装组件、指针、配置来源、Host、Manager、托盘 | 实际发布包、进程路径和出生时间、代际、原设置、端到端业务 |
| 每个插件实例 | 实例 ID、包 ID、启停、固定策略、选定版本、运行哈希、权限、依赖 | 版本与字节匹配，已初始化，旧实例已退出，页面和接口可用 |
| Web 与独立组件 | 实际网页修订、入口及资源、托盘和独立程序来源 | 原入口返回的 HTML、脚本、样式和受影响文件哈希，组件实际运行身份 |
| 轻量连接器 | 节点 ID、平台、连接、实际进程、共同发布与定向摘要、任务占用 | 原身份重连，worker 与托盘分别核对运行路径和发布摘要 |
| 中转与跨机链路 | 实际使用的连接方式、请求来源和目标、原故障入口 | 从原调用端访问同一目标并回读实际结果 |

按设备和实例 ID 对齐。一个包可能对应多个实例，设备昵称、插件总数和活动数量都不能代替逐项匹配。保留已停用登记、用户自行安装的插件及未选装组件。先列出已核实相同、待更新、实装通过、需要恢复和暂不可验的项，结束时每一项都应有去向。

## 插件清单工具

在可信的 RabiRoute 仓库根目录运行[只读检查脚本](../scripts/plugin-audit.mjs)。`$evidence` 是已准备好的私有证据目录。每台主机分别生成快照，路径使用不同文件名。同一份不可变发布包可在一次 `plan` 中重复指定 `--before` 比对多台主机。每个包计算一次哈希，按 `managerInstanceId` 区分结果。默认通过项目的动态发现模块连接本机，读取 `/meta` 和三个目录。隔离验收时只连接已核实的测试 Manager READY 地址，检查其身份。禁止候选继承正式凭据或接入正式服务。

```powershell
$check = "skills/rabiroute-build/scripts/plugin-audit.mjs"
node $check capture --out "$evidence/before.json" --inventory-only
# $release 为已核实的目标包根目录。扫描每个已安装实例，保留单独安装的插件
$profile = Join-Path $release "dist/plugins/profiles/desktop.json"
# 使用已构建的同源包加载器，逐一查找同版本的文件差异
$packages = Join-Path $release "dist/plugins/packages"
node $check plan --before "$evidence/before.json" --profile $profile --packages $packages
# $ready 是隔离 Manager 实际输出的 READY 身份 JSON 文件
node $check capture --ready $ready --out "$evidence/target.json"
# 正式采用后重新发现当前实例，采集运行结果
node $check capture --out "$evidence/after.json"
node $check compare --before "$evidence/before.json" --target "$evidence/target.json" --after "$evidence/after.json" --profile $profile --packages $packages
```

- 每次采集前核对设备和进程归属。`--ready` 读取含 `managerBaseUrl`、`applicationGenerationId`、`managerInstanceId` 的独立 JSON 对象，核对回环地址和 `/meta`，失败即停止本次采集。目标快照必须来自与升级前后不同的测试 Manager，使用该机适用的组件、启停和固定策略，另核已验收的版本清单与包哈希。若预演仍选旧包，先处理差异。切换环境后再执行对应命令，不能把同一现场的多次读数当作目标依据。
- `capture` 用 `--timeout-ms` 指定每次发现和每个 HTTP 请求的超时，单位毫秒。`--inventory-only` 适用于升级前盘点，省去 Web 入口下载。完整采集对每个原生插件模块读取一次入口并计算 SHA-256。单个入口超时或资源清单有误时，保留其它检查结果。身份、修订或激活变化时丢弃混合快照，重新发现。脚本只保留必要状态和摘要，文件仅新建。
- 采集时对 `/meta` 的 `rabiGuid` 计算摘要。升级前后设备摘要不同会中止比较，允许同一设备更换 Manager。旧快照缺摘要时 `deviceVerified` 为 false，另查原设备身份或重采。隔离候选的设备身份独立核查。
- `plan` 先列版本差异（`changes`）、独立来源（`independent`）与映射不唯一的项（`ambiguous`）。按原组件归属确认后两类。清单有候选包、该机从未选择的组件不自动安装。可省去 `--packages` 快速看版本。指定该参数后，脚本用可信仓库已编译的 `dist/plugin-kernel/packageLoader.js` 计算每个目标包的运行哈希。核查 `different` 中同版异内容或尚未生效的项和 `unavailable` 中缺失、不可读或标识不符的包。`disabled` 表示停用且目标包可读。若发现差异，先区分独立更新、托管包优先、生成文件和真实功能变化，避免降级或整批替换。没有同源加载器时，使用发布包的受支持入口独立核对，保留缺项。
- `compare` 按三份快照和明确新增的实例 ID 逐项核对。候选和实机同时多出同一个实例也会报差异。仅对用户明确选择的新增项逐个附加 `--allow-add 实例ID`，可重复指定。已列入的实例必须在候选与实机中同时出现，仍需核对包、版本和策略。
- `--profile` 核对候选版本。正式验收同时指定 `--packages`，用独立发布包核对候选和实机的运行哈希，防止二者误选同一旧包。包不可读、缺失或同版哈希不符均会报差异。`releaseCoverage` 列出实机匹配数量、停用项和独立来源。未指定包目录时该字段为 null，缺少发布字节核验。独立发布版使用已核准的对应清单和产物另验。停用项保持停用，核对选定版本和状态，再查原机实际解析到的文件哈希。
- 退出码 0 表示本次纳入的插件检查通过，1 表示有差异或必需能力未就绪，2 表示输入、采集或身份检查失败。初始化失败、缺少必需能力、退役未完成及策略未知的实例都应逐项处理。损坏或已移除的实例可能缺少更新记录，盘点时列入 `unknownPolicy`，保留原策略。`permissionChanges` 列出升级前后清单权限变化，`permissionsUnknown` 列出缺少证据的实例。另查 `PluginProfileSettings.snapshot()` 中配置授权和已移除项，仅比对结构与摘要。
- 原生插件目录与当前页面分别验收。按[Web 热补丁合同](../../../docs/web-hot-patches.md)从原入口读取根 HTML 和带 `webRelease` 的模块目录。独立资源包保持自身修订，随页发布的模块核对适用的页面修订。入口引用的脚本、样式、懒加载资源和业务操作另验。
- 旧版缺接口时，从对应的受支持管理入口取得等价事实。某项无法确认时保留缺口。不要为通过检查而启动停用项、清理策略或把可选故障扩大成启动条件。

### 原生窗口引用的本地文件

单包构建后、导入前执行[本地 HTML 检查](../scripts/local-html-assets.mjs)。`$packageDirectory` 指向包含 `rabi.plugin.json` 的版本目录。

```powershell
node skills/rabiroute-build/scripts/local-html-assets.mjs $packageDirectory
```

页面引用 `canvas.js` 时，包里只有 `canvas.mjs` 会报缺件。先用对应构建入口生成运行文件，再重新选包并验证窗口。检查成功退出 0，缺件或路径不安全退出 1，输入不可读退出 2。

`plan` 和 `compare` 指定 `--packages` 后也会检查。检查器按包读取本地 HTML 和目录清单，核对静态脚本、样式和预加载引用。外部地址不发请求，动态导入和 CSS 内部引用另验。异常实例列入 `unavailable`，详情见 `plan` 的 `htmlIssues` 或 `compare` 的 `releaseCoverage.htmlIssues`。发现引用异常时退出 1，其余实例继续核验。

## 整代切换时确认旧实例已退出

仅在确需整代切换时执行。先记录原安装根、活动指针、进程启动时间、代次、在途工作和可用回退。先用隔离副本完整演练实际切换工具，复用同一份脚本和参数解析。用结构化回执传递阶段与身份，避免从脚本文本截取后重跑。比较时间时保留原始字符串，或转换成同一时区的时间值。

- 原 `quit` 已受理时，先按原请求核对生命周期日志与退出状态。Windows 启动器的 `--command status --json` 只查询在运行的控制管道。管道消失或超时可能返回 `unknown`，据此无法判断退出是否完成。
- 支持按代查询的版本，可从同一安装根用 `& $hostExe --command status --application-generation-id $previousGeneration --json` 辅助确认。核实原代退出回执、原进程和所属作业已退出、指针符合原事务预期，且没有新的启动或切换。只凭一个返回值或 PID 消失无法确认。查到新代正在启动时，跟随原启动记录，避免重复退出或启动。
- 旧代已退出且后续步骤失败时，先经稳定 Host 入口恢复已验收的服务，保留原部署记录，回到隔离环境修复后再试。恢复后重新发现 Manager，分别核实可访问、必需能力、业务路由和目标功能。采集还在进行时记录进度与退避，复查同代恢复情况。

## 发现差异后

1. 以 `GET /api/plugins/instances` 的 `revision`、`version`、`runningVersion`、`runningPackageHash`、初始化和退役状态为运行证据。按实例核对 `GET /api/updates/status` 的 `rows[].pinned`。不带 `webRelease` 的 `GET /api/plugins/modules` 返回原生模块，`rev` 应与运行包一致。用同源的 `hashPluginPackage` 校验目标目录，同版有差异时核实代码、依赖及 Web 实际内容。
2. 按原安装根核对用户 profile、选装列表、固定实例和按发行版保存的选版。自定义 profile 单独核实作用范围。默认先解析受管包，再查内置包和额外来源，显式选择内置来源的包按原合同处理。存在同 ID 同版本异内容时保留旧包。使用支持指定来源的已验证更新计划，或递增受影响插件版本并重验。重复导入或选择同一版本无法证明切换成功。
3. 兼容插件走[独立选包与导入](../../../docs/plugin-source-layout.md#版本与构建)，包含本插件的 Web 资源。按依赖次序更新。已授权升级固定项时，按实例选定目标并保留固定策略。原自动项优先核对声明迁移。每次写入使用最新修订，再查运行包、策略及原接口。自动项出现选版覆盖时，通过更新中心核对该发行版的选择和迁移结果，保留自动策略。返回超时或冲突时查原操作，避免重复写入。旧包仍被选择时记录原因再按原流程处理。
4. 更新主机前，核对所有旧包和固定项在目标环境的解析结果。保留原安装、配置、权限和可用回退。宿主回退与插件选版分别核查。共享设置可能跨代保留。切换失败先恢复服务。Web 资源还需逐一回读本次变更的实际脚本、样式和懒加载资源。
5. 节点沿[签名更新流程](../../../docs/lan-rabi-agent-bootstrap.md#安装与发布)。核对平台、签名、共同包与定向版本，分开升级主机和节点。核实原生任务、终端、串流、录制及文件操作。若节点包含插件资源，按最终节点清单核对选包来源及文件内容。源码与编译产物有差异时，沿实际发包入口重新封包并实测。空闲节点单次提交带当前期望摘要的请求，交给 SDK 排空。排空拒绝时保留现场和原回执。`desired`、`updated` 与选版摘要都不足以证明运行进程已更换。
6. 交付前再次核对远端 SHA、实装输入和本轮回执。通过 Host 状态和动态发现的 `/meta` 交叉核对身份、托盘绑定、`live`、`requiredReady` 和受影响业务。稳定性验收至少跨 60 秒采样三次，最后复核同代进程。处理跨机问题时从原方向访问，检查原业务的实际响应。报告每台主机、插件、节点和未验项，避免把一台的结果套用到其他设备。
