<!-- docs-language-switch -->
<div align="center">
<a href="./README_en.md">English</a> | 简体中文
</div>
<!-- /docs-language-switch -->

# RabiRoute Desktop

[桌面小组件 UI 规范与待答操作](WIDGETS.md)

## Agent 置顶悬浮窗

新会话从顶部滑入，原有卡片向下让位。会话移除时，卡片淡出，下方卡片向上补位。向下滚动查看其他会话时，新会话加入会保留当前阅读位置。

在「设置 → 桌面小组件 → Agent 动态」打开或关闭悬浮窗，默认开启。点击波形展开，拖动顶部换位置，滚轮浏览更多会话。拖动右下角的两道斜线可调整宽度和最多显示的行数。浮窗会记住设置，会话较少时自动收短。设备名称和 Agent 图标标明来源。转圈表示运行中，暂停表示等待输入。悬停在状态图标上查看原因和最近读取时间。目录有变化时，悬浮窗会收到通知并读取本机缓存。任务状态未同步时保留上次记录，底部显示受影响的任务数。悬停在设备数上，可查看具体原因和全部来源的同步情况。无关的离线来源不会触发常驻提示。设备提供完整运行名单后，已归档或不再运行且没有完成信号的条目会从浮窗移除，不会显示完成动画。

浮窗只记录开启期间观察到的会话。会话回到空闲时显示勾号，卡片底部的细线随剩余时间从右向左缩短，默认 180 秒（3 分钟）后淡出。在「设置 → 桌面小组件 → Agent 动态 → 完成后保留时间」输入秒数，按回车或移开焦点保存。设为 0 时隐藏倒计时线，保留记录到手动清除。重启不会重置计时，同一会话再次运行时会取消计时并复用原行。橡皮擦只清除已完成的显示记录，保留聊天和正在运行的会话。标题、来源、状态、位置和尺寸设置保存在本机 `data/desktop/agent-overlay.json`。

首次框选截图后，按 Ctrl+Enter 打开「投递至 Agent」。投递窗已有草稿时，再次框选后按 Enter 追加截图。点击右下角的发送箭头或在输入区按 Ctrl+Enter 发送当前消息，按 Enter 换行。

投递在后台继续时，窗口会暂时收起，系统通知会告知结果。投递失败会重新打开草稿，保留文字、附件和投递对象。新建 Codex 会话时，首条消息得到接收回执后才会显示投递成功。

如果 Codex Desktop 暂时不可连接，已排队的消息会显示队列状态和原因。「核对原投递」读取同一次操作的回执。

「投递至 Agent」是无边框的消息输入窗口。截图以方形缩略图显示，发送时使用原图。把本机文件拖入窗口即可添加附件，普通文件显示文件名。点击左下角选择对象。点旁边的「＋」或再次用截图快捷键，框选后按 Enter 将新截图加入草稿。点附件上的关闭按钮可移除附件。底栏提供语音输入，右上角的「×」可关闭窗口。直接投递给本机 Agent 时，普通文件通过本地路径供会话读取。

发送截图时，在“投递至”选择角色或支持图片的本机 Agent，再选择具体对话。角色目标显示角色名与角色头像，不带航线名，也不使用通用文件夹图标；头像读不到时用角色名首字占位。对话支持搜索和加载更多，上次选择会保存，失效时要求重新选择。选择 Agent 端时会话列表第一项是“新建会话”，点选后列表右侧出现该端的项目目录，选定项目即在该项目里新建会话并把截图作为首条消息发出。窗口沿用 RabiRoute 品牌图标。Codex、DSH 接收原生图片输入；WorkBuddy 通过官方网关传入本地附件引用，由同一任务的 Read 工具读取。截图不自动转移到另一台电脑。投递结果不确定时，只能“核对原投递”，不自动重发；新建会话尚无会话 ID 时只提示核对原投递。

会话和项目列表显示名称。鼠标悬停在一项上可查看完整工作目录。打开项目栏后，可用同一个搜索框按项目名或路径筛选。项目栏先显示当前 Agent 最近会话中的工作目录，再补充该 Agent 的目录。目录扫描期间，可直接点选已出现的目录。

“语音输入”默认关闭，开关状态会保存。打开前检查 RabiSpeech 和已配置的可用转录模型；未就绪时保持关闭，并打开网页“语音服务”，可安装服务与本地模型，也可配置 API。配置完成后重新打开开关。听写使用语音设置中的麦克风与切句参数，停顿后填入文字框，发送前可以编辑。发送、关闭窗口或关闭开关会停止采集，不自动发送听写内容。

角色入口使用当前连接的 Manager 和选中航线的实际 ID 打开 `/#/routes/<routeId>/persona`。“任务与记忆”保留 Manager/Gateway 状态及当前、计划、近期记忆、已归档、诊断。面板不再读取或发送角色聊天；截图可选择角色或本机 Agent 对话，滑词继续复用角色消息接口，已有历史数据不删除。

> 状态：当前 Windows 桌面表现子程序。RabiRoute Host 是唯一应用生命周期 owner；系统托盘、任务窗口与 Manager 必须属于同一个 `applicationGenerationId`。

这是 RabiRoute Desktop 的 PySide6/Qt 界面。它读取 Manager、Route、计划和记忆状态，也可以通过 `rolePanel` 消息端向当前 Route 绑定的 Agent 发送文字和文件附件。

Qt 面板本身尽量保持跨平台。Windows 启动器与打包边界以 [`docs/windows-launcher-and-packaging.md`](../../docs/windows-launcher-and-packaging.md) 为准。

## 换主题时继续手头的工作

在「设置」里更换电脑端主题。已打开的角色面板会保留审批意见、光标和滚动位置。左栏可按角色、航线名称或 ID 筛选已加载的内容。菜单里的状态图标、选中项和分隔线会随主题更新。

- 截图选区、正在输入的标注、取色结果和贴图缩放保持原样。工具栏和边框随主题变化，截图像素与绘制的颜色不变。
- 从桌宠菜单打开「气泡样式」。选「猫爪 · 跟随主题」让对话和任务提示跟随电脑端配色，选过文字颜色后可点「恢复主题文字」。选「纯色 · 自定义」可单独设置底色和描边。配色过于接近时，桌宠会调整显示对比度，保留保存的色值。
- [桌面小组件](WIDGETS.md)可以单独配色。Windows 关闭动画后，列表直接展开和收起，完成通知与桌宠气泡直接显示或隐藏。若选项未生效，先检查组件是否固定了颜色或尺寸。

## 当前能力

陪伴观察在后台采集当前前台窗口的可见区域，多屏情况下不再先读取整个桌面；区域采集不可用时回退到全屏采集后裁剪。快捷键截图支持在任意显示器上选区。

- 支持系统托盘；无托盘环境退化为普通浮动窗口。
- Rabi 桌面启动时会提示托盘入口。点击任务栏右下角的 Rabi 图标，打开托盘菜单。
- 托盘悬停显示 Manager 连接状态和本机 Codex Desktop 中正在进行的任务会话数。托盘启动及重连时会重新读取已在运行的会话。无法读取时显示状态暂不可用。
- 由 Host 的当前用户单实例与 application generation 保证只存在一个托盘；Desktop 不建立第二套单实例或自启动机制。
- 从 Manager 读取 Route 列表、启停状态和角色绑定。
- 初次打开时优先选择唯一启用的 Route；只有启用项不唯一时才沿用 `Rabi` 角色或列表首项作为兼容回退，避免面板默认落到已禁用的其它角色。
- 在左侧切换 Route，一级导航提供 `角色配置` 快捷入口，以及 `当前`、`计划`、`近期记忆`、`已归档` 和 `诊断` 五个视图。
- `当前` 按“当前计划 / 近期记忆”分区，`诊断` 使用只读表格展示状态和目录。
- Desktop 从 Manager 插件目录消费经过 schema/profile v2 校验的声明式贡献，用它们启用托盘命令、面板操作、系统划词、系统截图、剪贴板贴图快捷键和 `system` / `light` / `dark` / `custom:*` 主题。Desktop 不导入第三方 Python entry point，也不允许插件注册生命周期能力。插件停用后，对应入口和系统监听会撤销。“打开 RabiRoute WebGUI”是 Host 绑定的固定表现入口；它打开本代动态 URL，不依赖插件贡献。 插件 Manifest 的 `hosts` 表示插件代码实际运行在哪个宿主；Manager 插件可以通过贡献自身的 `hosts: ["desktop"]` 发布桌面入口，Desktop 再按冻结 Registry 校验并执行。
- 托盘视觉主题与 RibiWebGUI 的 `RabiLight` 保持一致：使用雾蓝页面背景、白色表面、深海军蓝正文、青绿色交互强调、8px 圆角和轻量边框；托盘菜单与面板“更多操作”共用同一套配色。Windows 不再注册 Qt 隐式 `setContextMenu`；表现层 `TrayMenuController` 统一接收左键 `Trigger` 和右键 `Context`，直接调用非阻塞 `QMenu.popup()`，因此两种点击都会立即打开同一个已预热菜单。角色面板也会在托盘图标可点击前完成不可见的 QWidget/原生布局预热，避免首次点击额外承担数百毫秒构造成本；“任务与记忆”在用户点击回调内先同步显示、置顶并请求激活面板，再于下一轮事件循环应用缓存 DTO 和重建内容，保留 Windows 前台用户手势。菜单内容重建同样延迟到菜单关闭后执行。托盘菜单会把当前角色和最多 5 个角色配置入口直接展开，其余角色在展开“更多角色”时按需创建；运行、警告和离线状态继续使用独立语义色。
- 托盘主题色由 RibiWebGUI 主题令牌生成：`node desktop/tray-task-window/scripts/generate-tray-palettes.mjs` 重新生成 `rabiroute_tray/themes/light/palette.py` 与 `rabiroute_tray/themes/dark/palette.py`，加 `--check` 只校验、不一致时非零退出。改主界面令牌后必须重新生成，托盘不再手工同步颜色。
- 托盘与 RibiWebGUI 共用同一个 Rabi Manager 后端。Route 摘要与角色展示信息来自 `/gateways?summary=1`，计划、记忆和头像分别来自 `/api/roles/:roleId/plans`、`/memory` 和 `/avatar`；计划审批意见通过 `/api/roles/:roleId/plans/:planId/feedback` 记录。托盘不直接读取 `data/` 或角色文件。API 快照由无 Qt 依赖的 `DesktopRefreshService` 组织，再通过通用 Qt 线程池异步执行；刷新、审批提交和手动触发中的 Manager I/O 都不占用主线程。隐藏面板只请求轻量 Manager/Route 摘要，不请求计划、记忆或头像，也不重建 QWidget，避免 10 秒托盘刷新反复触发大角色数据读取；托盘菜单显示期间延迟应用刷新结果；Manager DTO 的表现签名没有变化时不重建角色菜单或重复渲染面板。同一时间只保留一个刷新任务，但不会丢失手动刷新。短暂超时时保留并标记上次快照；持续离线或身份失配时退出，由 Host 决定是否重建整代。
- `/gateways?summary=1` 只含角色标识、路径、头像和从文件开头提取的轻量标题等展示元数据，不读取或传输完整 persona Markdown 正文，避免 10 秒刷新重复搬运大块 persona 内容。
- 计划卡片折叠时按“标题 / 当前步骤 / 触发关键词”三层展示，其中当前步骤优先显示结构化的“第 N 步 · 步骤名”；计划和记忆的触发关键词压缩为动态单行，窗口变宽会显示更多，剩余项只显示为 `……`。展开卡片后隐藏折叠态当前步骤摘要，并显示全部关键词和完整计划详情。
- 计划卡片展开后优先完整列出 `steps`，显示完成数量和进度条，并用“当前执行：第 N 步”及高亮步骤行明确当前位置；步骤不再截断为前 6 项。有步骤时不重复展示 `nextAction`。只有 Manager 返回 `presentation.tone=blocked` 时，顶部状态、当前位置和当前步骤行才统一切换为“阻塞中 / 当前阻塞 / 已阻塞”并显示原因；原始 `blockedBy` 文本不会让托盘自行标红。旧计划没有 `steps` 时才保留旧版当前/下一步兼容区。
- 只有 Manager 的结构化当前步骤为进行中的 `qa-* / verify-*` 时，计划卡片右上角才显示紫色“等待 QA 验收”。未来尚未开始的 QA 步骤、实施步骤正文里的“QA 门禁”或“尚未通知 QA”都不会让计划提前变色；托盘不扫描自由文本关键词。该实施/打包/QA 流程只适用于代码、Prefab、资源、配置等会改变项目内容的计划，调查、设计评审、运营、资料收集、外部依赖与控制面维护保留真实流程。
- `plan.status` 是托盘唯一显示状态，只保存当前角色 `personaConfig.json.planWorkflow` 中启用的状态 key。Rabi Manager 返回对应的 `presentation.status`、显示名称、说明、tone、色板、排序等级和视图；托盘不保存固定状态表，也不从步骤、等待原因或审批合同派生第二个状态。`archiveStatus` 独立决定归档视图，归档不改变 `plan.status`；已归档计划不参加关键词召回，只能按明确计划 ID 或归档视图读取。
- Manager 判定当前计划/步骤需要审批时，展开卡片展示 Manager 返回的审批合同和缺项。`incomplete/enabled=false` 时显示“审批资料不完整/禁止审批”并禁用输入与提交；只有 `ready/enabled=true` 才允许提交。提交只等待 Manager 落盘，默认 5 秒请求边界；返回 `pending` 后立即结束 loading，Agent 通知在后台继续。意见关联 `planId` 与 `stepId`，记录失败时可用同一 `feedbackId` 重试。该入口不直接推进步骤或改变计划状态。
- 活动插件提供 `desktop.system-selection` 后，WebGUI“设置”页打开“开启滑词菜单”即可在 Windows 软件中用鼠标拖选，或用 `Shift` + 方向键 / `Home` / `End` / `PageUp` / `PageDown` 扩选文字。悬浮条按选区范围横向居中：鼠标向上拖选时优先显示在上方，向下或同一行拖选时优先显示在下方。键盘扩选优先合并扩选前后的系统插入符范围；Unity 没有系统插入符时，使用同一窗口最近一次点击位置，避免悬浮条跑到窗口角落。把光标移到“投递至”，会显示当前已启用且运行中的角色列表，点击其中一项后复用角色面板消息投递到对应 Route。划选本身不执行动作。普通软件通过 UI Automation 读取文字和选区矩形；Unity 编辑器无法提供该选区时，才临时发送受保护的 `Ctrl+C`，等待编辑器更新剪贴板，读取后恢复原剪贴板。密码控件和仍无法读取的选区直接忽略。“滑词朗读”是滑词菜单的子功能：开启时左侧显示“朗读”，点击后进入 RabiSpeech 主机 FIFO；关闭后悬浮条只保留“投递至”。只有同时开启“滑词朗读”和“高级选项”，才可选择 TTS 模型。
- 在 WebGUI“设置”中启用系统截图并配置快捷键后，任意软件都可以框选截图。托盘空闲时预先准备框选控件，不读取屏幕。按快捷键后直接抓取各显示器的画面，再打开框选窗口。抓屏不等待后台采集，窗口识别和确认后的图片保存都在后台执行。若只获取了部分桌面，会提示重新截图。画面不会整体变暗，可直接框选；光标移到窗口上会显示可选范围和尺寸，图片就绪后窗口以外的画面会变暗，窗口本身保持原亮度；此时该窗口已是当前操作区域，可直接按 `Enter` / `Ctrl+C` 复制、按 `F2` 发送或按贴图快捷键贴图。单击左键也可保留整个窗口作为待确认选区；拖拽后选区以外的画面变暗，选区内保持原亮度，可在选区内拖动调整位置，选区大小保持不变。拖拽只创建待确认选区：按 `Enter` 或 `Ctrl+C` 复制，按 `F2` 发送，按贴图快捷键确认并贴图；默认在确认贴图或发送时也复制到剪贴板，可在设置中关闭，关闭后仍可按 `Ctrl+C` 或点击“复制”。`Ctrl+A` 选中光标所在的整块屏幕。未框选时，光标右下角会跟随显示当前静态画面的 10 倍像素采样预览、当前颜色块和颜色值，即使光标位于尚未点击选定的候选窗口范围内也继续显示。底部一行紧凑显示“C 取色”和“Shift 切换 RGB / HTML”，上方独立显示当前格式的颜色值；每次截图默认 HTML `#RRGGBB`，按 `Shift` 可切换为 RGB `rgb(R, G, B)`，切换本身不复制颜色；按 `C` 复制当前显示的颜色值，不确认选区、不写入截图历史，也不弹通知。按鼠标右键、`Esc` 或直接关闭截图窗口会取消本次截图，不写入截图历史。复制、贴图或发送才会保存这张截图和框选区域。截图窗口中 `<` / `>` 切换已保存的上一张和下一张屏幕截图；“贴图快捷键”默认 `Ctrl+Alt+V`，也可以明确设置 `F3`：截图窗口打开且已框选区域时，直接贴出该区域；其他时候贴出剪贴板中的图片。贴图会按框选区域的原位置和大小显示；拖动、缩放和透明度会在 RabiRoute Desktop 重启后恢复，关闭单个贴图才删除。截图窗口切换历史截图时，会恢复该截图最后一次用于复制、贴图或发送的框选区域。发送仍复用角色面板入口，Codex/DSH 会把图片作为真实图片输入接收。截图保存在项目私有 `.rabiroute-message-images/`，贴图和区域记录保存在私有 `data/desktop/`，不会写入公开示例。
- 多显示器时，按一次快捷键即可把光标移到任意一块屏上框选。也可主动跨屏拖出一个选区，两块屏之间没有画面的部分会透明。窗口吸附只选择光标所在屏内的部分，预览与导出使用原生像素。截图历史保留原始范围。
- 安装版从当前 `versions/<releaseId>` 读取 Desktop 程序和资源，但截图图片、框选历史、贴图状态、滑词设置及 COM 生成缓存只写入 Host 提供的稳定安装根目录；版本目录保持只读，升级后仍沿用原数据。
- 角色桌宠从 Manager 读取受限动画素材库（作为 `library` 包）、角色名称和本机绑定。每个已启用且已绑定可播放素材的角色对应一个桌宠窗口；启用几个角色就显示几个，关闭其中一个只移除对应窗口。旧配置即使残留 `enabled=true`，没有动作包也不会生成空窗口。桌宠支持 GIF / PNG 序列、拖动位置、缩放、置顶、锁定、点击穿透、气泡与全屏自动隐藏。素材库的 `rules.daily` 配置随机待机动作和长时间无工作或交互后的循环睡眠，Manager 把它投影为包上的 `idleBehavior` 和绑定的待机字段；点击、拖动、打开角色页或匹配 `personaId` 的 `work_ended` 会唤醒对应桌宠。素材导入、合并和本机启用入口位于 WebGUI“角色配置 → 虚拟形象 → 动画设置”，Qt 不直接扫描或修改角色目录。全部动画放在 `<角色目录>/desktop-pet/animations/`，由同目录的 `animations.json` 描述播放规则；旧的 `desktop-pet/packs/` 目录只在合并时读取，不修改也不删除。Windows 本机包可以在 `data/cache/desktop-pet-roles/` 保留当前绑定动作包的可重建缓存，避免高频 PNG 读取耗尽 NAS 句柄，角色与素材真源仍在共享角色目录。启动时，较长的普通 PNG 动画会先缓冲几帧再播放，其余帧在后台加载。缓冲耗尽时停在当前帧，到帧后继续。
- F1 选择文字工具后，点击下一处可连续输入，Enter 换行，Tab 在下方新建一条，Esc 保留文字并退出输入。左侧手柄移动文字，右侧手柄调整行宽。设置 → 系统级截图 → 文字标注可调字号、颜色、加粗、对比色描边和投影。默认 20 px 红色粗体，带细白描边。修改默认值只影响新标注，历史记录保留原样。
- 截图框选确定后，还可拖动四角和四边中点调整范围；工具栏靠选区右边对齐，并支持矩形框、箭头与多行文字标注，使用红、黄、绿、蓝四种颜色。文字可移动、调整范围、双击再次编辑并调整字号；按 `Ctrl+Z` 撤销上一步编辑，复制、贴图或发送会将标注写入图片。
- “设置 → Windows 登录启动”只同步指向 `RabiRouteHost.exe` 的当前用户 Startup 快捷方式；关闭后移除该快捷方式。任何启动项都不直接指向托盘。截图开关、截图快捷键和贴图快捷键修改后由托盘监听文件变化，不需要重启托盘。
- 计划主体和记忆保持只读；进行中/未归档/已归档计划均可展示，只有 Manager 声明的审批步骤允许追加审批意见。
- 活动插件提供对应面板命令时，从更多菜单打开角色、计划、记忆、项目和运行状态目录。
- `manager:gateway-runtime` 的手动触发命令活动时，显示并执行角色规则中声明的 `manual_trigger` 或 `heartbeat` 动作。
- 插件目录不可用或刷新失败时撤销旧贡献；Host 绑定的 RibiWebGUI 入口与本地刷新仍保留，应用退出只通过 Host 控制通道完成。

提交审批建议或触发规则属于显式用户动作。面板不会直接创建、修改、完成、归档或删除计划和记忆文件；审批建议由 Manager 写入独立审计记录，再由 Agent 决定是否更新计划。

单击桌宠时，角色会贴着画面底边压缩、回弹，并照常播放点击动作。
动作切换时，新动作立即播放，上一段的最后一帧半透明叠在上方淡出。

## 桌宠闲逛

多个动作引用同一套素材时，桌宠共享下载内容和已解码帧，各动作保留自己的帧率、循环和后续动作。普通左右翻转直接在 Qt 绘制时完成。

桌宠闲逛在“角色配置 → 虚拟形象 → 本机显示方式”中开启，默认关闭。开启后可以再勾选“尝试走到激活窗口”，并从右下、左下、右上、左上四个角中选择允许的随机点位；不勾选激活窗口时，目的地在当前屏幕工作区域内随机选择。最短、最长等待时间以秒设置（5–3600 秒，默认 45–90 秒），每次出发前随机等待，到出发时才读取当前激活窗口；切换窗口不会立刻触发跟随。

同屏及相邻屏幕边缘的短距离移动需要素材库提供 `move` 循环走路动作并完成预载，播放时窗口逐步走到目的地；跨屏距离超过出发屏幕对角线时才采用淡出、光圈、移动落点和淡入，可由素材库提供 `teleport-out` / `teleport-in` 素材。锁定位置、鼠标按住或拖动、休眠、其他动作、菜单和全屏隐藏会暂停闲逛，手动交互后暂留 30 秒。自动移动不覆盖手动保存的位置，不记录前台窗口标题或内容；窗口最小化、桌面或无法识别显示器时跳过本次窗口目标。

走路速度由预载帧的接地鞋底后移量与实际播放周期计算，显示大小决定步长，帧率上限决定步频；共用动画时钟约每 16ms 连续更新位置，避免逐帧跳动，延迟时动画与位移一起减速。素材库配置 `sourceFacing` 指定原始朝向（`left` 或 `right`），写入前由 Manager 校验；迈步前朝向目标，只有与原始朝向不同时才翻转，抵达后保留朝向。GIF 保留原始帧时长，不叠加弹跳或强制五秒抵达。正面踏步素材只提供近似步态，严格侧面转身与斜向脚底锁定仍需对应素材；计算和移动回执见[桌宠移动接口](../../docs/desktop-pet-agent-motion.md)。

## 不负责什么

- 不启动、停止、修复或监督 Manager；Windows 应用生命周期只归 RabiRoute Host。
- 不承担真实 Codex prompt 的执行；真实消息仍由 Desktop IPC 投给已加载任务。
- 不发送 QQ/NapCat 消息，也不绕过 Route policy。
- 不提供新的 MCP server、控制端口或独立任务 Runtime。
- 不把 RabiRoute 变成 Windows-only 应用。

## 安装与运行

安装版由已安装的 Host 启动 Desktop。源码开发使用 `npm run dev` 或 `npm run dev:hot`；验证完整 Windows 应用时必须先在本机磁盘构建发行包，再启动构建或安装目录里的 `RabiRouteHost.exe`：

```powershell
& "$env:LOCALAPPDATA\Programs\RabiRoute\RabiRouteHost.exe"
```

Host 在 Manager 发布匹配本代身份的 READY 后，使用 `--surface-child`、`--manager-url`、`--application-generation-id`、`--manager-instance-id` 和 `--host-executable` 启动 Desktop。缺少任一参数、`/meta` 身份不匹配或 Host 不可用时，Desktop 失败关闭；没有独立运行、自动寻找端口或自行拉起 Manager 的模式。

开发者构建 Desktop 仍需 Python 3、PySide6 和 Windows UI Automation 适配层：

```powershell
py -m pip install -r desktop\tray-task-window\requirements.txt
```

Manager 插件目录决定声明式合同何时激活。面板目录操作使用 `desktop.open-role-directory`、`desktop.open-plan-directory`、`desktop.open-memory-directory`、`desktop.open-project-directory` 和 `desktop.open-runtime-directory`；手动触发使用 `desktop.manual-trigger`，系统划词使用 `desktop.system-selection`。这些能力撤销后，Desktop 同步移除入口并停止对应监听。

## 托盘延迟验收

打包版托盘运行后，可以直接测量 Windows 托盘回调到 Qt 菜单窗口真正显示的延迟：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\measure-tray-menu-latency.ps1 -Samples 100
```

脚本不会移动鼠标，也不受 DPI 缩放后的屏幕坐标虚拟化影响。它分别模拟普通左键和右键托盘通知，通过 Windows `EVENT_OBJECT_SHOW` 记录菜单可见时刻；任一路径的 p95 或最大值超过 100ms 时返回失败。

## 数据和消息边界

计划和记忆的文件事实源仍由 Manager 后端拥有：

```text
data/roles/<RoleId>/plans/items/active/*.json
data/roles/<RoleId>/plans/archive/*.json
```

记忆事实源：

```text
data/roles/<RoleId>/memory/recent/*.json
data/roles/<RoleId>/memory/consolidated/*.json
```

托盘不会打开或解析这些文件。它和 RibiWebGUI 一样只消费 Manager HTTP API 返回的 DTO；目录仅用于“打开目录”和诊断展示。

## 生命周期

Desktop 不是可独立存活的应用。Host 先启动 Manager、验证结构化 READY，再启动本代 Desktop；Desktop 首次访问 `/meta` 时再次核对 `applicationGenerationId`、`managerInstanceId` 和 `managerBaseUrl`。

菜单的 `退出 RabiRoute` 调用 Host 本机控制通道，并携带本代 `applicationGenerationId`。Host 结束完整 Windows Job 后退出；Desktop 不调用 Manager 的启动/关闭 HTTP API，也不强杀任何 PID。

Manager 或 Host 持续不可达、Manager 身份变化或 Desktop 自身异常时，Desktop 退出。Host 将旧 Job 整体关闭，再按有界策略重建 Manager 与 Desktop；不存在托盘常驻重连或额外守护复活链。

### 托盘单独换版

用 `scripts/build-desktop-runtime.ps1` 构建完整 Qt 运行时，再用 `node scripts/build-tray-release.mjs --desktop-runtime <运行时目录> --output-root <本机安装状态根>` 生成按摘要保存的托盘包。只有当前 Host 支持 `tray-switch` 时才可采用独立托盘包。

从 `RabiRouteHost.exe --command status --json` 取当前应用代际，用 `--command tray-switch --application-generation-id <代际> --tray-release <摘要> --json` 换版。Host 核验完整包，收尾旧托盘及其后代，然后等新托盘用本代、原 Manager 实例和新 PID 握手。成功后保存选择，启动失败则恢复上一托盘。显式回退可指定上一摘要或 `bundled`。状态以 `trayState`、`trayRelease` 和 `trayPid` 为准。

### 本机崩溃证据

每次 Desktop 启动都会在本机 `%LOCALAPPDATA%\RabiRoute\diagnostics\desktop\YYYY-MM-DD\desktop-*` 创建一个独立证据包：`run.json` 记录启动、异常或正常退出状态，`events.jsonl` 记录未处理 Python/线程异常和 Qt 消息，`stdout.log`、`stderr.log` 保存窗口版进程原本会丢失的输出，`faulthandler.log` 保存 Python 可报告的低层故障信息。下一次启动会保留旧证据，并在新 `events.jsonl` 写入 `previous_run_unclosed`，用于标记上一次没有走完正常退出的进程；它不会篡改旧 `run.json`。

这些是按启动实例分卷的本机审计记录，当前不自动删除或迁移到 NAS。原生 Windows minidump 仍需要明确配置 WER/管理员权限，未由 Desktop 擅自启用。

## 代码布局

可移植层：

- `ManagerClient`：与 RibiWebGUI 共用的 Manager HTTP 后端客户端；读取 Route、计划、记忆和头像，并发送消息或触发业务动作。
- `DesktopRefreshService`：无 Qt 依赖的 API 快照编排，只产出只读 DTO，不读取本地角色文件。
- `desktop_models` / `desktop_read_model`：Manager DTO 到托盘表现模型的转换与可重建缓存。
- `qt_async`：通用 Qt 线程池桥，只负责后台 callable 和主线程结果通知，不包含 Manager 或角色业务逻辑。
- `desktop_pet_idle`：只负责绑定声明的随机待机间隔（由素材库规则投影）、长时空闲计时和不连续重复选择；不读取素材，也不拥有最终动画状态。
- `system_selection`：Windows 全局鼠标拖选与键盘扩选检测、UI Automation 选区读取、Unity 专用剪贴板回退、选区外悬浮条、激活角色悬停菜单和滑词动作编排；`readAloudEnabled` 为 false 时隐藏“朗读”；只经 Manager 调用 TTS 与角色面板消息接口。
- `system_screenshot`：Windows 全局框选截图、框选区域或剪贴板贴图、屏幕截图及区域历史、可跨重启恢复的贴图窗口和角色面板图片附件投递；持久化设置由 Manager 的 `/api/desktop/settings` 管理。
- `LifecycleController`：验证 Host 注入的同代身份并把用户退出提交给 Host；不拥有 Manager 生命周期。
- `TaskWindow`：Route 导航、角色配置快捷入口、五个只读视图和渲染。
- `DesktopAdapter`：通过 Qt 打开 URL、文件和目录。
- `tray_app`：纯表现组合根，负责托盘菜单、窗口装配、缓存应用与用户事件。

平台层只包含 Host 子程序适配、打包和应用身份。未来 macOS/Linux 入口应复用相同的 Manager HTTP 协议和 Qt 表现层，并提供各自唯一的应用 Host，而不是另建业务逻辑或托盘监督器。

### 语音气泡动效

气泡按文字调整大小，达到最大宽度后换行。新句子淡入并平滑推开已有气泡，只有贴近桌宠的当前气泡保留尖角和猫爪角标。重复状态更新不会重启入场动画或清空文字。播报间隙和工具执行期间保留气泡，按气泡样式中的显示时长淡出；主动隐藏桌宠时立即收起。

在角色的「桌宠 → 气泡设置 → 角色台词」编辑任务状态、陪伴开场、操作提示与闲时碎碎念。每行一句，同一场景有多句时随机抽取。任务进度仍可显示当前步骤，点气泡可打开已绑定的原会话。闲时台词只显示气泡，清空闲时列表即可关闭。
