# 第三方消息端插件骨架

适用于 Telegram、Discord、Slack、钉钉、Teams、Google Chat、Matrix、Mattermost、Zulip、WhatsApp、LINE、Signal、IRC、邮件、短信这类聊天平台。它们共用宿主通用路由类型 `endpoint_message`，平台差异只在自己的包内。

## 文件清单

`src/plugins/io.rabiroute.endpoint.<id>/` 至少包含：

```
rabi.plugin.json          # 能力声明，provides endpoint.<id>@1 与 endpoint.<id>.egress@1
package.json              # 版本 0.1.1 起，rabi.webSource 指向 web/entry.ts
gateway.mjs               # 注册 endpoint 与 egress（含 sendVariants）
manager.mjs               # 扫描声明 + 消息端目录卡片贡献
route-config.json         # Route 字段声明，字段名统一 <id><PascalField>
runtime.build.json        # 指向 adapters/<id>Adapter.ts，factory 名 create<Name>Adapter
egress-runtime.build.json # 导出 send<Name>Message、dispose<Name>Clients、<id>TextVariant、send<Name>TextVariant
README.md / README_en.md
src/<id>.ts               # 平台协议：解析、发送、错误归一（纯函数优先）
src/<id>.test.ts          # node:test，禁止联网
src/adapters/<id>Adapter.ts
web/entry.ts
web/translations.ts
web/messageEndpoints/<Name>EndpointCard.vue
```

不新增 npm 依赖。只用 Node 内置 `fetch`、`WebSocket`、`node:http`、`node:https`、`node:net`、`node:tls`、`node:crypto`；确实需要自定义 WebSocket 握手头时才用仓库已安装的 `ws`。

## 路由契约

adapter 构造记录后调用：

```ts
import { forwardMessageWithCompletion, recordMessageContextOnly } from "@rabiroute/host-api/forwarding";

await forwardMessageWithCompletion("endpoint_message", record, values);
```

`EndpointMessageRecord` 必填：`time`、`rawMessage`、`messageId`、`adapterType`、`conversationId`、`isSelf`。身份定位再加 `senderIdentityTrusted: true`、`senderStableId`、`identityNamespace`。

可选：`endpointType`、`instanceId`、`chatId`、`groupId`、`userId`、`senderId`、`senderName`、`messageType`、`repliedMessageId`、`segments`、`attachments`、`botUserId`、`raw`。

平台原生值放 `values`，键名 `<id><Field>`，例如 `telegramChatId`。

`adapterType` 必须与 manifest `provides` 里的 `<id>` 一致，否则依赖检查与卡片目录看不到它。

## Agent 主动发送

宿主 `listAgentSendVariants` 只扫描各端点 egress 服务的 `sendVariants`。**没有声明 sendVariants 的端点，Agent 能收不能回。**

新增 `src/<id>Variant.ts`：

```ts
export const <id>TextVariant: MessageEndpointSendVariant = Object.freeze({
  type: "<id>.text",
  contractVersion: 1,
  description: "向指定<中文名>会话发送纯文本。",
  operation: "send<Name>TextVariant",
  paramsSchema: { type: "object", additionalProperties: false, required: ["target", "conversationId"], properties: {
    target: { enum: ["private", "group"] }, conversationId: { type: "string", pattern: "\\S" } } },
  dataSchema: { type: "object", additionalProperties: false, required: ["text"], properties: {
    text: { type: "string", pattern: "\\S" } } },
  readText: data => String(data.text ?? "")
});
```

要求：

- 端点配置从 `config` 读，与 adapter 的 `start()` 同一来源，不建第二套读取路径。
- `readText` 必须是纯函数，返回完整待发文本。
- `gateway.mjs` 和 `manager.mjs` 都要 `sendVariants: [egress.<id>TextVariant]`。
- 平台不返回消息 ID 时（如 LINE push、IRC），生成带平台前缀的本地 ID 并在 README 写明它不可回查。

## 状态回写

写 `<dataDir>/gateway-status.json`：

```json
{ "messageAdapters": { "<id>": { "type": "<id>", "status": "running|ready|error|disabled",
  "connected": true, "authenticated": false, "lastError": "", "message": "中文状态",
  "lastMessageAt": "ISO", "messageCount": 3, "updatedAt": "ISO" } } }
```

同时写顶层同名字段 `<id>` 兼容旧读取方。语义：`starting` → 连上传输 `connected` → 完成鉴权 `authenticated` + `ready` → 停止 `disabled`；凭据错误 `error`。

**凭据缺失不得抛异常**：写 `status: "error"` + 中文 `message` + `lastError`，返回空 dispose。

## 生命周期要点

- 建连前登记 `startup?.onFailure(dispose)`。
- `active` 标志防停止后继续写状态或重连。
- 在途投递进 `pending` 集合，dispose 时排空。
- dispose 幂等。
- 按平台事件 ID 去重，内存 Map 设上限（如 500）淘汰最旧。
- 自身消息 `isSelf` 走 `recordMessageContextOnly` 只留证据，不唤醒 Agent。

## 目录分组

`catalog.group` 三选一：`chat`（聊天平台，order 10）、`workspace`（团队协作，order 15）、`devices`（设备与自定义接入，order 20）。`catalog.order` 在组内递增。

## 验收

| 层 | 依据 |
| --- | --- |
| 单测 | `npx --no-install tsx --test src/plugins/io.rabiroute.endpoint.<id>/src/<id>.test.ts` |
| 单包 | `npm run plugin:build -- --package io.rabiroute.endpoint.<id> --output-directory <候选目录>` |
| 装配 | 登记 `plugins/profiles/desktop.json` 后全量 `build-plugin-packages.mjs`，产物出现在 `dist/plugins/packages/` |
| Web | `npm run webgui:build -- --finalize-plugin-build` 产出 `web/client.mjs` |
| 真实链路 | 传输连接、平台鉴权、入站路由、同实例回复、主动发送分别核对 |

构建通过、卡片出现、单测通过都不等于平台验收。没有真实凭据时 `maturity` 写 `experimental`，不要写 `verified`。

## 已知边界

- `src/outbox.ts` 的来源回复分支目前只识别内建消息端（wecom、feishu，其余回落 napcat）。通用端点的主动发送走 `sendVariants` 可用，自动回复来源消息还需要接线。
- 加密房间（Matrix）、STARTTLS（SMTP 587）、完整 OIDC/JWT 验签（Teams、Google Chat 回调）当前未实现，相应端点在 README 与 `scan()` 里标注。
