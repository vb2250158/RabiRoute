简体中文 | <a href="./README_en.md">English</a>

# io.rabiroute.manager.persona

0.1.176 在消息服务中使用[邮件插件的登录卡片](../io.rabiroute.endpoint.email/README.md)，可选择账号登录或官方授权。

打开端列表时先显示上次结果，后台重新检查。缓存行只供查看。确认本机状态后，可直接安装或更新 Hook、Skill，或配置支持一键安装的 MCP。操作后会重新检查结果。

「Agent 端列表」只列出各电脑确认安装的应用。横线表示插件未提供该项检查。「Agent 能力支持列表」只读取 Rabi 插件模块及其功能声明，不检查设备环境。Hook 和 MCP Apps 标签表示可用功能。列表中的 MCP 检查 Rabi 服务配置，剩余额度与用量记录分开统计。

在 **消息服务 → 消息端配置** 中查看并排的独立账号卡片，横向滚动可查看更多账号，点击「＋」可添加账号。选择 QQ 账号后，可扫码、快速登录或输入密码。登录后显示头像和昵称。微信和 QQ 官方机器人按各自的授权步骤登录。Rabi 在后台管理本机端口和连接。

内置 Manager 插件。实例 `manager:persona` 提供 `manager.persona@1`。实现只通过 `@rabiroute/plugin-sdk` 和清单声明的版本化能力访问宿主资源。

在 **Agent 服务 → Agent 会话** 右上角点击 **Agent 能力支持列表**，可对照各插件声明的功能，包括查看会话列表、查看消息历史、发送消息、查看子 Agent 和用量统计。

打开 **Agent 会话** 时，本机会话按来源陆续显示。其他电脑的目录在后台更新。再次打开时可先看到本机列表预览，最新状态由各会话来源确认。

## 角色 Skill

`GET /api/roles/:roleId/skills`、`/skills/:skillId` 与 `/download` 保留原列表、正文和完整资源包读取。编辑使用 `GET /api/roles/:roleId/skills/:skillId/source`，返回完整 `document`、文件索引和强 ETag。

创建使用 `POST /api/roles/:roleId/skills`，JSON 为 `{id,content,files?}`；`content` 是完整 `SKILL.md`，`files` 是 Skill 内相对路径到 UTF-8 内容的映射。更新使用 `PUT /api/roles/:roleId/skills/:skillId`，支持 `{content?,files?,deleteFiles?}`，未指定的附属资料保持。删除使用相同路径的 `DELETE`，从当前目录移除并在角色状态区保留恢复副本。

写入携带原 `Idempotency-Key`，更新和删除携带编辑源返回的原 `If-Match`。相同请求键与意图回读原结果，冲突返回 409，过期版本返回 412。`GET /api/roles/:roleId/skill-operations/:requestId` 查询原写入回执。全部操作沿原角色目录、连接及角色锁执行。

替换前再次核对原目录移入恢复区后的完整版本。外部修改返回 412 并恢复原内容。替换或恢复未确认时返回 `SKILL_REQUEST_UNCERTAIN` 与原请求编号，保留准备回执和恢复副本供原操作核对。

## 自动化投递模板

添加自动化时选择“通过模板创建”或“手动创建”。预览确认后点“新建”将规则加入列表。在“类型”中选择通知 Agent、运行脚本、默认模板、插件模板或当前角色的自定义模板。模板展开为普通规则，可继续调整触发时间、目标 Agent、忙时策略和正文，执行使用原自动化调度器。

用“另存为自定义模板”复制当前触发类型、投递正文和附加说明。角色配置保存后可在该角色的其他规则中选用。更新或删除模板只影响模板目录。

“每天指定时间”可添加或移除多个时间点，一条规则共用动作和启停开关。输入未补全时保留草稿并阻止保存，时间有效后统一去重排序；[配置 API](../../../docs/role-configuration-api-contracts.md) 使用同一每日时间列表。

个人 Bot 的投递目标可选择 DSH，再选择 DS Bot 和实际 Bot；这不要求配置主角色会话。只有明确保存为该 DS Bot 目标的规则才显示在它的任务列表中，存储角色和 Bot 绑定人格可以不同。原主角色规则保持原目标。目录读取、原配置 revision 与原生投递回执见[DS Bot 自动化目标](../../../docs/role-configuration-api-contracts.md#ds-bot-自动化目标)。

默认包括记忆整理与 Skill 维护、阶段复盘与记忆记录、计划进展核对、消息摘要、运行状态巡检和空白消息投递。记忆整理正文要求先按主题读取记忆和已有 Skill，更新已有方法或创建新 Skill，再保存、回读并汇总结果。

`GET /api/automation/templates?limit=20&query=...&cursor=...` 返回摘要分页，`GET /api/automation/templates/:templateId` 按需返回完整投递 action。插件在原 operation 的 `discovery.automationTemplates` 声明模板，目录按活动快照缓存和刷新，坏条目单独提示。模板投递目标采用原 Agent 目标格式，应用失败保留原规则草稿。

## 消息记录性能

打开消息记录、切换任务及自动更新时，页面直接读取保存的正文摘要、任务名称与原始往来关系。分页沿原索引和游标读取；点击刷新时再查询任务拥有者的最新名称与链接。首次事件连接复用页面已发出的读取，重连仍补读更新。

`chat-history` 与 `chat-history/tasks` 支持 `metadata=recorded`，沿原连接与角色目录核验，只使用账本及已保存投递元数据。省略参数时保留实时名称查询。

在「Agent 能力支持列表」点击增强标签查看用途。省略号打开折叠项，可在同一窗口切换功能。Hook 详情按端列出触发时机、注入内容和自动化设置。

在 **Hook → 触发与注入** 选择阶段，分别查看匹配依据、系统注入或处理的内容，以及用户可设置的选项。展开会话绑定或匹配示例可查看具体做法。点击 **打开 Agent 规则** 进入当前角色的 **自动化 → Agent 规则**，查看该端实际的开关和规则。
