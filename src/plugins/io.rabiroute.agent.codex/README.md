简体中文 | [English](./README_en.md)

# Codex

### 0.1.78 从模型服务切换账号

在本机 Windows 的「模型服务」中选择另一个 Codex 账号并确认后，Rabi 会退出 Codex、切换登录并重新打开应用。运行中的任务可能中断。已启用直连的电脑会沿用原启动器。

如果无法确认原窗口和后端已退出，Rabi 会保留原登录。重开失败时，只有确认 Codex 仍处于关闭状态，Rabi 才会恢复原登录并再次启动。结果待确认时，请先检查 Codex 窗口和当前账号。

### 0.1.77 会话图片

WebGUI 和手机可在消息中查看粘贴的截图，点缩略图可放大。开启「查看过程」后，还能看到 Codex 处理时查看的图片。图片取自会话记录，无需保留剪贴板临时文件。

`view=messages` 在分页前将图片提取为 `entries[].images`。带上 `includeProgress=1` 可读取进展图，工具文字不进入进展。用同一会话的 `history?image=<id>` 读取单张图片的 `data.image`。原始历史视图保持不变。

「Agent端列表」的额度统计只显示此电脑当前插件实例最近五分钟内已有的 Codex CLI 额度查询结果。返回有效窗口即表示已接入，剩余为零也一样；空结果或查询异常显示检查失败。没有记录或记录过期显示未探测。打开列表不会查询账号、调用 CLI 或读取会话，端列表不保存账号或额度数值。

本包拥有此 Agent 的配置卡片、扫描、会话操作和投递实现。Manager 与 Gateway 使用同一原生插件 profile；停用后拒绝新工作，已受理操作沿原租约完成，保留原会话与外部执行 owner。能力及成熟度由包内 agent-adapter.json 声明。

Web 入口在 manifest 中直接声明 `entries.web.module: "./web/client.mjs"`。完整 Web 构建生成该文件，将 `activate` 直接导出到本包独立的 `/assets/…` 模块；发布器据此将卡片资源固定到同一 Web 版本。无需额外的 `web.mjs` 转发文件。

配置切换、共享任务依赖和接入要求见 [Agent 接入规范](../../../../docs/agent-adapter-standard-requirements.md)，插件生命周期见 [SDK](../../../contracts/plugin-sdk/README.md)。

Windows 投递先核对已连接管道的进程与登录会话，再查询原聊天的接收客户端。只有已识别的 Desktop 客户端可通过 IPC 接收正文。桌面队列可用时，沿原聊天和工作目录提交；逐条指定的模型、沙盒或附件等选项需要支持它们的通道。

## 0.1.3：投递回执读取

回执查询会继续扫描大工具输出、图片记录和完整用户消息，不再因固定的整行大小上限中断。查询仍核对原任务身份和已接受的用户消息；未完整写入的 JSONL 尾行、取消和读取错误仍按原回执合同报告，不会据此重新发送消息。

## 原生会话与聊天历史

本插件发布 `agent.providers.codex.sessions.list`、`.read` 和 `.history.read`，对应 `/api/agent/providers/codex/sessions`、`/:sessionId` 和 `/:sessionId/history`。会话目录保留 `limit/offset/query` 与 `nextOffset`。历史读取原会话登记的 JSONL 或 Zstandard rollout，原消息和工具事件保留在 `entries[].record`，物理记录序号在 `sequence`。这份来源与 Rabi 投递账本分别检索。

历史默认每页 50 条原始记录和 262144 原事件字节，可通过 `limit/maxBytes` 调整。使用返回的 `nextCursor` 续页；`resumeCursor` 可从同一原文件的已读位置继续查看新增事件。普通 JSONL 从已返回的字节位置继续，压缩归档按文件版本复用内存解压结果。坏行仅占原序号并返回 warning，未写完尾行保留续读位置；单条有效事件超过预算时指出所需字节，不截断原文。`coverage` 说明本页扫描、返回、尾行与完整性，不能把一页当作全部历史。

目录可用 `view=roots` 查询主会话，用 `parentSessionId` 查询原生父子图中的下属工作 Agent，二者分别分页。`previews=1` 返回最后用户输入或最终回复的 `preview/lastMessageTime`，JSONL 倒序异步读取，按文件版本复用有界内存缓存。成员另返回可用的 `parentThreadId/agentNickname/agentRole`。通用任务选择与按完整 ID 读取继续沿原入口执行。

历史读取设置 `view=messages` 时，页大小与字节预算按用户输入和最终回复计数，续页仍保留原生物理记录位置。

### 0.1.75 会话状态

桌面端重启或归档会话后，已知运行的会话可能不再出现在活动查询里。此时按会话和轮次核对原记录，只有读到该轮结束、且没有更晚的运行信号，才将其标为空闲。连接中断或记录暂时不可读时保留原状态。
