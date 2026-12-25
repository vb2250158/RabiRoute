# 用量统计

[English](README_en.md)

在 Rabi 侧栏打开「Agent服务」，选择「用量统计」标签。选择日期后，可以筛选电脑、Agent 和模型。每日折线可切换总量、缓存输入、未命中缓存的输入、输出或请求数。点选日期可查看当天的明细并导出 CSV。日期按浏览器时区汇总，一次最多查询 90 天。

采集器读取本机 Codex、DeepSeek Harness、WorkBuddy、CodeBuddy、Claude Code、OpenCode、OpenClaw、Qwen Code、Gemini CLI、Antigravity、Antigravity CLI 和 MiniMax Code 的会话用量。模型字段缺失时显示「模型未记录」。总 Token 等于输入和输出之和，输入已包含缓存命中和独立报告的缓存写入。订阅额度与账单由服务商提供。

Antigravity 桌面版与 IDE 合并显示，CLI 单独显示。采集器按会话和步骤合并两份日志中的同一请求。旧日志未记录用量时，采集覆盖会显示缺口。MiniMax Code 从本机 v2 用量账本按请求 ID 统计，包括子任务。数据目录依次取 `MINIMAX_DATA_DIR`、`MAVIS_DATA_DIR` 或 `~/.minimax`。

Gemini CLI 按会话和消息 ID 合并重复记录。Qwen Code 按助手消息统计主请求，另计可识别的子 Agent 请求。工具提示计入输入，思考计入输出。OpenClaw 将单独上报的缓存读写计入输入。缺少用量字段时不按文字长度估算。

用量页也读取各电脑「模型服务」的调用账本。模型服务按调用 ID 去重，可在「Agent 或服务」中单独筛选。统计采用回执实际报告的 Token，缓存分项缺失时保留总输入并显示缺口。

各完整 Rabi 主机由自身的插件采集，WebGUI 经已配置的 Manager 连接分别查询。离线、未安装采集插件、轻量节点和缺少用量的日志来源会显示采集状态。Agent 会话日志在原主机按天、Agent 和模型汇总，模型服务使用已授权的调用账本读取用量。

打开页面、切回页面、更改日期或点击刷新时，页面先显示各电脑已有的统计，后台核对日志后再更新。切换日期时可以直接查看新日期范围的缓存。近三天的查询在缓存超过一分钟后检查来源，更早的日期在缓存超过六小时后复核。

采集器在本机 SQLite 保存请求计数、文件指纹和读取位置，重启后继续使用。Codex 和 DSH 按所选时区复用每日汇总。Codex、Claude Code、WorkBuddy、CodeBuddy、OpenClaw、Qwen Code、Gemini CLI、Antigravity 和 Antigravity CLI 的普通 JSONL 日志追加内容时，采集器核对文件开头和断点，再读取新增部分。文件被截短、校验不符或上一行尚未写完时，下一次变更会触发整份重读。压缩日志变化后重新解压，未变化的文件沿用已有索引。旧索引缺少更早日期时会补读。

`GET /api/agent-usage/snapshot` 接受含首尾的 `from`、`to`（YYYY-MM-DD）和 IANA `timeZone`，可用 `refresh=1` 请求立即核对来源。默认立即返回当前快照。传 `wait=1` 时，请求等待该日期范围的采集结果。
