简体中文 | <a href="./README_en.md">English</a>

# io.rabiroute.manager.desktop

内置 Manager 插件，通过 `host.manager.desktop@2` 复用桌面设置与配置文件拥有者，提供 `manager.desktop@1`。原设置区、快捷键、系统命令和托盘菜单继续以插件贡献注册。

`createDesktopControlOperations` 注册以下公共操作。

| 操作 ID | HTTP 入口 | 结果 |
| --- | --- | --- |
| `manager.desktop.theme-packages.startup` | `GET /api/desktop/theme-packages/startup` | 读取本机设置、主题默认值和修订值。 |
| `manager.desktop.theme-packages.customize` | `PUT /api/desktop/theme-packages/startup` | 提交 `previous` 修订值和 `personal`。将 `personal` 设为 `null` 恢复跟随主题。 |
| `manager.desktop.theme-packages.read` | `GET /api/desktop/theme-packages` | 列出已安装版本。按 sha256 或 resource 读取校验后的正文。 |
| `manager.desktop.theme-packages.install` | `PUT /api/desktop/theme-packages` | 校验并保存一个版本，保留当前主题。 |
| `manager.desktop.theme-packages.apply` | `POST /api/desktop/theme-packages/apply` | 核对上次选中项和配色后更新共享设置，发布设置变更事件。 |
| `manager.desktop.theme-packages.remove` | `DELETE /api/desktop/theme-packages?sha256=…` | 移除一个未使用的版本。 |
| `manager.desktop.settings.read` | `GET /api/desktop/settings` | 原设置与是否存在明确的自启配置 |
| `manager.desktop.settings.patch` | `PATCH /api/desktop/settings` | 合并、归一化并保存设置 |
| `manager.desktop.settings.put` | `PUT /api/desktop/settings` | 保留与 PATCH 相同的原合并语义 |
| `manager.desktop.config.open` | `POST /open-config-file` | 准备管理的配置文件或目录，再调用原本机打开器 |
| `manager.desktop.agent-overlay.read/write` | `GET/PUT /api/desktop/agent-overlay` | 显示开关、已完成任务保留秒数与点击行为。clickAction 可选 open（默认）或 compose。 |
| `manager.desktop.agent-completion.read/write` | `GET/PUT /api/desktop/agent-completion` | 任务完成通知默认开启，显示电脑名和任务名。clickAction 可选 open（默认跳转原会话）或 compose（打开预选目标的投递输入框）。 |
| `manager.desktop.agent-delivery.read/write` | `GET/PUT /api/desktop/agent-delivery` | Agent 间投递通知默认开启。用 enabled 单独开关，在小组件编辑器设置隐私和正文停留时间。 |
| `manager.desktop.agent-questions.read/write` | `GET/PUT /api/desktop/agent-questions` | 桌面待答开关，默认开启。关闭只隐藏桌面提醒，不改变原题。 |

设置写入只对 `screenshot` 做嵌套合并，其他字段遵循原浅合并与共享归一化。保存经过原原子文件入口和变更审计，随后发布 `desktop_settings_changed` 的 `webTheme`。写入结果保留 `autostartConfigured=true`；它表示配置已保存，不能单独证明操作系统自启或桌面界面已应用。只读模式在读取写入 body 前拒绝设置修改。接口保留原宽松 JSON、空 body `{}`、任意 Content-Type 与无应用字节上限的行为。

打开配置使用 query 的 `type`、`gatewayId`、`roleId`，重复参数取首值，缺失为 `null`，body 被忽略。支持 manager、role/persona、role-folder、role-message-config、xiaomi-recordings/xiaomi-media/camera-clips、routes 和 route-folder。角色及路由选择继续使用原清理规则与文件事务；操作可能创建或写入配置。HTTP 成功只证明准备流程及原打开器调用返回，不证明应用窗口可见。原生事务错误保留 HTTP 状态和稳定错误码。

已鉴权远端遵循相同公共合同、现有用户明确禁用项与原对象规则，不增加本机来源要求。操作没有请求级幂等键；异常或断开后先回读原设置或文件，不能假定未执行并自动重放。插件退役停止接入并等待已开始的文件准备与打开器调用收尾，不关闭用户应用。

## 桌面小组件

在「设置 → 桌面小组件」打开「Agent 间投递」。本机角色记录新投递并确认接收后，桌面依次显示发送方、正文和接收方。点击通知可打开已匹配的接收会话。[查看动效、隐私和范围](../../../desktop/tray-task-window/WIDGETS.md#agent-间投递)。

打开「设置 → 桌面小组件」，点击左侧的「Agent 动态」定位到同页设置。点击任务默认打开原会话。选择「打开投递输入框」即可直接向该会话继续提问。Agent 动态和任务完成通知的点击行为分别保存，互不影响。原位置、尺寸和任务记录保留在本机。

新增小组件时选定唯一且稳定的 ID。在 `createDesktopControlOperations` 注册设置读写操作，在 `manager.mjs` 和 `web/contributions.ts` 注册对应的 Web 设置区。使用 `desktop-widgets` 插槽、`global.settings.sections` 位置以及一致的 schema 和操作 ID。渲染器根节点用 `data-settings-anchor` 标明组件 ID，并提供 `data-label`、`data-icon`。页面根据已挂载的设置区生成导航。

在托盘的 `desktop_widgets.py` 中向 `BUILTIN_WIDGETS` 注册受信任的 Qt 工厂。桌面插件生效时，托盘每秒检查一次 `data/desktop/<id>.disabled`。获取每项资源后，立即向传入的 ExitStack 登记清理动作。禁用、卸载和退出时逆序释放。单个组件启动失败会清理自身，重新开关可重试。新增原生工厂需要同步更新托盘。

任务浮窗、提问和完成通知分别按请求顺序异步读写本机偏好。保存一个控件时，其他控件仍可读取自己的设置。
