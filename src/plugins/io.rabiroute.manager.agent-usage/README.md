# 用量统计

[English](README_en.md)

在 Rabi 侧栏打开「用量统计」。选择日期后，可以筛选电脑、Agent 和模型。每日折线可切换总量、缓存输入、未命中缓存的输入、输出或请求数。点选日期可查看当天的明细并导出 CSV。日期按浏览器时区汇总，一次最多查询 90 天。

采集器读取本机 Codex、DeepSeek Harness、WorkBuddy、CodeBuddy、Claude Code 和 OpenCode 的会话用量。Model 字段缺失时显示「模型未记录」。总 Token 等于输入和输出之和，输入已包含缓存命中和独立报告的缓存写入。订阅额度与账单由服务商提供。

用量页也读取各电脑「模型服务」的调用账本。模型服务按调用 ID 去重，可在「Agent 或服务」中单独筛选。统计采用回执实际报告的 Token，缓存分项缺失时保留总输入并显示缺口。

各完整 Rabi 主机由自身的插件采集，WebGUI 经已配置的 Manager 连接分别查询。离线、未安装采集插件、轻量节点和缺少用量的日志来源会显示采集状态。Agent 会话日志在原主机按天、Agent 和模型汇总，模型服务使用已授权的调用账本读取用量。

`GET /api/agent-usage/snapshot` 接受含首尾的 `from`、`to`（YYYY-MM-DD）和 IANA `timeZone`。接口返回当前 Manager 所在电脑的用量与来源状态。首次请求可能返回 `collecting`。当前进程缓存已解析的记录，刷新仅重读发生变化或需要补读的文件。
