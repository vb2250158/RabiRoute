简体中文 | [English](./README_en.md)

# Copilot CLI

本机的「一键补齐」仅在客户端和启动入口已核实、用户目录存在且整个 MCP 配置文件不存在时可用。点击后只新增 Rabi 注册，不替换已有文件、不写批准或信任设置。操作后重新检查；如有冲突或检查失败，请在 Copilot CLI 中确认，不要重复提交。

「Agent端列表」的 MCP 列检查 [Copilot CLI 用户级配置](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers)（`COPILOT_HOME` 或 `~/.copilot` 下的 `mcp-config.json`）。仅当 `mcpServers.rabi` 指向当前安装包的 Node 和 `apps/rabi-mcp/knowledge-mcp.mjs` 时显示「已配置」。文件或明确的服务列表中没有该项则显示「未配置」。格式错误、同名冲突或旧路径显示检查失败，HTTP 等不支持核实的传输不当成缺失。检查不运行命令、不请求服务、不改配置。结果不代表项目覆盖、会话启用状态或工具已获批准。

本包拥有此 Agent 的配置卡片、扫描、会话操作和投递实现。Manager 与 Gateway 使用同一原生插件 profile；停用后拒绝新工作，已受理操作沿原租约完成，保留原会话与外部执行 owner。能力及成熟度由包内 agent-adapter.json 声明。

从配置卡片选择本机已发现的 Copilot CLI 会话，保存完整 ID。投递以 `--resume=<完整 ID>` 续接。只有名称的旧配置按工作目录唯一匹配；名称不明确时请刷新并选择目标。清空绑定可以启动新会话。已绑定时请在 `COPILOT_CLI_ARGS` 中省略会话选择参数。 [GitHub Copilot CLI 命令参考](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference)

Web 入口在 manifest 中直接声明 `entries.web.module: "./web/client.mjs"`。完整 Web 构建生成该文件，将 `activate` 直接导出到本包独立的 `/assets/…` 模块；发布器据此将卡片资源固定到同一 Web 版本。无需额外的 `web.mjs` 转发文件。

Windows 的 `.cmd` / `.bat` 启动入口使用固定的英文取件指令；原始消息保存在本次投递原有的私有 UTF-8 提示词文件中，文件路径仅通过该子进程的 `RABIROUTE_COPILOT_PROMPT_FILE` 环境变量传入。Copilot 读取该文件执行原任务；消息中的引号、换行或命令符号不交给 cmd 解释。原生可执行文件继续接收独立参数。`COPILOT_CLI_ARGS`、工作目录和会话配置仍由用户管理；显式省略 `{prompt}` 的自定义参数保留 stdin 模式，脚本入口的 stdin 同样只接收固定取件指令。

配置切换、共享任务依赖和接入要求见 [Agent 接入规范](../../../../docs/agent-adapter-standard-requirements.md)，插件生命周期见 [SDK](../../../contracts/plugin-sdk/README.md)。

Gateway 换版等待旧版 CLI 任务关闭进程和输出管道。超时时，Windows 终止该次投递的进程树，收到原进程关闭回执后再释放旧版租约。退出信号、启动失败和超时不会写入成功回执。
