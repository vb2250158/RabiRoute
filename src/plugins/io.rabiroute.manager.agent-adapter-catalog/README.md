简体中文 | <a href="./README_en.md">English</a>

# io.rabiroute.manager.agent-adapter-catalog

`GET /api/agent-adapters/setup?cached=1` 从 `data/cache/agent-end-setup.json` 读取已启用适配器的上次安装结果，仅供预览。常规读取仍做实时检查，成功后原子更新缓存。

WorkBuddy 的 Hook 脚本与当前包不一致时，检查返回 `failed` 和 `script_mismatch`。

内置 Manager 插件。实例 `manager:agent-adapter-catalog` 提供 `manager.agent-adapter-catalog@1`。实现只通过 `@rabiroute/plugin-sdk` 和清单声明的版本化能力访问宿主资源。

插件声明并注册 `GET /api/scan/agents`、`GET /api/scan/agents/dsh` 和 `GET /api/scan/agents/grokBot`。Grok Bot 专用扫描按显式筛选读取当前账号的原生云端会话；不会创建 Bot、任务或替代 Runtime。

全量扫描按顺序提交到 Manager 的共享扫描队列。单个 Agent 失败时，保留其错误并继续扫描其他 Agent。请求取消后停止提交后续扫描。

`GET /api/agent-adapters/setup` 返回当前 Manager 已发布的 Agent 端状态：`{code:0,data:{presenceVersion:1,agents:{[type]:{installed?,hooks,mcp,quota}}}}`。仅同一主机的活动适配器与 `installed: true` 交集可进入端列表。优先接受端自身的安装证据；兼容旧插件时仅检查已知程序入口，不运行 CLI，不从 Route、会话、设置目录或 Hook 状态猜测安装。缺少证据不代表未安装。不扫描会话、不查实际额度、不安装。每项包含 `state`；`unsupported` 表示原适配器没有提供这项只读检查，不等于未安装。检查失败只影响相应适配器或项目。`failed` 可带受限的 `reason`，区分未加载、已停用、加载失败、重复、需授权或清单不可读等情况；不透传底层异常或路径。

适配器可在活动 provider 的 `manifest.capabilities` 声明 `setupInspection: 1`，并提供 `setup.inspect`。此操作接收空对象与取消信号，只读返回已核验的项目（未提供的项目为 `unsupported`）。只有原适配器可读取其固定配置和安装记录所需的最小状态，不返回内容、路径或凭据，不执行已装脚本，不遍历任意路径、不读取会话文件、不查询外部额度。没有近期证据时，已适配的检查可返回 `unchecked`（未探测），不等于未配置。

仅本机直连页面可对已核实存在、声明 `setupInstallation: 1` 且明确返回 `missing` 和 `canInstall: true` 的 MCP 项点击「一键补齐」。内部请求仅接收 `{"kinds":["mcp"]}`。写入前复核原端、授权、客户端与缺项，操作后重新检查；结果不明时不重试。不会远程写入、代批准或重启客户端。

候选阶段只准备本实例的目录服务与隐藏路由注册，不替换当前目录指针、不主动扫描。指针通过正式 publication 与活跃图同时切换；发布失败恢复原服务。退役只停止本实例，路由与服务清理同时开始并等待各自真实结束；重复 stop 共享同一结果，旧实例不会清空新实例指针。

当前生命周期通过可控原生 owner 与真实 Plugin Kernel fixture 验证；统一构建和目标环境运行验收由发布流程完成。扫描、连接和 Hook 操作仍沿原 API 与权限合同。

版本 `1.1.0`：新增原生 Agent generation 目录来源，保留原目录接口。
