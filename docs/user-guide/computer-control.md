<!-- docs-language-switch -->
[English](computer-control_en.md) | 简体中文 | [日本語](computer-control_ja.md)
<!-- /docs-language-switch -->

# 电脑控制

操控记录按当前界面语言显示操作类型。控制方以图标表示 Agent 类型，图标后显示会话名称；长名称单行省略，悬停可查看全名。网页自身的操作显示 WebGUI。Agent 调用设备控制接口时须同时提供 Agent 类型与会话 ID，包括录像状态查询和文件上传；缺少身份时，操作开始前即返回 400。

「详细信息」列显示该条记录可用的截图和录像缩略图。点击缩略图或「查看详情」打开同一窗口。截图和视频预览在上方，操作信息和批次队列在下方。录像可在详情中播放。

RabiLink 主页以卡片展示已授权设备，宽屏每排三张。点击设备卡片会跳到「设备列表」并展开这台设备的设置。

打开 **互联服务 → 设备控制 → 设备列表**。本机、已接入的 RabiPC 主机、轻量电脑节点与已连接手机在同一个列表里显示，行首图标按上报的系统区分 Windows、Mac、Linux、Android 与 iOS；未上报系统的远端显示通用的电脑或手机图标。展开只读取设置与工作状态。离线和读取失败分别显示，读取失败保留最近信息。

完整功能随 0.13.0 和新版 Windows 执行端提供。旧节点继续使用其声明的能力；在线不代表已经更新。按每台电脑展示的能力判断，不根据名称、IP 或空终端列表推断。

设备按最后活跃时间从新到旧排列。尚无活跃时间的设备排在末尾。
打开页面时，本机和直连节点可以先显示，其他电脑读取完成后加入列表。

## 选择功能

每台电脑有总开关。桌面、指定窗口和独立输入设备下的功能可分别开关，缺省开启。终端命令、文件操作和智能体任务单独管理。关闭某项后，原状态查询和清理入口仍可用。旧节点保留已声明的能力，更新对应执行端后才会显示对新能力的支持。

设置即时保存到目标电脑原有配置。页面分别显示保存结果与执行端应用结果；“应用待确认”时查询原工作状态，不重复写设置。

## 从网页远程控制

在在线电脑旁点「远程控制」。画面会自动刷新并适合窗口大小。点击画面后可以操作键鼠。需要在本机处理其他事时，点「暂停键鼠」，远端画面会继续刷新。

用「发送快捷键」发送浏览器可能拦截的组合键。用「输入文字」发送粘贴内容或输入法文字。结束时点「断开连接」。画面中断时输入会暂停，持续中断时可用「重新连接」开启新会话。

电脑须开启前台共享键鼠和画面观察。新版 Windows 执行端支持按住鼠标后边移动边拖动，旧执行端在放开鼠标时执行完整拖拽。

网页保持连接时，多个 Agent 仍可用 `input.perform` 提交共享前台输入。目标电脑按顺序执行键鼠批次。网页用户正在按住按键或拖动时，该批 Agent 输入会让行并返回回执。选择独占输入的 Agent 仍需单独取得控制。

## 输入与观察

| 执行目标 | 操作 | 接口 |
| --- | --- | --- |
| 这台电脑的桌面 | 查窗口和显示器、看画面或等画面变化 | `windows.list`、`displays.list`、`screen.capture`、`screen.wait` |
| 这台电脑的桌面 | 前台共享键鼠和屏幕标注，各自独立 | `input.perform`、`control.*`、`annotation.*` |
| 指定窗口 | 恢复并请求切到前台、尝试后台截图、发送后台键鼠 | `windows.activate`、`screen.capture.background`、`input.background` |
| 独立输入设备 | 单独的 Xbox 兼容手柄，可与真人的键鼠并行 | `input.gamepad`、`input.gamepad.status`、`input.gamepad.close` |

从 `windows.list` 取窗口句柄和 PID。后台输入使用接收窗口客户区的坐标，也可查询同一窗口的子控件并直接投递。最小化时能否收到输入、输出画面，由应用和 Windows 决定。回执 `posted` 表示 Windows 接收了窗口消息，效果可通过重新观察确认。请求切前台返回 `foreground` 或 `denied`。

前台模式按鼠标和键盘分开处理，真人使用不同通道时双方可继续，同一通道发生冲突时真人优先。共享同一个游戏焦点时还要遵循游戏自身的输入分配。手柄需要目标 Windows 已安装 ViGEmBus，双人游戏需要把对应控制器分配给第二位玩家。手柄每批结束回中立，也可以主动断开。

1. Agent 选择目标电脑，读取窗口列表或获取画面。
2. 调用 `control.begin`。
3. 提交移动、点击、滚动、拖拽、Unicode 文字或快捷键的有序批次。画面坐标保留来源帧、目标实例、窗口及像素范围；布局变化需要重新观察。
4. 使用“退出控制”或目标电脑上的退出快捷键。缺省为 **Ctrl+Alt+Esc**；普通 Esc 仍传给应用。默认空闲 120 秒退出，最后 10 秒显示倒计时，可在设置调整。

观察、输入和应用效果分别报告。`captureAfter` 缺省关闭；输入后的截图失败不会把已经注入的输入改写为未执行。取消保留已经执行的前缀，不重放整个批次。关闭预览不等于结束 Agent 的后台工作。

## 屏幕标注

从画面绘制矩形、椭圆、箭头、路径、纯文字或高亮，静态标注默认显示 10 秒，可自定义或保留至清除。标注独立于鼠标键盘控制；清除标注、停止跟踪、退出控制分别执行。

动态标注默认不勾选。启用后显式开始跟踪，使用 CPU KCF 或本地模板匹配；只有这时才加载跟踪库。请求频率与实际频率分别显示，丢失、相似目标、短暂预测和资源降档都有状态，不用预测框冒充识别结果。自动预算先减少预览开销，再调整频率或分析尺寸；受影响工作暂停时保留原因。高级参数从同一设置 schema 提供。

跟踪按明确到期时间、显式停止、已记录的原来源连接断开或设置关闭收尾。普通 HTTP 请求结束不等于业务任务结束；没有持续连接 scope 时使用明确到期或停止。Rabi 计划结束时，只清理由准确任务绑定识别的来源工作；一轮模型回复结束不等于整个任务结束。没有真实任务映射的普通连接不虚构任务身份，可使用明确到期或停止。

## CLI、MCP 与其他 Agent

各入口读取同一运行目录与参数 schema。已有通用 HTTP 工具的宿主可直接使用这些接口，无须安装另一套专用业务工具。

```sh
node apps/rabi-agent/rabi-cli.mjs search "电脑列表" --category devices
node apps/rabi-agent/rabi-cli.mjs describe manager.lan-agent.computers.list --view input
node apps/rabi-agent/rabi-cli.mjs call manager.lan-agent.computers.list --input-json '{}'
node apps/rabi-agent/rabi-cli.mjs describe manager.lan-agent.computer.execute --view input
```

标准 MCP 对应 `rabi_search`、`rabi_describe`、`rabi_call`。先从业务目录取得真实 `instanceId` 和所属主机，再按合同调用；接口搜索结果数量不是电脑数量。

完整远端主机的条目带 `ownerDeviceId`。读取它自己的合同，并使用已有 `manager.rabilink.peer.http.get/post/patch`，把 `deviceId` 设为该 owner、`service` 设为 `manager`、`path` 设为原接口路径；正文和目标参数保持原样。不要把远端 `instanceId` 当成本机目标。界面通过同一原 Peer 入口处理。

控制、输入和标注沿现有 `POST /api/lan-agent/instances/:instanceId/computer` 的 `body.action` 执行。`control.status` 等动作不是另外的 operation ID；原请求编号用于查询已提交的结果，不自动重放输入。设置通过同目标 `GET/PATCH .../computer-settings` 与原 ETag 保存。

[统一接口](../unified-agent-api.md) · [实现设计](../computer-control-design.md)

动态标注的默认内存预算为 512 MiB，覆盖 KCF 组件加载后的正常运行开销；预算统计整个标注执行进程。已保存的自定义预算保持原值，动态跟踪仍默认关闭。
