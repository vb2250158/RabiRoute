<!-- docs-language-switch -->
<div align="center">
<a href="./README_en.md">English</a> | 简体中文 | <a href="./README_ja.md">日本語</a>
</div>
<!-- /docs-language-switch -->

# RabiRoute 使用手册

在 RabiRoute 网页界面连接消息端、绑定 Agent，并验证消息投递。

> 适用版本：RabiRoute 0.4.x。项目仍在积极开发；界面中的“实验支持”表示已有入口，但外部平台或真机链路仍需按你的环境验收。

## 消息如何送到 Agent

RabiRoute 接收消息，按规则补齐上下文，再交给 Codex 等 Agent。Agent 负责回复、写代码和调用工具。

一条 **消息路由（Route）** 定义消息从哪里来、命中哪些规则、交给哪个 Agent。

- **消息端**决定消息从哪里来，例如 NapCat / QQ、Heartbeat、Webhook 或 RabiLink。
- **角色与规则**决定哪些消息命中，以及交给 Agent 时附带什么说明。
- **Agent 端**配置接收消息的 Agent、工作目录和会话。Codex Desktop 把会话称为「任务」。
- **日志诊断**帮助你判断消息停在了哪一段。

## 第一次使用走哪条路

用 Codex Desktop 的现有任务测试第一次投递，无需登录 QQ。

1. 选择本机角色，或点击左下角「新建角色」。
2. 打开「角色配置 → 消息连接器」。页面提示时，先新增消息路由。
3. 点击「添加 Agent」，选择 Codex，绑定已有任务并核对工作目录。设为「主控 Agent」并保存。
4. 打开「通道检查」，在 Codex 节点点击「投递测试」。在原 Codex 任务中核对同一测试编号。

完整步骤见[跑通第一条 Route](first-route.md)。需要接 QQ 时，再阅读[Route 与消息端](routes-and-adapters.md)。

## 按目标找文档

| 你想完成的事 | 从这里开始 |
| --- | --- |
| 第一次配置并验证投递 | [跑通第一条 Route](first-route.md) |
| 看懂导航、状态和保存提示 | [界面与状态](interface-and-status.md) |
| 区分两台电脑、修复复制过来的实例身份 | [重置实例 ID](instance-identity.md) |
| 接入 QQ、微信、企业微信或飞书 | [通讯与消息入口](routes-and-adapters.md) |
| 查看家庭设备并测试动作 | [智能设备](home-devices.md) |
| 按时间或 Webhook 触发任务 | [Route 与消息端](routes-and-adapters.md) |
| 从其他设备调用目标 PC 的 TTS / ASR | [从远端调用 TTS 与 ASR](speech-api.md) |
| 绑定 Codex 或其他处理端 | [Agent、项目与任务](agents-and-sessions.md) |
| 查看角色保存的技能目录与正文 | [查看角色技能](persona-skills.md) |
| 配置角色、命中规则和定时计划 | [角色与消息规则](personas-and-rules.md) |
| 消息没到、状态异常或需要复盘 | [运行、日志与排障](operations-and-troubleshooting.md) |
| 理解回复权限、草稿和本地数据 | [安全、回传与数据](safety-and-data.md) |
| 查常见问题或准备反馈材料 | [常见问题与获得帮助](faq-and-support.md) |

## 使用手册与开发文档的区别

这套手册只解释“怎么使用”和“怎么判断结果”。页面中只在排障确实需要时提到文件名或技术边界。

如果你要阅读接口，在当前文档页选择“接口参考（开发者）”：目录来自正在运行的服务，可搜索路径、查看请求与响应并下载 OpenAPI。具体用法见[接口参考](../api-reference.md)。扩展适配器与架构资料从[项目文档索引](../README.md)进入。当前能力边界以[当前能力与成熟度](../current-capabilities.md)为准。

## 阅读约定

- 路径、任务名、规则名、token 和日志内容保持原文，不会随界面语言自动翻译。
- “保存配置”会写入本地配置；某些改动还会同步或重启当前 Route。
- “手动触发”会进入真实投递链，不是无副作用预览。
- 外发结果可能是 `sent`、`draft`、`blocked` 或 `failed`；当前没有通用的外部动作 WebGUI 审批中心。计划页保存审批意见后显示“已审批”，确认投递后才显示“分析中”；这不代表全部选项获批，不批准外发，也不自动实施。计划引导不改状态。

## 下一步

继续阅读[跑通第一条 Route](first-route.md)。如果你已经有运行中的 Route，可以直接查看[界面与状态](interface-and-status.md)或[运行、日志与排障](operations-and-troubleshooting.md)。
