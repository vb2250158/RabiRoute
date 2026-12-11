# 通用消息端路由（endpoint_message）

[English](message-endpoint-generic-route_en.md)

第三方消息端插件（Telegram、Discord、Slack、钉钉、Matrix、WhatsApp 等）统一走宿主的通用路由类型 `endpoint_message`。本页说明为什么这样设计、宿主改了哪里、插件如何对接，以及怎么验收。

## 为什么需要通用路由类型

在此之前，每接入一个聊天平台都要同时修改宿主的路由枚举：`ForwardRouteKind`、`ForwardLogKind`、`ForwardRecord`，再在 `gatewayConfigModel`、`messageContextScope`、`messageGroupingForward`、`identityContext`、`agentPacket` 等消费点各加一条分支。这条路有三个问题：

1. 平台数量线性放大宿主改动，每个新平台要碰 8 到 12 个宿主文件；
2. 插件不能独立安装，装完还得等宿主发版；
3. 路由枚举与「已安装的插件」脱节，源码里写死的平台比实际安装的多或少都无从判断。

`endpoint_message` 把「哪一类平台」从宿主枚举移到消息记录自身：路由类型只有一个，平台身份由 `record.adapterType` 携带。宿主因此只需要认识一种通用消息端，插件则可以独立增删。

已有的 QQ、企业微信、个人微信、飞书、RabiLink、语音等仍保留各自的原生路由类型，行为不变；把它们迁移过来是独立工作，不与本期混做。

## 宿主改动

| 文件 | 改动 |
| --- | --- |
| `src/history.ts` | 新增 `EndpointMessageRecord`，字段与 `WeComMessageRecord` 对齐，另加 `endpointType`、`senderStableId`、`senderIdentityTrusted`、`attachments` |
| `src/routing/types.ts` | `ForwardRouteKind`、`ForwardLogKind` 增加 `endpoint_message`；`ForwardRecord` 联合加入 `EndpointMessageRecord` |
| `src/shared/gatewayConfigModel.ts` | 未在原生适配器清单里的消息端，默认可路由类型为 `["endpoint_message"]` |
| `src/routing/messageContextScope.ts` | 路由类型映射到 `endpoint` 上下文种类；通用端点的 adapter 即使不在 `RECENT_MESSAGE_ENDPOINTS` 白名单里也接受 |
| `src/messageContextStore.ts` | 新增 `endpoint` 上下文分支，按 `adapterType` 建会话键，群聊与私聊都由记录字段判断 |
| `src/routing/messageGroupingForward.ts` | `endpoint_message` 参与会话分组，优先级 70（与企微、飞书同级） |
| `src/shared/agentCommunicationPolicy.ts` | 归为 `explicit` 通信模式，即用户主动发消息，可以触发回复 |
| `src/routing/conversationSituation.ts` | 会话目标归为 `group`（平台会话） |
| `src/routing/agentPacket.ts` | 提醒标题取 `record.adapterType`，未取到则用「通用消息端提醒」 |
| `src/forwarding.ts` | Agent 包日志 kind 对通用端点归为 `group_mention` |

身份定位沿用现有通用分支：记录里带 `senderIdentityTrusted: true`、`senderStableId`、`identityNamespace` 三个字段，`identityContext.ts` 就会按平台查关系记录，不需要为每个平台改代码。

## 插件对接

插件的 adapter 构造记录后调用：

```ts
import { forwardMessageWithCompletion, recordMessageContextOnly } from "@rabiroute/host-api/forwarding";

await forwardMessageWithCompletion("endpoint_message", record, values);
```

`record` 至少要有：`time`、`rawMessage`、`messageId`、`adapterType`、`conversationId`、`isSelf`，以及用于身份定位的三个字段。完整字段表与逐步模板见 `.tmp/endpoint-scaffold/SPEC.md`（脚手架合同）和 `skills/create-rabiroute-message-adapter/SKILL.md`。

平台原生字段放进 `values`，键名统一 `<id><Field>`，例如 `telegramChatId`。

## 验收

| 层 | 依据 |
| --- | --- |
| 类型 | `npx tsc -p tsconfig.json --noEmit` 通过 |
| 路由 | `node --import ./scripts/test-manager-runtime-env.mjs --import tsx --test "src/routing/*.test.ts"` 通过 |
| 单包 | `npm run plugin:build -- --package io.rabiroute.endpoint.<id> --output-directory <候选目录>` 产出运行时 |
| 装配 | `plugins/profiles/desktop.json` 登记后，Route 页面消息端目录出现该卡片 |
| 真实链路 | 配好凭据后看传输连接、平台鉴权、入站路由、同实例回复与主动发送各自的真实状态 |

构建通过、卡片出现、单测通过都不等于真实平台验收。没有凭据时按 `experimental` 标注，不要写成 `verified`。

## 维护约定

- 新平台**不再**扩展宿主的 `ForwardRouteKind`。确实需要平台专属行为时，用 `record.adapterType` 在插件内部区分。
- 通用端点的 `adapterType` 必须与插件 `rabi.plugin.json` 的 `provides` 中 `endpoint.<id>@1` 的 `<id>` 一致，否则不会进入端点的依赖检查与卡片目录。
- 宿主的 `RECENT_MESSAGE_ENDPOINTS` 是历史白名单，只影响「最近消息」筛选，不阻断通用端点的路由与分组。
