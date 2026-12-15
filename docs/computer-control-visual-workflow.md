<!-- docs-language-switch -->
<div align="center"><a href="./computer-control-visual-workflow_en.md">English</a> | 简体中文</div>
<!-- /docs-language-switch -->

# 电脑视觉操作

通过同一电脑操作合同完成观察、定位、整批输入和结果核对。CLI、MCP 与 Agent 插件共用参数、目标身份和原请求回执。

Host 0.15.0 与 Core 0.1.8 配套提供注册图像响应。Agent SDK／CLI 0.4.4 与 MCP 0.2.4 提供对应的媒体投影及原生批次协议。实际采用版本从运行中的插件、客户端和桌面执行器读取。

## 按控件读 Windows 窗口

从 `windows.list` 取得目标的 `windowId` 和 `pid`，在支持 `windowInspection` 的节点调用 `windows.inspect`。可用 `name` 按名称片段过滤，`role` 按 UI Automation 角色过滤，例如 `ComboBox`。结果包含控件支持的模式，按控件类型提供 `value`、`text`、`selectedName`、`selected` 或 `toggleState`。只读查询沿用观察开关。返回 `truncated: true` 表示结果不完整。游戏等自绘窗口缺少目标控件时，使用窗口截图。

## 观察目标

网页远控优先播放视频。视频尚未出画时，网页从支持的节点请求 JPEG 桌面截图，并显示实际接收的 JPEG 或 PNG 格式。通过 CLI 或 MCP 观察窗口、区域和桌面的截图仍提供无损 PNG。

1. 从当前接口目录找到电脑操作，查询已接入电脑并选择目标实例。
2. 使用 `displays.list` 获取该电脑的显示器 ID、物理区域、工作区、缩放和布局版本。
3. 使用 `screen.capture` 观察所需显示器、区域或窗口。
4. 根据模型实际收到的图像定位，保留结果中的完整 `source`。

| 截图范围 | 参数 |
| --- | --- |
| 虚拟桌面概览 | `scope: "virtual"` |
| 单显示器 | `scope: "display"` 和原 `displayId` |
| 显示器内区域 | `scope: "region"`、原 `displayId` 和 `region: {x, y, width, height}` |
| 窗口 | `scope: "window"`、原 `windowId` 和 `pid` |

区域坐标相对所选显示器，采用物理像素。显式显示器／区域截图默认保留原始像素，可以通过 `maxWidth` 指定输出宽度。原有概览请求保持原默认宽度。选择字段可以放在顶层、`source` 或 `captureSpec` 中，同一字段应保持相同值。`layoutRevision` 可用于核对原显示器布局。

## 角色快捷操作

在 WebGUI 左侧「当前角色」下进入「角色配置」，再打开「快捷操作」标签。列表显示该角色保存的数量，展开可查看步骤、完成条件，并按游戏、应用、设备和标签筛选或修改标签。角色技能在独立的「技能」标签中，点开卡片可阅读 Markdown 正文。

每条动作保存为角色目录中的 `shortcuts/<id>.json`。动作 ID 使用小写字母、数字、连字符或下划线。文件保存版本、更新时间和定义。定义包含标题、步骤、完成条件，可附说明、游戏、应用、设备和自定义标签。设备标签用于发现。执行时从当前设备目录选择目标。

Agent 可用 `GET /api/search?scope=shortcuts&q=<关键词>` 找到动作，再沿返回的详情入口读取。保存前在选定设备上验证步骤和完成条件。通过 `PUT /api/roles/:roleId/shortcuts/:shortcutId` 提交 `{expectedRevision, definition}`，首次填 `new`，修改使用回读的 revision。

复用时先确认应用和当前界面，再按步骤调用设备控制。每批输入使用新的请求 ID，结果未知时按原 ID 查询。动作定义可以跨会话复用。会话帧、运行日志和截图留在各自的运行记录中。

## 图像与坐标

MCP 将有效图像作为图像内容返回，文本回执保存请求身份、来源与结果。DSH 适配器将图像交给官方附件服务，并沿当前模型的图像预览接口处理尺寸。

`source.width`、`source.height`、`frameId` 和 `imageItemId` 对应原缓存图像。宿主缩放预览后，`source.imageView.width` 与 `height` 记录模型实际看到的完整图像尺寸。输入、标注和跟踪会自动将这个图像坐标映射回原缓存和桌面。调用方复用完整来源及图上坐标即可。

下一步依赖界面刷新时，把上一张截图的完整 `source` 交给 `screen.wait`。目标电脑在原范围比较像素，默认等 2.5 秒，最长 5 秒。`changed` 附带新的 `capture`，用它核对变化后再决定下一批。`unchanged` 表示到期仍未观察到变化，`cancelled` 表示观察已停止，`target-changed` 表示窗口位置或范围已变。遇到目标变化或缓存帧失效，重新观察再继续。每个目标同一时间接受一次等待，`busy` 表示已有观察在等。等待期间用户仍可使用鼠标和键盘。

`input.perform` 支持从同一张截图的 `source` 只取 `frameId`、`imageItemId` 和已有的 `imageView`。直接填画面上的坐标，桌面执行器从缓存帧还原窗口、屏幕和缩放，并核对图像身份。加上 `captureAfter: true` 可在同一批次回读原观察范围。旧执行器会报告需要完整 `source`，此时沿原回执确认未注入后使用完整来源。缓存帧失效时重新观察目标。

Windows 节点 0.4.40 的 Agent 短批次会在注入前核对截图时效、布局和随后发生的键鼠输入。前置条件失效时，原回执返回 `COMPUTER_INPUT_SOURCE_STALE`。执行器先释放本批控制，有可用的原观察范围时再附上新图。用原请求 ID 查结果，读新图后为新批次生成请求 ID。应用自行重绘等像素变化可用下文的画面确认流程核对。

下一步依赖输入后的界面刷新时，传 `captureAfter: { "waitMs": 400 }`。批次执行并交还输入后，Rabi 在原截图范围等像素变化，最长等待时间由调用方指定（100–5000 毫秒）。变化时 `capture` 返回新图，未返图时读 `capture.state`。输入和观察分别核对，即使超时也沿用原输入回执。要观察一块更小的区域，先截该区域，再把完整截图来源传给 `captureAfter.source`。省略它时使用完整的顶层 `source`。远端节点通过 `captureAfterWait-v1` 宣告支持。

已能根据当前画面决定的连续动作可放在同一批。下一步要看新画面时，在当前批次使用变化回拍来等实际刷新。应用确实需要规定间隔时，保留相应的 `wait` 动作。共享浏览器控制时，Agent 批次确认释放自身输入后即可回拍，浏览器会话继续使用。

媒体转换出错时，回执保留原业务结果与对应的媒体错误。查询原请求可取得已执行的真实状态。

需要确认一个已知画面时，先在同一设备和范围采一张稳定的预期图。调用 `screen.wait` 传其原 `source` 和 `condition: "matches-reference"`。批量输入后确认时，在 `captureAfter` 里传预期图的 `source`、该条件和 `waitMs`，输入本身仍使用当前画面定位。`matched` 附带命中的图，`not-matched` 表示截至时限未确认。采用精确画面比对，适合稳定状态。Windows 优先选择小区域，Android 手机与独立屏使用当前屏幕范围。动画或动态文字可在回拍后由 Agent 判断。

## 屏幕标注与跟踪

固定位置调用 `annotation.show`。持续跟随调用 `annotation.track.start`，使用新截图的完整 `source` 和目标 `bounds`。两者共用矩形、椭圆、箭头、路径、文字和高亮。跟踪目标省略 `type` 时画矩形。需要箭头随同一个圈移动时，把箭头放进该目标的 `decorations`，在同一张源图上填箭头起点和终点。每层的图形和目标 ID 唯一。

在电脑设置里保存 `annotation.style`。单次调用通过图形的 `style` 按字段覆盖默认值，可填写 `color`、`lineWidth`、`opacity`、`glow`、`outline` 或 `shadow`。效果的不透明度为 0 时关闭该效果。多个 Agent 用各自的颜色和图层。

为圈设置 `animation: { "type": "draw", "durationMs": 600 }`。可选箭头使用 `{ "type": "draw", "delayMs": 600, "durationMs": 250, "holdMs": 350, "fadeOutMs": 300 }`，它会在圈画完后入场并单独淡出。跟踪移动沿用原图形的时间进度。用 `annotation.status` 核对图层，用 `annotation.track.status` 核对跟踪位置与停止原因。

跟踪全屏内的小目标时，可先截取覆盖预期移动范围的显示器区域，用区域截图启动跟踪。暂停时读 `reason`、`effective.reason` 与 `metrics`，可区分到期、来源改变和预算限制。普通截图会排除标注层以避免跟踪读回自己的图形。在显示器上核对实际可见性。

说明卡沿同一图层管理。传 `canvas.document` 与 `canvas.bounds`，需要跟随时另传 `canvas.targetId`。文档结构、更新、关闭和返回状态见[通用桌面画布](assistant-visual-canvas.md)。

## 一次完整输入

发起键鼠控制、后台输入、手柄输入或切换前台时，传入 Agent 类型和会话 ID。CLI 使用 `--agent-type <type> --id <sessionId>`。HTTP 可传 `x-rabiroute-agent-type` 和 `x-rabiroute-session-id` 请求头，或在 JSON 里一起传 `agentType` 和 `id`。缺任一项返回 `COMPUTER_AGENT_IDENTITY_REQUIRED`。两项都有时，查询不到名称仍可执行。

调用 `input.perform` 自动进入或复用操控会话。需要先看画面时，手动调用 `control.begin`。用回执里的 `source` 定位下一批动作。同一台电脑上，每个 Agent 的提示、记录分组和空闲计时都独立。多人同时操作同一桌面时，可共用一份录屏，按时间段查看各自的操作。

默认空闲 60 秒后退出，可在设备操控设置里调整。用户单独退出某个 Agent 后，只有它会暂停自动进入 30 秒，收到“用户退出了你的设备操控”的提示。该 Agent 可显式调用 `control.begin` 手动进入。重新进入会另起一组。

电脑操作完成后，设备端立即采样。普通操作在约 85、220 毫秒复查，移动、滚动、文字输入等快速操作约 48 毫秒复查，有变化时再看约 130 毫秒处的画面。实际间隔取决于取图耗时，见 `capture.samples.atMs`。静止画面只传最新一帧。画面变化时，将最多两张较早的缩略图按时间顺序拼在主图下方，整组仅传一张 JPEG。主图默认等比缩小到 1600 × 1440 以内，小图保留原尺寸。用 `capture.source` 的宽高和坐标操作顶部主图，下方缩略图仅供判断变化。指定 `maxWidth` 可调整主图宽度上限。指定 `captureAfter.waitMs` 时按等待条件回图。

允许观察时，Agent 操作默认附上操作后的画面。无需画面时传 `captureAfter: false`。回图失败不影响已执行的输入。使用原 `requestId` 核对输入结果。支持视频的客户端可以在会话中订阅桌面流，单纯观看不会重置空闲计时。

批次结束时释放本批按键和按钮，保留该 Agent 的操控会话。共用模式允许真人与 Agent 同时使用不同输入设备组，同组争用时批次让位。共用批次结束时维持系统此刻的前台，目标应用仍按自身行为处理点击与焦点。使用窗口截图 `source` 时，按下和滚轮前验证实际命中的窗口。可在 `move` 和 `press` 之间用 `wait.durationMs` 等待窗口处理悬停。窗口目标的键盘和滚轮动作还要求目标处于前台。

在同一应用或游戏中轮流操作时，使用短批次并显式指定 `inputMode: "exclusive"`。批次运行中真人使用鼠标或键盘会触发让位。用回执中的 `controlCleanup.state` 确认控制已结束，再把操作交回。输入已注入和按钮、棋盘或页面实际变化分别核对。

结果中的 `completedActions`、`results`、`releaseState` 和 `returnState` 分别描述已执行前缀、各动作结果、资源释放及归还事实。`returnState.keys`、`cursor`、`foreground` 独立报告。取消、失败、超时和用户接管沿原输入 owner 收尾。

| 设置 | 行为 |
| --- | --- |
| `control.returnCursor` | 控制批次后的光标归还，默认开启 |
| `control.returnForeground` | 控制批次后的前台归还，默认开启 |
| `control.returnForegroundTimeoutMs` | 前台请求后的原生确认预算，默认 120ms，0 表示立即确认 |

用户实际移动鼠标后，执行器保留用户的新位置。用户接管造成的取消与尚未完成的归还分别反映在回执中。

## 操作提示

单独截图时，目标屏幕显示「〈Agent 会话名〉正在看你的屏幕」。完成后按提示时长自动收起，默认 2.5 秒。无法读取会话名时显示可识别的连接来源。截图提示不提供退出控制按钮。控制会话内的附带截图保留已有控制提示和退出入口。

桌面提示条按当前观察屏幕定位。`presentation.barPlacement` 选择顶部或底部居中，文字大小和动效沿当前配置与主题。提示条展示当前区域、观察／操作／归还阶段和停止入口，WebGUI 同步显示活动状态并可展开图像。

操控提示把 Agent 图标和会话名称放在第一行，下面显示控制状态、屏幕和退出快捷键。Agent 类型或会话 ID 无法解析时显示「未知 Agent」和问号。右侧「停止」按钮直接结束当前操作，悬停可查看完整内容。正文和圆角区域允许点击穿透。标准提示条高 46 个逻辑像素，宽 280–400。大字模式高 58 个逻辑像素。

输入与提示绘制独立执行。提示先显示「未知 Agent」和问号，后台查询完成后更新原提示。Qt 冷启动时先用原生提示，控制回执只等待原生执行结果。仍未确认 Qt 绘制时，回执省略 `presentation.visible`。迟到的查询结果只匹配原提示，已退出的控制保持结束。

## 更新与局部失败

原生执行器通过已有能力握手声明显示器／区域截图、整批输入和 `imageView` 支持。原有概览与窗口截图继续沿旧协议。新能力缺失时，对应请求返回具体能力与桌面资源更新提示。

缩放后的定位操作使用接收端实际声明的 `imageView-v1` 格式能力。旧端缺少该格式时，仅该次定位请求返回格式提示，文字、状态查询、取消和清理继续使用。该次未发出不代表原请求从未执行，沿原 `requestId` 查询 `input.status` 核对已有回执。远端 PC 使用目标 PC 自身的操作合同。

旧客户端的逐动作协议继续保持动作之间的焦点，释放其自身按键与按钮。完整批次协议在整个批次结束后执行自动归还。

本版本的 Core 图像声明与 Host 通用响应支持配套采用。独立插件安装按目标 Host 的实际兼容验证决定。插件、媒体或单次输入的局部错误由对应 owner 报告，其他无依赖操作继续使用。

相关入口见[电脑控制设计](computer-control-design.md)、[插件更新](plugin-source-layout.md)和[Agent 接口](rabi-agent-interfaces.md)。
