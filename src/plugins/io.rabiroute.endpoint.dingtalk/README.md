# 钉钉消息端（RabiRoute）

[English](README_en.md) | 简体中文

把钉钉接进 RabiRoute：通过 Stream 模式长连接接收钉钉机器人的单聊与群聊消息，交给路由找人处理；需要时再把回复发回钉钉。

成熟度：`experimental`。协议已按钉钉公开接口实现，但本批交付没有用真实企业凭据做过联网收发验收。

## 配置字段

在「设置 → 消息端 → 钉钉」卡片里填写，保存在 Route 定义中：

| 字段 | 用途 | 必填 |
| --- | --- | --- |
| `dingtalkClientId` | 钉钉企业内部应用的 AppKey | 收消息必填 |
| `dingtalkClientSecret` | 同上应用的 AppSecret | 收消息必填 |
| `dingtalkRobotCode` | 机器人 Code，单聊接口外发用 | 机器人外发必填 |
| `dingtalkWebhookUrl` | 群自定义机器人 Webhook 完整地址 | 可选 |
| `dingtalkApiBaseUrl` | 开放接口地址，留空用 `https://api.dingtalk.com` | 可选 |

收消息靠 AppKey/AppSecret 打开 Stream 连接；外发优先用群会话 Webhook，没配才走机器人单聊接口。

## 入站

1. `POST {dingtalkApiBaseUrl}/v1.0/gateway/connections/open`，请求头带 `clientId`/`clientSecret`，订阅 `CALLBACK` 话题 `/v1.0/im/bot/messages/get`，取回 `{ endpoint, ticket }`。
2. 连 `{endpoint}?ticket={encodeURIComponent(ticket)}`。钉钉的 WebSocket 握手需要自定义请求头，Node 全局 `WebSocket` 不支持设置握手头，因此这里用仓库已有的 `ws`。
3. 帧处理：
   - `SYSTEM` + `topic=ping` → 回 `{code:200, headers:{messageId, topic:"ping"}, message:"OK", data:"{}"}`；
   - `CALLBACK` → 处理业务后回 `{code:200, headers:{messageId, contentType:"application/json"}, message:"OK", data:"{}"}`；
   - `SYSTEM` + `topic=disconnect` → 不回归执，按重连处理。
   - `headers.messageId` 必须原样回显，否则服务端认为回执无效。

回执时机：同一帧的同步处理（去重、取字段、写日志、状态回写、派发开始）完成后立刻回执，Agent 投递在后台继续。这样 Agent 慢的时候不会被平台重推；代价是投递尚未完成就确认，进程崩溃会丢这一条。

消息归一：

- `text` → `data.text.content`
- `richText` → 拼接 `data.content.richText[].text`，纯图片片段给 `[image]`
- `picture`/`file`/`audio`/`video` → `[image]`/`[file]`/`[voice]`/`[video]` 占位
- 其它类型 → 空正文，记录为 `[<msgtype>]`

会话键：`conversationType === "2"`（群）用 `group:<conversationId>`；`"1"`（单聊）用 `dm:<senderStaffId>`，缺 staffId 时回退 `senderId`。

身份：`senderStableId = senderStaffId || senderId`，`identityNamespace = bot:<dingtalkClientId>`，`senderIdentityTrusted = true`，`senderName = senderNick`。

防回环：发送方就是机器人自身标识（`dingtalkClientId`、`dingtalkRobotCode` 或帧里的 `chatbotUserId`）时 `isSelf: true`。钉钉会把接收方机器人的 `robotCode` 放进每一帧回调，所以「robotCode 相同」只在完全没有人类发送方字段时才当作回显，否则真实用户消息会被全部丢弃。

去重：按 `data.msgId`，内存 Map 上限 500 条，超出淘汰最早的一条。

## 外发

配置了 `dingtalkWebhookUrl`：

```
POST <webhookUrl>
{"msgtype":"text","text":{"content":"..."}}
```

未配置时走机器人单聊批量发送：

1. `POST /v1.0/oauth2/accessToken`，体 `{ appKey, appSecret }` 换 `accessToken`，缓存到过期前 5 分钟；
2. `POST /v1.0/robot/oToMessages/batchSend`，头 `x-acs-dingtalk-access-token`，体
   `{ robotCode, userIds:[userId], msgKey:"sampleText", msgParam: JSON.stringify({ content }) }`。

`msgParam` 是 JSON **字符串**，钉钉会二次解析。返回 `invalidStaffIdList` 非空时按失败处理，不静默丢消息。

群自定义机器人只回 `{"errcode":0,"errmsg":"ok"}`，没有平台消息 ID；机器人接口通常回 `processQueryKey`。缺 ID 时本端生成 `dingtalk-webhook-*` / `dingtalk-robot-*` 本地投递 ID，保证回执链路有可引用标识（不是平台可回查的 ID）。

## Agent 主动发送（sendVariants）

egress 服务声明了 `sendVariants: [egress.dingtalkTextVariant]`，因此 Agent 可以主动往钉钉发消息、也可以回复钉钉：

- `payload.type`：`dingtalk.text`
- `operation`：`sendDingtalkTextVariant`（与 egress 导出同名）
- 参数：`target`（`private` / `group`）、`conversationId`（必填）、`userId`（可选）
- 数据：`text`（必填）

`readText` 返回完整待发文本供宿主做长度与风格校验。发送路径复用外发规则：配置了 `dingtalkWebhookUrl` 就直发群 Webhook；否则用 `dingtalkRobotCode` + `params.userId` 走 `oToMessages/batchSend`。缺 `conversationId` / `text`、或发送结果没有 `messageId` 时抛明确错误，不静默成功。

## 运行状态

状态写在 `<dataDir>/gateway-status.json`，同时写 `messageAdapters.dingtalk` 与顶层 `dingtalk`：

- `starting`：开始建立 Stream 连接
- `ready` + `connected` + `authenticated`：握手成功、ticket 生效
- `error`：凭据缺失或连接失败，`lastError` 带原因
- `disabled`：端点已停止

端点日志写在 `<dataDir>/dingtalk-adapter.log.jsonl`。日志里不写 AppSecret、ticket 与 accessToken。

## 已知限制

- 未用真实企业凭据做过端到端收发验收，因此不是 `verified`。
- 宿主 `src/config.ts` 只登记内置端点的字段，本插件字段由 `route-config.json` 声明并在运行时投影；`GatewayDefinition` 类型里还没有这五个字段，卡片与适配器都按字符串键读写。集成时把它们补进宿主类型即可去掉这个绕行。
- 宿主 `src/outbox.ts` 的回复分发只绑定内置消息端；本端已通过 `sendVariants` 声明 Agent 主动发送能力（`dingtalk.text`），但把它接进自动回复的路由策略仍由宿主负责。
- 群聊回复目前只能经过 `dingtalkWebhookUrl` 发到群；机器人单聊接口按 `userId` 投递，需要调用方给出接收人。

## 目录

```
rabi.plugin.json / package.json / route-config.json
runtime.build.json / egress-runtime.build.json
gateway.mjs / manager.mjs
src/dingtalk.ts              协议：解析、帧回执、外发、sendVariants 定义、错误归一
src/dingtalkEndpoint.ts      端点配置读取（入站与出站同源）
src/dingtalkVariant.ts       Agent 主动发送操作装配
src/dingtalk.test.ts         node:test 单测（不联网）
src/adapters/dingtalkAdapter.ts  MessageAdapter 实现
web/entry.ts / web/translations.ts / web/messageEndpoints/DingTalkEndpointCard.vue
```

## 自检

```
npx --no-install tsx --test src/plugins/io.rabiroute.endpoint.dingtalk/src/dingtalk.test.ts
```
