[English](README_en.md)

# 本机个人号私信桥接

把本人在抖音、小红书官方客户端选中的文字送入 Rabi 消息端。Rabi 的回复进入本机队列，由本人核对会话后在官方客户端发送和确认。网页看不到个人私信时，可以在官方 App 或客户端打开同一账号，再手动复制。

## 启动

需要 Node.js 24。从 RabiRoute 仓库打开 PowerShell，首次为桥接和操作面板各生成一枚令牌，之后沿用本机的这两枚值：

```powershell
$env:RABIROUTE_PERSONAL_SOCIAL_BRIDGE_TOKEN = node -p "require('node:crypto').randomBytes(32).toString('base64url')"
$env:RABIROUTE_PERSONAL_SOCIAL_OPERATOR_TOKEN = node -p "require('node:crypto').randomBytes(32).toString('base64url')"
node tools/personal-social-bridge/bridge.mjs
```

打开输出的 [本机面板](http://127.0.0.1:43283/)，填写操作员令牌。把桥接令牌通过你的本机私有配置交给启动对应 Rabi Gateway 的环境，例如抖音用 `RABIROUTE_PERSONAL_DOUYIN_MYNAME_TOKEN`、小红书用 `RABIROUTE_PERSONAL_XIAOHONGSHU_MYNAME_TOKEN`。这两个变量可共享同一桥接令牌。消息端设置填写端口 `43283`、引用名 `MYNAME` 和自己选定的稳定账号标识。面板使用同一个账号标识。操作员令牌只在面板输入。

桥接只监听 `127.0.0.1`。私信和回执保存在当前用户的 `%LOCALAPPDATA%/RabiRoute/personal-social-bridge/bridge.sqlite`。可用 `RABIROUTE_PERSONAL_SOCIAL_BRIDGE_STATE_DIR` 指定本机私有目录，`RABIROUTE_PERSONAL_SOCIAL_BRIDGE_PORT` 指定端口。

## 导入和确认

1. 在官方客户端打开本人账号和目标会话。在本机面板选平台并填账号标识。同一个会话及发送人请一直使用各自的稳定标识。
2. 把明确选中的一条私信粘贴到面板，核对账号、会话和内容后点「导入给 Rabi」。有可见的原平台消息 ID 时可以填写，用于防止重复导入。
3. 在面板点「刷新」并核对待处理回复。复制文字，在正确的官方会话里由自己发送。
4. 官方会话中看见已发送回复后，在桥接选择「确认在官方会话看到」。有可见原平台消息 ID 时填写，Rabi 可确认送达。没有 ID 时，原回执保存人工观察和待确认状态。同一个投递 ID 始终对应原队列条目。已核明确实没发时可登记「确认未发送」。

### 网页旁的快捷选取

Edge 或 Chrome 的扩展管理页打开开发人员模式，加载 `tools/personal-social-bridge/extension`。启动默认端口的桥接，在抖音或小红书官方网页选择单条私信文字，右键「将选中的私信交给 Rabi」。插件打开本机面板并填入文字，显示选取来源，等待本人核对后提交。传递记录只在浏览器会话内短时持有。扩展向本机面板填正文，复制回复和在官方网页提交由本人操作。

[抖音官网](https://www.douyin.com/) · [抖音聊天客户端](https://imdesktop.douyin.com/) · [小红书官网](https://www.xiaohongshu.com/explore)

## 本机接口

| 方法 | 路径 | 行为 |
| --- | --- | --- |
| GET | `/v1/inbox?platform=&accountId=&cursor=` | 最多 50 条，原样沿用返回的 `nextCursor`。选取或导入时间为 UTC 毫秒。 |
| POST | `/v1/reply` | 按 `deliveryId` 记录一次，待人工发送返回 HTTP 202。 |
| GET | `/v1/reply?platform=&accountId=&conversationId=&deliveryId=` | 读取原回执。 |

平台标识为 `douyin-personal`、`xiaohongshu-personal`。运行接口使用 `Authorization: Bearer <桥接令牌>`，操作面板使用独立令牌。平台网站或客户端的登录凭据留在官方客户端。用 `node --test tools/personal-social-bridge/bridge.test.mjs tools/personal-social-bridge/extension/selection.test.mjs` 跑本机夹具。
