<!-- docs-language-switch -->
<div align="center">
<a href="README_en.md">English</a> | 简体中文
</div>
<!-- /docs-language-switch -->

# Rabi 移动端 Android 工程

### 导航与全部功能（0.3.179-dev，182）

底栏有「首页」「消息」「语音」「Agent」「设置」。点首页的「全部功能」可搜索本机 Agent、工作区、健康数据、共享手机屏幕与文件操作等入口。打开「设置 → 自定义首页」可以将常用功能放到首页。工作区管理手机上的 Agent 文件，「文件操作」控制授权设备访问手机共享存储的权限。

Android 与 iOS 共用[移动端导航配置](../shared/resources/web/mobile-platform.json)。底栏、首页快捷入口与设置分组按同一份配置排列，平台限定项按设备显示。Android 保留原生设置面板、权限确认与系统操作。

### 会话图片（0.3.177-dev，180）

在电脑的 Codex 会话或消息记录中，单图按比例显示，多图每行最多三张。点缩略图查看完整图片，左右滑动切换同组已加载的图片。再点图片或关闭按钮返回。开启「查看过程」可浏览 Codex 处理时看过的图片。此功能需要电脑上的 Codex 插件 0.1.77 或更高版本。点加载失败的图片可重试。

[手机位置记录](../../../docs/mobile-location-recording.md)：系统 GPS 离线轨迹、手机输入高德 Android Key、地点查询限频与月上限、按日期导出。与全天记录共用开始/暂停服务，不自动同步到 PC 或 Relay。

本目录是 RabiLink 手机端和随包构建的眼镜端工程。目录名固定为 `apps/rabi-mobile/android/`，APK、Gradle 工程和移动端录音/语音采集源码统一从这里查找。

## 聊天中的角色配置

在角色聊天里点顶部头像或名字，查看角色、来源电脑和主控 Agent。点头像可更换图片。主控 Agent、基础资料、消息连接器、表达与语音、虚拟形象、技能、快捷操作和自动化都先打开手机原生页。按返回键可回到配置首页，再返回原聊天。

可以编辑人格正文、唤醒词和表达规则地址，调整桌宠显示选项，开关已有的自动化规则。搜索技能在手机上完成，点开技能才读取正文。执行快捷操作前可核对设备和参数。电脑响应慢时可以直接返回，读取失败可在原页重试。重新绑定主控 Agent、配置连接器和编辑复杂规则时，主动选择网页版高级配置，再按提示登录。

## Agent 工具

在 Agent 服务里选一台电脑，查看 Agent 列表和用量统计。列表先显示这台电脑已有的会话目录，再读取上次检查的安装状态。未核实的项目标为「待确认」。两处都没有记录时才自动检查。展开 Agent 可查看连接和技能，点刷新可重新检查安装状态。安装或更新前还会核对当前状态。

用量概览刚更新时，完整统计会复用同一台电脑、同一统计区间的数据。电脑还在统计时，有可用结果就先显示并停止自动读取。没有结果时最多再读取两次，也可以手动刷新。打开模型服务调用明细才读取对应记录。跨电脑汇总和高级配置仍可手动打开网页版。

## 文件操作

手机会出现在网页端「RabiLink → 已连接设备」。用手机卡片的编辑按钮设置别名，点设备名进入「设备控制」并展开这台手机。文件操作默认开启，可在网页控制页或手机设置关闭。首次使用时，在手机「设置 → 文件操作」进入 Android 系统授权。授权后可直接浏览和操作内部共享存储里的现有文件。接口与传输回读见[手机文件操作合同](../../../docs/rabilink-relay-server.md#手机文件操作)。

## 屏幕共享

网页端「远程控制」在手机授权、停止共享或输入权限变化时更新状态。使用旧版手机或 Relay 时，可点「刷新状态」查看当前状态。截图和输入仍由手机当前共享授权控制。

## 首页与设备

底部依次是「首页」「消息」「语音」「Agent」「设置」。首页可直接交代语音任务、找角色聊天、查看未读消息。点右上角的自定义按钮可选封面、常用角色和三个快捷入口，也可隐藏不常看的分组。

从「全部功能」或「设置」打开「设备」。在线电脑可直接查看会话。点右上角加号可添加眼镜、手表或手环。点左上角返回或使用系统返回手势，会回到进入设备页之前的位置。

在「设置 → 语音与对话」里，点「语音助手」管理常驻转写、唤醒前文和语音模型。点「消息与播报」调整角色主动联系的频率、自动播放和录音保留时长。搜索设置后点「取消」，列表会回到之前的位置。

要用手机上的语音服务，打开「模型服务」，有已保存的服务时先点「添加服务」。选择「添加语音服务」并指定语音识别、回复播报或双工语音，填好接口后保存。识别和播报在「语音助手 → 语音模型」中分别选择「本机」，双工语音在「双工模式」中选择。也可以点「从电脑导入」，导入后在模型库中按服务名称或模型 ID 搜索。

往上翻聊天记录时，消息到达后可继续阅读。点输入框上方的「新消息」或「回到最新」就能回到会话末尾，未发送的草稿会保留。

升级或重新打开应用后，如果看到「正在恢复录音队列，等待收音」，手机正在核对本机记录。历史录音较多时需要一些时间。这段时间可以打开聊天或查看 Agent 状态。等页面显示「正在收音」后，新声音才会记下来。

「正在收音」表示手机已收到麦克风的声音。「等待转写结果」表示已开始请求识别。连接超时后，手机保留已录下的音频，重试时仍会显示超时提示。收到并保存识别结果后，首页和语音页才显示「常驻转写中」。

如果暂时没有在线的识别服务，可先点键盘打字，或在「语音模型」里选择本机已配置的识别模型。只有明确选定的电脑确认离线时，才会显示「指定电脑离线」。

## Agent 服务

同一人五分钟内连续发言时，手机会把相邻气泡排成一组，只在开头显示头像和时间。Codex 直连会话和 DSH 会话支持「查看过程」。打开后点进展条数即可展开或收起本轮记录。关闭后只看问题和回复。

进入角色对话，在顶部通话按钮左侧打开「查看过程」。手机上的角色共用这个开关，默认关闭，与 Agent 会话分开记忆。进行中的一轮会显示最新进展，点条数可展开或收起。只读取当前角色所在电脑上可关联到最近消息的 Codex 或 DSH 公开进展。离开对话后暂停读取，关闭时保留回复、附件和草稿。

会话正文、展开的进展和电脑聊天记录都支持 Markdown。宽表格与代码块可单独左右滑动。点「复制代码」复制整段代码。预览被截断时，先点「查看全文」再复制完整内容。网页链接和外部图片由你点开，手机不会自动下载远程图片。超过 65,536 个字符的完整日志按可选择的纯文本显示。

在「消息」里打开角色对话，长消息可展开、收起或复制原文。收起文字时附件保持可用。

点开电脑任务后，手机直接连接该电脑，在原生会话页显示聊天记录。向上翻到顶部可加载更早的消息。底部输入框支持多行文字，本机适配器可附加文件。点发送后，手机核对原会话的回执。如果结果待确认，点「核对回执」查询原消息。确认未发送后，才可手动重试。通过设备页进入时，列表自动筛选该电脑。

点底部「Agent」进入「Agent 服务」，直接查看本机和电脑上的会话。可按「进行中」「待回复」「已完成」筛选，也能搜索任务、电脑或 Agent。点右上角图表查看所选电脑的用量。「进行中」只统计已确认的会话。首屏没列全时，手机会在后台补查运行中的会话。翻过的旧页面保留各条记录原来的同步时间。

在会话详情可查看上次更新和同步时间。电脑暂时连不上时，仍可查看一天内同步过的记录。首页只展示最近一分钟确认过的电脑端进行中和待回复会话。其他电脑更新较慢时，已收到的结果会先显示。页面会说明哪些电脑离线、暂时无法访问或需要更新。

打开应用或消息服务运行期间，手机会订阅电脑的会话变化。断网重连和回到前台时，手机会自动补查缺失或过期的状态，也可以点「刷新」。切换首页、消息、设备和设置时保留已打开的内容。消息更新时，正在阅读的历史位置和输入框里的草稿会保留。

点右上角「新建会话」，选设备和 Agent。选本机时，第一条消息只会填入草稿，点发送后才会交给模型。选择电脑时，「新建并发送」会在对应电脑建立会话并发送第一条消息。打开电脑会话前，RabiLink 会核对设备 ID 和 GUID。若实例已变更，请刷新后重新选择。

### 第一次用本机 Agent

1. 在「Agent」点「新建会话」，选择「这台手机 → 本机 Agent」。输入的第一条消息会带到任务页，点「新建并发送」后才会发给模型。
2. 选择可用的文本模型。没有模型时，先添加服务或从电脑导入。人格默认不绑定，可选手机助手或从在线电脑载入人格。每个新任务有独立记录，重新打开原会话会继续使用原人格和聊天记录。
3. 点「工作目录」使用应用工作区或选择手机上的文件夹。Agent 可以在所选目录第一层读写 txt、md、json、csv 文件。覆盖前会请你确认。切换目录后重新选择 Skill。
4. 从工作目录选择 Skill，也可导入或编写 UTF-8 格式的 `SKILL.md`。Agent 会读取所选说明，附带的脚本不会自动执行。
5. 在 MCP 中添加支持 Streamable HTTP 的 HTTPS 服务，按需填写令牌并测试连接。为任务选择服务，在「任务权限」开启「调用 MCP 工具」。每次调用前可核对服务、工具和参数。
6. 在会话右上角打开设置，可更换模型、工作目录、Skill、MCP 服务，或修改写入目录、查阅常驻转写、控制手机、修改眼镜组件和 MCP 权限。系统授权和操作确认仍然有效。

点会话右上角的电话图标，可以边通话边让原任务继续执行。语音识别和播报服务在语音设置中选择。通话和文字共用一份聊天记录，双方可参考最近的对话。通话 Agent 只通过 Rabi 查询能力或向当前会话发送消息。它无法调用任务工具、MCP 或加载任务 Skill。各自的工具调用和返回值留在各自的处理过程中。

例如，你可以说“让手机 Agent 接着整理这周的工作记录”。聊天里会显示“通话 Agent 转达”，正文可以同时包含你的要求和它的建议。手机 Agent 用原任务的工作目录、Skill 和权限接着处理。前一个任务还在运行时，转达的消息会排队。挂断后回到原会话即可看结果，需要确认的操作仍会提示你。

会话保存在手机上。所选模型服务会收到聊天内容、可选人格和本轮所需资料，可能收费。识别服务接收录音，播报服务接收要朗读的内容。

## 语音助手

投递到电脑时，在语音页底部选择对话角色。点当前模式或「模式设置」调整参数，切换模式会保留已有会话。

- **投递模式**将语音转成文字，发给配对电脑上的角色会话。若本机角色和电脑当前角色不同，返回电脑前会显示将使用的角色。
- **Agent 模式**由手机调用已配置的文本模型。识别和播报可以分别选本机或电脑上的服务。这两种模式会在识别到插话时暂停播报。
- **双工模式**直接连接兼容 OpenAI Realtime 的模型。在「模式设置」里选服务、音色和开始回答前的停顿时长，设置是否允许插话、是否显示字幕。缺少服务时点「添加双工语音模型」，填写完整的 HTTPS 接口地址、模型 ID 和密钥。开始通话后，模型服务会收到语音、角色信息和适用的唤醒前文，可能产生费用。

对语音助手说「画个流程图」或「把这些数据画成柱状图」，图形会出现在手机回复里。点「放大」可查看细节。常驻图留在聊天顶部，关闭后仍能从原回复打开。[画布格式与显示方式](../../../docs/assistant-visual-canvas.md)

点底部「语音」，用标题旁的开关开启语音助手。首次开启需要允许使用麦克风。常驻转写不绑定角色。连接同一台助手电脑的新版手机和网页共用总开关，任一端关闭后，在线设备同步停止收音，离线时会提示等待同步。已保存的记录仍可查看。手机开启时不会替电脑打开麦克风。

在右上角「设置」里点「转写顺序」可调整识别电脑的优先级。在「语音模型」里可搜索本机或电脑和模型，选好后点「使用所选模型」。点麦克风开始对话。点「后台转写」展开最近 12 条，点右上角历史图标查看已存记录。

开启后，手机由常驻服务维护助手连接。重新打开时先显示当前账号和电脑已有的助手状态，再更新。连接中断时自动重试，未完成的录音保留在手机上。若手机重启或系统暂停了麦克风，需要打开应用恢复收音。

在「设置」选择识别设备和模型后，投递模式、Agent 模式和新录制的后台转写都用这一选择。未指定时，后台转写沿用 ASR 电脑优先级。托管语音服务收到识别或播报请求后，可按需启动并加载已安装、已启用的模型。电脑关机、模型被移除或共享被关闭时，需先恢复相应条件。

由电脑识别时，手机按顺序读取录音片段，流式发送给选定的电脑，一条录音只提交一次识别。加密隧道按接收速度传输，不限制录音总长度。指定电脑和模型后，手机直接读取这台电脑的授权和在线状态。初次握手超时或不兼容时，手机会通过中转核对原电脑身份。手选模型的前台识别和后台转写都能以音频文件传输，沿用语音中转的单次请求大小限制。未收到识别结果的录音会保留在手机上等待重试。

在「语音助手 → 后台转写 → 灵敏度」选择高灵敏、标准或抗噪。展开「精细调整」可分别调节启动值、转写值、静音收尾和最长语音。预览使用最近 12 秒的音量，没有新数据时标为示例。预计段数仅供参考，取消会保留原设置。实时对话的模式和唤醒前文在「设置 → 实时对话」单独调整。启动阈值越低越灵敏。手机与电脑用同一段开始时的动态门槛判断有声和静音，整段峰值达到转写阈值、累计有声时间达标才保存。修改从下一段生效。常驻监听仍会使用麦克风，设置不改变唤醒词和实时通话。

后台转写沿用前台服务，在熄屏或离开助手页面后继续运行。关闭助手开关会停止并保存录音。实时对话和后台转写共用同一个麦克风，其中整句识别显示收音波形，流式识别显示实时文字。离开助手时结束实时对话，后台转写和已提交的电脑任务继续处理。

使用「投递模式」时，先在配对电脑选择人格、识别服务和播报服务。手机沿用该人格的持久对话。在「语音模型」可跟随配对电脑，也可以分别为识别和播报选择本机或已授权电脑上的模型。

在电脑的人格设置中填写唤醒词。语音助手已开启且页面可见时，手机会等待唤醒词。带本机模型的 APK 支持中英文唤醒词，也可通过配对电脑识别。说出唤醒词或点麦克风进入对话，结束或空闲超时后回到待机。离开此页仍会转写。

在「语音 → 唤醒前文」设置自动带入的条数，默认 6 条，可填 0 到 32。只有关键词唤醒后的第一句会使用此前 90 秒内的转写，切换角色沿用同一设置。填 0 可以关闭自动带入。需要更早的前文时，助手可在接收转写的电脑上按需查询升级后标记的手机后台记录。

使用投递模式时，手机和电脑共用角色对话。可以输入文字、加载更早消息，或在确认后清除两端的对话和上下文。点「停止本次播报」会停止当前声音，回复文字仍会继续生成。「播报静音」控制后续回复的声音。

Android 关键词监听在内存中保留开门前最近 950 毫秒，并容许活跃识别段中最多约 950 毫秒的低音量停顿。音量门限仍适用。预录片段中确认唤醒词后，手机可将门限前已经开始的命令接给实时识别。

电脑确认本机识别服务可用后，如果手机实际采样率无法用于实时识别，唤醒切换期间保留的语音会交由电脑本机识别。手机页面会短暂显示检查状态，并在服务就绪后自动更新。实时识别连接尚未就绪时，手机会暂存唤醒词之后的语音。连接建立后按顺序发送，尽量保留接在唤醒词后面的第一句。

关键词唤醒后的首句若切到电脑本机转写，手机最多保留 4 秒低音量预录，在超过现有音量门限后连同句首一起转写。收到首个有效识别结果后恢复普通预录时长。

手机精简包通过下方的导出脚本加入本机关键词唤醒。直接构建时，Gradle 的 `-PmobileWakeAar` 和 `-PmobileWakeModelDir` 需同时传入，运行库、权重和词表都会核对哈希。省略这两项的构建支持手动进入实时语音，以及通过已就绪的配对电脑转写识别唤醒词。 [官方 Android 运行库](https://github.com/k2-fsa/sherpa-onnx/releases/tag/v2.0.2) · [中英关键词模型](https://k2-fsa.github.io/sherpa/onnx/kws/pretrained_models/)

在测试模拟器构建并安装 `:app:assembleDebug` 和 `:app:assembleDebugAndroidTest` 的产物，传入 `-PmobileSlim -PmobileTestRunner=com.rabi.link.test.MobileAssistantInstrumentation`。执行 `adb shell am instrument -w com.rabi.link.test/com.rabi.link.test.MobileAssistantInstrumentation`。测试使用 Android 真权限和浏览器实际收音与播放，另以生成信号和测试夹具验证识别、模型回执与合成。需要隔离时按[手机测试包](#手机测试包)执行。

## 记录与设备

[全天记录整合](../../../docs/rabilink-all-day-recording.md)（实施中）：唯一 `RabiConversationService` owner 协调手机、眼镜与健康；旧独立本地音频/录像/设备状态 service 已移除，视频为普通 controller，音频使用统一 durable spool，健康 controller 受总许可与窗口限制。[记录界面](../../../docs/rabilink-mobile-recording-ui.md)区分当前源码与历史真机证据。视频仅停止后派生音轨，PC 仅转写能力及 worker 围栏已接入源码，不支持则 deferred；captureId 只读关联仅人工刷新 processedAt 最近24小时最多200条，无ID不猜。健康仅统一采集/状态、完整历史仍PC；打开应用只按用户已保存的记录开关恢复采集；开关关闭时不会开启记录（仍需麦克风权限；Android 限制开机直接启动麦克风）。源码已取消录音队列容量上限，仅在手机实际剩余空间不足时暂停；历史首次读取后缓存，文件变化才增量更新，不持续显示读取或更新提示。[电脑归档](../../../docs/mobile-recording-archive.md)强回执及远程历史、原音频回读校验通过后，源码才允许自动清理手机原件；普通转写或传输 ACK 不能触发清理。0.3.72-dev（75）已覆盖安装，记录页验收范围见下文；不能把局部界面验收视作所有硬件及归档链路通过。

[眼镜离线录像与实时预览](../../../docs/rabilink-offline-recording.md)：眼镜通过原生直播推到手机，手机本地预览、分段录像与回看；实现及真机验证进行中。

> 状态：实验应用。这里是 RabiLink 手机伴侣与内嵌眼镜前端的正式 Android 工程，同时保留小米健康、Rokid 和 ADB 高级诊断能力；部分硬件链路仍需真机验收。

这是 RabiLink 的 Android 端产品工程。用户只安装手机 APK；工程会同时构建随手机分发、由 CXR 工作流安装到眼镜的前端 APK。硬件探针保留在应用的高级诊断入口中，不再用 `examples/` 身份承载产品代码。

新增 `glass-video-app/` 独立录像组件，随手机调试包携带；自动安装尚未真机通过。开发前阅读[乐奇接入依据与排障](../../../docs/rokid-development.md)及其中的 Skill 入口。当前路线不采用 CXR-M，旧资料中的商务接入建议不再适用。

当前手机 APK 包名为：

```text
com.rabi.link
```

## 设备与眼镜

打开 RabiLink 的「设置 → 眼镜小组件」。右侧开关控制是否随手机启动眼镜端。点整行可以先排版，关闭开关也能编辑。首次连接请在手机上授权，保持 WLAN 开启，按提示安装或更新眼镜端。

点顶部四格图标对比组件样式。画布上方的「显示条件」分为全局和单个组件。运行会话逐条显示电脑和 Agent 来源。

- **Agent 待答**。手机收到发给 RabiLink 的新提问时，眼镜显示问题与前两个选项。若还有选项，右侧的加号和数字表示剩余数量。请在手机上回答或跳过，提交成功后当前提示收起。手机尚未收到的电脑本地弹窗不会出现在眼镜上。
- **任务完成通知**。从组件库单独添加，默认显示 5 秒。标准尺寸显示圆勾和会话名，大号增加电脑与 Agent 来源。多个会话完成时依次提示，无需同时添加 Agent 动态。
- **语音助手**。达到启动门槛后显示麦克风和音波，短暂停顿时保留，分段结束后隐藏。常驻监听期间不会一直亮。过短或过轻的片段仍会丢弃。新录音送去转写时，纸笔图标的笔尖轻动。收到结果后只显示转写原文，长句在设定时长内翻页。迷你或「仅图标」会隐藏原文。

精简版 `0.3.165-dev (168)` 内含 Rabi Glass `0.3.13 (24)`。点编辑页右上角的下载图标，在弹窗中核对版本并确认更新。「打开乐奇」只启动 App，进入首页的「工具箱 → 眼镜应用管理」核对眼镜上实际安装的版本。

在「自定义」复制开发说明，发给电脑 Agent 并附上需求。预览回复中的组件包，安装到手机组件库，再添加到眼镜布局并保存。同格式组件可独立更新。详见[组件示例与排障](../../../docs/rokid-glass-widgets.md)。

选中组件可切换迷你、小、标准、大或详细，上方预览即时变化。迷你自动精简内容，放大后恢复原来的选择。预览左侧的磁铁控制拖拽吸附，默认开启。

点预览上方的「显示条件」。亮度默认使用眼镜系统设置，可开启「跟随手机」同步手机亮度百分比，或手动调节 0% 至 100%。动画帧率上限可选每秒 15、30、60 帧，默认 30，硬件刷新率不变。

在「全局显示配置」选择「常驻」「组件触发」或「手机息屏」。想让眼镜只在手机息屏且有消息时亮起，选择「组件触发」并打开「仅在手机息屏时触发」。在「组件显示配置」里把提问和回复设为按需显示，其他组件设为常驻，跟随消息一起出现。每个组件可单独设置 1 至 30 秒，时间组件还可以选每分钟或每小时整点。用「效果试看」验证，点「完成」后再点对勾保存。

多行 Agent 列表贴底时向上展开。拖动期间暂停入场动画。

一个布局最多 16 个组件。可从组件库重复添加桌宠，分别选择人格和气泡模式，在「已添加」按编号和名称查找。旧版眼镜 API 17 只支持默认桌宠。先更新眼镜，再验证多桌宠、缩放和多行会话。

组件库和已添加列表每排四个，超出时在列表内上下滑动。长按组件拖入预览，轻点可直接添加或调整。添加「桌宠」后，左侧选在线电脑，右侧选已启用虚拟形象的人格，分别选择气泡和形象大小，点右上角对勾保存。还没有可选人格时，先在选中的电脑上给人格配置形象并启用，再点刷新。连续点刷新会合并请求。刷新失败时保留这台电脑上次成功加载的列表。手机预览使用形象首帧和示例台词。关闭眼镜或移除组件会停止后续加载。

桌宠支持「仅形象」「简易气泡」「桌面样式」。简易气泡在形象旁边显示单行台词。桌面样式使用带指向的圆角气泡，靠上时在形象下方，其余在上方。两种样式沿用同一台词和过期时间。「形象大小」独立可选 36、48、64、80，默认 48。迷你尺寸也保留气泡。

桌宠复用人格的待机台词、气泡开关和停留时长。空闲时每隔 4 到 6 分钟独立抽取一句，过期不补播。桌面随机选择的原句和时刻目前没有通过手机通道传递。已知会话的工作和结束事件按电脑及人格匹配，自定义工作范围缺少匹配信息时跳过。PNG 序列按动作抽取至多 6 帧，单文件 GIF 和 WebP 只用首帧。手机异步缩放后缓存，眼镜按内容摘要确认缺失资源，分片接收。缓存命中后按事件播放。

当前适配乐奇眼镜。开启随手机启动并授权后，RabiLink 先静默连接乐奇服务。如果服务没有响应，在 RabiLink 首页或眼镜编辑页处于前台时自动打开一次乐奇 App 并重连。眼镜蓝牙未连时等待恢复。安装失败会单独提示，服务已连接时不会重复打开乐奇。

预览框标出眼镜能显示的 480 × 640 区域。中间的标线只作参考，组件可以居中、重叠，也可以拖到框外。眼镜只显示框内部分。找不到组件时，在「已添加」选中它，点「移回屏内」。点垃圾桶可以移除，误操作可撤销。

眼镜连接后，点预览右上角的「实时」，边拖边看眼镜里的位置。关闭「实时」后，眼镜恢复已保存的布局，手机保留当前草稿。满意后点右上角对勾保存。离线保存的布局会在下次连接时同步。

「Agent 动态」可只显示数量，或每页显示 1 至 5 条运行会话。按尺寸自动选择行数时，大显示两条，详细显示三条。常驻时，确认空闲显示 0，等待同步显示短横线。可固定首页，或每 3、5、10 秒翻页。提问和回复仍短暂出现。「语音助手」显示状态变化和最新识别结果。桌宠开启气泡后，长台词在气泡内滚动，到期消失。设备图标内的竖向电池从下往上填充，右侧显示百分比。充电或充满后仍接电时，电池内的闪电会轻移。手机保存后会单独提示眼镜同步结果，移动组件时其他组件继续显示。

在「组件库」或「已添加」点放大镜即可搜索。搜「电量」可分别添加手机和眼镜电量，支持同时常显。眼镜读取本机电量，手机在连接心跳中按变化同步电量。轻点预览左下角可对比单绿与全彩，再点恢复自动。按已识别的眼镜型号适配，未识别时按单绿预览。语音沿用手机服务，轻触可打断支持的回复播报。

## AIUI 角色设置

打开「设备」页眼镜卡片右上角的菜单，进入「AIUI 设置」，可选择角色所在电脑、当前角色和预载 Skill。角色不改变连接权限；未绑定也能调用接口。设备配置只保存于连接登记的 PC，选择其他 PC 角色后，工具和聊天记录使用角色来源 PC。手机通过同一个通用 Manager 传输调用配置、接口与记录，复用局域网 → P2P → 中转连接；派发后不换线路重放。源码回归与 APK 构建已验证；安装、实际线路、路由自动唤醒及 Rokid 模型续推理仍需真机验收。详见[AIUI 实现与边界](../../rabilink-aiui/docs/persona-agent.md)及[通用接口传输](../../rabilink-aiui/docs/generic-api-transport.md)。

手机通用 Manager 连接使用 PC 的统一 `bootstrap-application` 合同，`manager`、`speech` 和 `resources` 都签名同一个 `rabi-application-bootstrap-v1` 域。首次连接不需要已有 Manager 授权缓存；未知接口仍经同一连接传输，不增加逐接口授权。签名回归直接调用真实 PC Tunnel Runtime，校验源身份和过期请求；线路与设备接收仍需真机验收。

眼镜设置中的“手机直连 / 眼镜配对”由现有手机连接服务启动本机桥。AIUI 使用手机显示的地址与五分钟配对码取得短期连接凭据。手机为眼镜保存独立密钥，使用实际眼镜设备凭据登记最多 45 秒的 PC 委托；原生 Agent session、领取、回复与普通接口都保留眼镜源身份。桥提供缓冲 HTTP、流式/SSE 和原 WebSocket 升级，不重放已派发写入。协议回归使用真实 PC 加密握手和 socket；当前 HTTP 地址是开发入口，生产 HTTPS/域名白名单及实际眼镜网络访问仍待验收。

## 皮肤与外观

打开「设置 → 皮肤与外观」，选择跟随系统、浅色（清透青）或深色（夜幕青）。选择立即生效，重启后保留，仅影响本机。记录、时间线、消息、设置、原生弹窗和系统栏使用同一皮肤；视频画面区域保留深色背景。

常用操作使用统一的矢量线框图标。仅图标控件保留朗读标签和至少 48dp 触摸区域。底部标签显示图标与名称。设置首页按外观、记录设备、连接电脑、语音消息、诊断和高级工具分类，连接表单与诊断默认收起，首次连接时展开表单。设备工具分为两行，适配窄屏。

手机默认打开首页。点底部「消息」搜索会话，打开语音助手、角色聊天或消息记录。长按会话可置顶／取消置顶、标记已读／未读和复制会话 ID。置顶会话显示在列表顶部，保留最后消息摘要、时间和未读角标；取消置顶后回到按最新消息排序的普通列表；未读角标和本机置顶状态在重开后保留。同名角色旁会显示来源电脑，下一行显示最新消息摘要。长按会话可查看目标电脑与路线。三列头像区自 Android `0.3.71-dev`（74）起改为完整会话行。

色值在 Android 构建时由 `scripts/generate-mobile-theme.mjs` 从 WebGUI 的 `ribiwebgui/src/themes/{light,dark}/tokens.css` 生成，产物位于 `app/build/generated/mobileTheme/`，不要手改。移动端暂不导入 WebGUI 自定义皮肤。

动效值在 Android 构建时由 `../shared/motion/generate-motion.mjs` 从 `../shared/motion/motion.json` 生成，产物位于 `app/build/generated/mobileMotion/`，不要手改。原生壳通过 `RabiMotion` 读取 `RabiMotionTokens`，系统「移除动画」开启时停用位移与缩放；触觉只在确认类动作出现，并跟随系统的触摸反馈开关。

布局值在 Android 构建时由 `../shared/layout/generate-layout.mjs` 从 `../shared/layout/layout.json` 生成，产物位于 `app/build/generated/mobileLayout/`，不要手改。`RabiMobileUi` 的圆角、字号与间距读取 `RabiLayoutTokens`，不再逐处写字面量。

记录与设备卡片内的操作间隔为 8dp，皮肤预览与选择按钮间隔为 12dp。底部导航统一保留外侧留白与选项间距，仅当前页面显示青色底，触摸区域不小于 48dp。

## 当前产品主线（2026-07-20）

本工程现在同时构建一个手机伴侣和一个眼镜前端：

```text
眼镜 com.rabi.link.glass
  <-> 只传音频/媒体和状态
手机 com.rabi.link
  <-> 保存 Relay、目标 PC、cursor 与眼镜设置
RabiLink Relay
  <-> Rabi PC 眼镜消息端完成 ASR、TTS、Agent 和动作门
```

- 眼镜默认入口是 `GlassAudioClientActivity`；`glass-app/` 是眼镜应用模块，眼镜主链只负责音频、媒体、状态与 HUD，不在本地运行 ASR/TTS。
- 在「消息」页点「消息记录」，打开所选电脑与角色的历史。记录页的「全天记录」打开消息与画面采集时间轴，「本机采集」可控制或回看手机采集。录音按页加载，离开页面会停止读取这页历史，后台收音继续。记录设备也可从设置直达。对话右上角的「电话」使用会话所属电脑和路线进行语音对话。当前为轮流说话，挂断后迟到回复保留为消息。详见[手机语音通话](../../../docs/mobile-voice-call.md)。
- 重开「消息记录」时，默认的「Agent 间投递」可先显示手机私有缓存中的会话标题和时间，最多 30 条，保留 24 小时。连接电脑并通过核验后即可打开会话。所选电脑保存新记录时，可见的会话列表会自动刷新。
- 本轮录音修正正在实施，尚未完成测试、部署或真机验收：Android 按 PC `MicrophoneConfig` 的 100 毫秒帧、1500 毫秒内存预录、启动/延续双阈值、自适应噪声、最短累计有声、尾静音及最长段规则切句，仅将声学有效段保存并调用 PC 转写，不在手机运行 ASR 或声纹。ASR 空文本不等于声学无效。暂停 `finish` 使用正常最短有效门槛，不能等同于 PC 可使用 `min=0` 的停止路径。旧 Agent 音频流仍使用受限 `audio-streams/rabilink/start|chunk|stop` 合同与冻结 `routeProfileId`，不是新录音全量上传的要求；仅转写策略与 PC 能力/worker 围栏已接入源码，最终回归仍待，不支持时 deferred，不能降级为 Agent 投递。启动请求分别提交稳定 `source_device_id` 与临时 `stream_id`，普通回复只回稳定设备，不会发给带音频后缀的流 ID。`/api/rabilink/speech/messages` 只保留兼容与调试用途；需要播报时再由 Rabi PC TTS 合成并以 PCM 发回。
- 眼镜 HUD 使用“连接 / 聆听 / 上传 / 播报 / 暂停 / 异常”状态角标。手机通过同一条有序 Classic BT 通道发送 `PLAYBACK_BEGIN → PCM → PLAYBACK_END`；眼镜必须先在主线程确认暂停采集，播放线程才接受 PCM，避免 TTS 开头被麦克风回录。它会核对消息 ID/PCM 长度，并且只有 `AudioTrack` 播放头到达 marker 后才回 `played` 并恢复聆听；Activity 销毁会把未完成播放明确回为 `playback_failed`。旧版没有 BEGIN/END 的 PCM 仍可兼容播放，但不会冒充已确认播放。
- 照片已接入消息附件上行。视频新增 [手机到电脑直连接入](../../../docs/rabilink-direct-video.md)：手机真机数据通道已验证，眼镜 Phone SDK 蓝牙连接仍失败、未出帧；普通精简包不含视频 SDK，显式视频构建才启用此入口。视频不经过 Relay，不启用 TURN 兜底。
- 角色头像通过 Manager 的受控头像接口提供给 Relay；手机只缓存 Relay 代理的二进制和不透明版本号。会话元数据和本地消息缓存先立即渲染，头像再独立异步加载，并明确显示加载中、缓存校验中、旧缓存或不可用。头像变化由 `persona_avatar_changed` SSE 事件只刷新对应角色；前台重连后的列表读取仅作恢复，不以轮询作为正确性机制。
- 头像刷新失败后的短暂重试间隔内，手机仍可从磁盘恢复上一张头像。保存新头像时，磁盘缓存按最近读写时间淘汰旧条目，最多保留 128 张，占用上限为 32 MiB。
- 电脑长期保存、ASR 设置和语音助手的模型机器选择先显示当前连接上次读取的电脑名单，再后台刷新。名单最长保留 24 小时，在线状态、选择和保存使用本次成功读取的目录。
- `RabiConversationService` 持有消息 cursor、通知和手机/眼镜 I/O；发送目标在入队时固定，切换会话不会把排队消息改投给别人。手机录音由独立 `RabiPhoneAudioCapture` 管理 WakeLock、卡死检测、受控重启和运行指标。录音回调只进入有界接收队列，本轮修正要求先在内存完成声学判定，仅将有效段交给独立单写线程写入手机私有 `audio-spool`，纯静音和不满足最短有声条件的段不落盘（实施中）：按 5 秒/160 KiB/输入状态边界动态封口，`.partial` 经 fsync 后原子改名；每段有稳定单调序号、起止时间、字节数、SHA-256、来源、Route 和上传状态。网络与上传在另一执行器处理，不阻塞采集；只有 PC 回传匹配的 `sequence + chunkId + accepted_bytes + sha256` 后才确认传输；新记录分片不按旧传输保留期限自动清理，自动滚动删除尚未实现。文字、控制、媒体以及 `delivered/played/playback_failed` 回执也各自先写磁盘。
- 设置由 `AllDayRecordingSettings` 提供一个持久化真源：音频/音视频/仅健康、手机/眼镜来源和运行暂停分别配置。切到眼镜模式时先暂停手机麦克风；只有真实眼镜蓝牙连接事件到达后才启动眼镜 PCM，连接前或断线后保持暂停并显示原因，不会静默回退成双路采集。运行卡片由服务广播事件刷新，显示连接、目标 Route/角色、采集、眼镜、可靠队列和最近错误，不运行一秒一次的业务状态轮询。
- 本轮回看修正要求事件列表和时间轴显示全部已保存录音，不以 ASR 非空文字筛选。有效段在仅本地、待转写、处理中、失败及空文本状态均可回放；失败应显示原因，空文本不作为删除或隐藏依据。历史已存录音保留，不批量删除。仅调用 PC 转写，不把录音有效性交给 ASR 文本决定；此修正仍待测试与设备验收，断网或 PC 离线不得冒充实时成功。
- 用户可设置“由 Agent 角色综合决定 / 偏安静 / 均衡 / 偏主动”。该值作为明确偏好 observation 可靠入队，并附在手机文字、控制、媒体和音频流元数据中；App 与 Relay 不把它解释成固定介入规则。最终不打扰、准备、提示、建议、请求确认或行动仍由 PC 状态/情景上下文、Route 安全边界和目标 Agent 角色共同决定。
- 手机私有可靠队列使用 fsync 后原子替换；启动时清理未完成临时文件，坏 JSON、缺失媒体二进制等毒化项目移入隔离目录并给出可见错误，后续队列项目仍可继续发送。
- AIUI 暂停新增功能，旧 ASR/TTS 探针只保留为历史调试入口。

眼镜端构建产物仍由手机 APK 的 CXR 工作流安装，用户只需安装一个手机 APK。

本轮后续完整性修正仍在本机构建，尚未部署验收：完整有效段须通过 `expectedBytes` / hash 校验及 `prepared` / `committed` 门槛，partial 保留 `deferred` 而不自动 ASR。视频派生音轨使用同一 splitter，以源偏移确定稳定事件 ID；v2 冻结 policy，legacy complete 保留，legacy incomplete 需显式恢复。空闲参数在 100 毫秒边界采用，活动句参数冻结；事件时间由首帧锚定的 sample clock 推导，不在结束时用 wall clock 反算。早期已部署包的 179 项单测及使用 205 条录音的可见性／分页夹具测试不覆盖这些后续修改，详见[切句与恢复合同](../../../docs/rabilink-mobile-recording-ui.md#录音事件拆分)。

诊断须区分采集健康与有效段落盘，见[移动音频健康证据](../../../docs/mobile-audio-health-evidence.md)。需要诊断常驻录音健康度时，可选运行：

```powershell
.\scripts\Test-RabiMobileDurableAudioSoak.ps1 -Serial <adb-serial> -Mode Offline -DurationHours 24
.\scripts\Test-RabiMobileDurableAudioSoak.ps1 -Serial <adb-serial> -Mode Online -DurationHours 72
```

本轮声学过滤验收须使用包含有效声音与静音的已知输入；纯静音期间落盘序号不增长是预期，不能据此判定采集停滞。断网保存验收以手机私有 `state.json` 的 `lastWrittenAt/nextSequence/rejectedBytes` 为证据，联网验收再同时要求 `lastUploadedAt` 和 RabiSpeech 序号推进；脚本只读取元数据、文件计数、服务状态，不读取 token 或 PCM 内容。`Start-RabiMobileDurableSoak.ps1` 可顺序运行 24 小时断网与 72 小时联网，并把原网络开关状态写入本机证据目录后在 `finally` 恢复。每个阶段的 `run.json` 保存固定 deadline，同一目录重启脚本会续跑剩余时长。短时故障注入使用 `Test-RabiMobileDurableAudioFaults.ps1`，不能替代这两段长稳结果。

每台安装首次运行时生成自己的稳定 `rabi-phone-*` 设备 ID，重连沿用稳定音频流 ID，并在建立音频流时一并上报 Android 设备型号；多台手机会自动登记到 RabiSpeech，语音服务页面以“型号 + 稳定 ID 后缀”区分它们，后来连接的设备不会抢占已选择的输入。多台可同时在线，但只把用户选中的一路送入 VAD/ASR；所选设备短暂离线时保留选择，网络恢复后自动续接。

新 `AllDayRecordingSettings` 统一 `mode=audio|video|health`、`source=auto`（音频自动选源；音视频固定眼镜）、`processingPolicy=local_only|transcribe|agent`、`running/healthEnabled/uploadEnabled/autoResume/windowStartedAt`。升级默认 `running=false`；默认转写策略不会自动开启录音。0.3.57-dev（60）移除了进入应用时自动启用记录的旧行为。聊天目录更新保留旧记录原始归属；没有角色归属的旧消息仍在原旧记录分组显示，不会自动划入新选择的角色。旧启动语音开关不再作为第二份采集真源；`autoResume` 保存用户开关；`running` 表示本次采集请求，运行失败不会取消保存的开关。关闭记录取消自动恢复。开机广播恢复后台服务并提供通知入口；应用进入前台且已有麦克风权限后恢复记录，避免绕过 Android 的开机麦克风限制。系统或厂商禁止自启动时需要允许应用自启动；不会强行弹出界面。

本轮正在将旧全量保存路径改为 Android 声学切句后仅保存有效段；持续采集不等于持续保存，预录仅在内存保留。以下可靠存储与恢复规则针对已接受的有效段和已有历史分片，不要求静音持续落盘。录音设备不按零点或固定 24 小时重启；分片由时长、大小、输入/Route 切换、暂停、播放抑制、进程停止等边界触发。崩溃后启动扫描残留 `.partial` 及其归属 sidecar，偶数字节分片原子封口并保留原序号；归属缺失、metadata 损坏、PCM 缺失或 SHA 不符会将关联文件一起隔离、写带稳定 ID 和相邻序号的 gap，再继续后项。隔离区计入存储水位且不会自动删除，只能在“录音与转写”页由用户确认清理。来电/麦克风占用、卡死退避、播放抑制、写入背压和存储不足也写本机轮转审计。传输队列仍有容量与剩余空间水位；新记录即使 ACK 也不按旧传输保留小时自动回收。未确认或隔离分片不自动删除，无法落盘时累计 `rejectedBytes` 并显示缺口；自动滚动删除及全天容量管理仍待完成。断网时上传线程休眠而声学有效录音继续落盘，联网后按本地序号逐段切换到该分片自己的来源/Route 流补传。RabiSpeech 的本机持久幂等账本以稳定设备、chunk ID、字节数和 SHA-256 记录处理结果；即使 ACK 响应丢失并重启 RabiSpeech，重放也不会再次送入 ASR。

手机首页现在还提供“智能手表 / 手环”配置页：可选择 Health Connect 或“小米运动健康（PC ADB Companion）”，并设置稳定设备 ID、同步/回看周期、心率高低阈值、告警冷却和睡眠状态告警。Health Connect 来源同时采集心率、睡眠和步数；步数按本地自然日聚合当天累计值并使用与分段无关的稳定 ID，同一天的回看重读会被下游按 ID 去重，不会重复累加，也不参与心率/睡眠告警。已取得的小米认证秘钥使用 Android Keystore AES-GCM 加密，仅保存在手机。Health Connect 优先使用手动、启动恢复或平台事件；小米 ADB Provider 没有可靠变更通知，因此用户显式启用的 PC Companion 保留低频轮询，默认按手机配置的分钟级周期运行。PC Companion 由唯一 `RabiRouteHost.exe` 下的 Manager 插件和 generation process lease 持有，动态 READY 身份经 `/meta` 与双 header 围栏，不创建登录计划任务，也不保存或猜测 Manager 端口。结构化样本经 Relay 或可信本机 Manager 进入 RabiRoute 健康时间线，不写入普通聊天账本。完整说明见 [`../../docs/rabilink-wearable-health.md`](../../../docs/rabilink-wearable-health.md)。

### 首次使用与失败引导

- 首次打开进入登录页。0.3.178-dev（181）默认连接官方中转 `https://rabiroute.cottongame.com`，直接输入账号和密码即可登录。自建中转用户可展开「服务器设置」填写 HTTPS 地址，点「恢复默认」可切回官方中转。修改地址后需重新输入密码。账号有多个可用应用时选择其中一个。验证通过后才能进入首页、记录、消息和设置。
- 退出登录后保留上次登录的服务器地址。要换服务器，退出登录后修改地址并重新登录。已验证的账号在短暂断网时可以查看本机消息。服务器确认当前登录失效后，应用会返回登录页。
- 旧版已保存服务器连接的手机，升级后会用原连接验证所属账号并自动登录，沿用原应用和电脑选择。验证失败时留在登录页，可以重试旧连接或输入账号和密码。
- 已验证的连接可在下次启动时恢复。登录后的“连接与电脑”可以选择当前应用下的 Rabi PC。
- 页面顶部只汇总当前状态；某个输入失败时，失败原因、应填内容、获取位置和修复动作会紧贴在对应输入框下方，不再让用户去独立的“为什么”区域对号入座，也不再只依赖短暂 Toast。
- 常用输入、选择器和按钮使用统一的 Rabi 移动端组件尺寸；设备 ID、受控轮询/回看窗口、模型与阈值等工程参数默认收进“高级设置”。
- 健康页优先推荐 Health Connect，设备 ID 和来源名称可自动生成。“保存并启用”会先检查 RabiLink、系统 Health Connect 能力或小米密钥；条件不足时只保存草稿，不会误报同步成功。
- Rokid 页面默认只显示六步连接向导：自动环境检查、手机权限、Rokid 安全授权、连接、安装眼镜端和启动。SDK 状态矩阵与运行日志默认收起；授权、安装等无法静默代办的步骤会在页面内解释系统限制。
- 测试中心、RabiRoute SDK、小米 BLE/云、Provider 边界和 OAuth 页面统一使用 Rabi 视觉组件。它们被明确标为高级诊断，原始日志默认收起，普通用户不需要通过这些页面完成首次配置。

### 日常聊天与导航

发给角色的文字在主机记录后显示「主机已接收」，在主人格确认接收后显示「已送达」。投递结束时如果缺少主人格的回执，手机显示「送达待确认」。重新联网后按原消息编号核对尚在处理的投递。

- Agent 发来提问时，点选项即可提交给原会话。也可以在最后的输入框填写答案，再点下方的「发送」或按键盘发送键。点「跳过问题」会通知原会话。

- 消息页顶部显示登录账号的头像和昵称，未设置昵称时显示账号名。点按昵称下的状态可选在线、离开、忙碌或请勿打扰。RabiLink 服务器按账号保存状态，同一账号在不同设备上读取同一份资料。断网时显示上一次读取的资料。
- 点按消息页顶部或自己消息旁的头像打开「个人资料」，可更换头像并编辑昵称。保存后，同一 RabiLink 账号在手机和电脑上使用同一份资料。面板底部可退出登录，退出会停止这台手机的 RabiLink 连接和全天记录，并清除本机保存的连接凭据。
- 搜索栏常驻，列表行显示头像、名称、最近消息、时间和未读数。长按会话行可打开会话操作。聊天顶部显示对方名称与语音通话入口。同一发送方相隔不到 5 分钟的相邻气泡收紧圆角和间距，头像只在组首显示。等待发送、正在发送和失败的消息单独显示。聊天时间集中在分隔行，跨天或停顿满 30 分钟时显示。列表和聊天内统一显示 `17:35`、`昨天 17:35`、`12/09 17:35` 或 `2025/12/09 17:35`。目标确认送达后收起送达提示。输入框下方提供图片和文件快捷入口。返回时恢复原搜索和列表位置。
- 消息界面随聊天记录的实际变化更新。角色头像按版本缓存，准备新头像时继续显示上一次成功读取的图片。

- 设置页的“电脑与 Agent 设置”在浏览器打开 Relay `/manage` 管理首页，不会直接进入手机当前选择的 PC。先登录 Relay 管理账号，选择目标电脑，再进入该电脑的 WebGUI 配置其支持的 Agent 模型、会话等；浏览器登录与手机移动端登录码不是同一授权。Skill / MCP 配置及加载需要实际 Agent 宿主支持，手机当前不提供直接管理，也不因打开网页就表示工具已生效。此项仅修正文案与引导，不新增手机端 PC 设置副本、不扩大移动代理权限；尚未完成本轮 APK 构建和真机页面验收。

- 消息页汇总当前 RabiLink 应用连接内各台电脑的角色和会话，包含未配置或暂时禁用手机聊天的角色。会话按所属电脑投递，入队时固定目标。离线电脑使用上一次读取的角色资料。角色配置、名称和头像以所属电脑为准，同名角色通过电脑和路线区分。
- 角色聊天页在名字下方显示角色所在电脑的在线状态、电脑名和所绑定会话的工作状态。查询异常会说明原因，例如主人格会话未配置、会话找不到、Agent 无法连接或查询超时。
- 会话行保留两行布局：左侧头像，左侧角色名与最后消息摘要，右侧消息日期或时间和未读数；同名角色额外显示电脑名 · 路线名。头像独立异步加载，已读位置仍按路线保存。系统返回和页内“返回”都回到原列表位置。
- 每个会话独立保存草稿和已读位置。打开一个角色不会清除其他角色的未读；旧版无 Route 消息只迁移到一个确定会话。
- 普通聊天不再放“角色下拉”和“配置助手模式”。知道字段时在设置/远程 WebGUI 的对应位置修改，不知道字段名时从设置进入独立配置助手。
- 全天记录 owner 维护唯一常驻状态通知，点击回记录入口；最新回复使用独立可清除的普通消息通知，点击直达对应 `routeProfileId` 聊天，不覆盖采集状态。
- 默认字号下，单行输入框和发送按钮的可见高度均为 43dp；输入框和发送按钮仍保留至少 48dp 的触控高度。长消息自动换行，最多展开五行。文字与媒体展示等待发送、正在发送、已交给 Rabi PC 或具体失败，不把入队误报成送达。

模块化重构说明见 [`docs/rabi-link-probe-merge-plan.md`](docs/rabi-link-probe-merge-plan.md)。

消息列表将时间和未读数放在右侧，置顶区与普通列表分开；底部选中态只强调图标。设置使用单个圆角分组列表和紧凑连接状态卡，连接状态来自实际电脑状态。

## 当前可用性结论

小米链路目前不能按“已完全打通”处理。已能稳定作为证据探针使用的是 BLE/公开 GATT 检测、Health Connect 空结果验证、小米 Provider 权限边界验证，以及小米健康本地 Provider 的最近一次心率读取尝试；历史/全天心率列表仍没有稳定的普通 APK 后台 API。前台滑动图表和 logcat 路线只能作为诊断证据，不是最终产品 API。

历史 AIUI 会把眼镜网络包通过蓝牙透明代理到手机 App；该路径现已暂停产品开发。当前原生 App 主线由手机明确充当眼镜后端，但手机仍不接管 Agent、统一账本或 PC 配置真源。

Android `RabiRouteSdk` 已提供便携设备首版契约：`publishPortableObservation` 把手机、手表或其他设备的记录优先输入写入 Relay，`getPortableMessages` 按 `deviceId` / `deviceKind` 和独立 cursor 读取广播或定向消息。当前 APK 仍是手机伴侣与接口探针，不会偷偷启动麦克风，也尚未实现 Wear OS Data Layer 常驻转发。完整边界见 `../../docs/rabilink-phone-edge-hub.md`。

Rokid ASR/TTS 的最新资料结论见 `docs/rokid-asr-tts-communication-research.md`。当前判断是：Rokid Glasses 普通第三方 APK 不能假设可直接调用系统 ASR/TTS；OpenVoice/RokidAiSdk 有 ASR/TTS 协议但需要语音接入产品凭证；更可行的 RabiLink 路线是用 CXR-M/CXR-L 做眼镜 IO 和显示，把 ASR/TTS 放到手机、电脑或云端，再把文本和结果推回眼镜。

## 单手机 APK 原则

Rabi Link 只让用户安装一个手机 APK，正式手机包名只有 `com.rabi.link`。小米、Rokid 和后续设备都作为 APK 内部模块接入；记录页统一采集开关与时间线回看，右上角进入记录设备，消息页负责会话与聊天；设备连接负责 Rabi PC、健康消息端与眼镜授权，高级接口测试集中在独立诊断中心，各模块把结果写成统一 `ProbeResult`。

`modules/rokid/`、`modules/xiaomi/` 只是源码目录和 Java package 边界，不是第二个手机应用包名。Rokid 的 Glass3 / CustomApp 验证存在一个内置眼镜端测试 APK，包名为 `com.rabi.link.glass`；它是随手机 APK 打包、运行时交给 Rokid SDK 安装到眼镜侧的测试负载，不是用户需要单独安装的第二个手机 APK。

### 手机测试包

- 日常验收在模拟器或专用测试机上沿用 `com.rabi.link`。个人手机只按已授权的范围、用兼容签名和版本覆盖更新，保留应用数据。签名不兼容或测试需要清空数据时，改用模拟器或测试机。
- 确需并装以隔离硬件验收时，复用现有隔离包。`-PvideoAcceptance` 对应 `com.rabi.link.videoacceptance`，显示「Rabi 视频测试」。`-PmobileAssistantAcceptance` 对应 `com.rabi.link.assistantacceptance`，显示「Rabi 语音助手测试」。单次构建只用一种隔离参数，instrumentation 包名在对应应用 ID 后加 `.test`。
- 安装前记录目标设备、已有包名和本轮安装的包。通过、失败或中止后，先收集证据，再卸载本轮临时安装的隔离包和 instrumentation 包，用 `adb shell pm list packages` 回读。设备离线时将清理记为待完成。已有包及其数据按用户确认的范围清理。

## 当前模块结构

验证 Agent 事件时，在同一局域网构建并安装隔离应用和测试包，构建参数为 `-PmobileSlim -PmobileAssistantAcceptance -PmobileTestRunner=com.rabi.link.test.AgentEventsInstrumentation`。在仓库根目录运行 `node --import tsx apps/rabi-mobile/android/scripts/Test-AgentEventsOnPhone.mjs <设备序列号> <电脑局域网IPv4> <手机局域网IPv4> both`。测试使用临时密钥和测试会话，分别检查局域网直连与点对点通道是否收到订阅就绪、目录变化事件，并回读为进行中。局域网协商沿用授权设备的签名和加密信令。测试结束后按上面的步骤卸载两个临时包。

多台电脑同时连接时，Agent、聊天和眼镜视频共用进程内的一次 WebRTC 初始化。验证时使用上文的独立测试包，将运行入口设为 `-PmobileTestRunner=com.rabi.link.test.MobileUxInstrumentation`。执行 `adb shell am instrument -w -e webRtcStartupOnly true com.rabi.link.assistantacceptance.test/com.rabi.link.test.MobileUxInstrumentation`，看到 `12 passed` 和返回码 `-1` 即通过。测试只创建和释放连接工厂，不接入真实会话或麦克风。

- `bridge/`：单 APK 内部桥接模型，包含 `DeviceModule`、`Capability`、`ProbeResult`、`BridgeEvent`、`RabiLinkStorage` 和模块注册表。
- `modules/xiaomi/`：小米手环 / 小米运动健康能力模块，包含独立 `XiaomiProbeActivity` 测试页、BLE 探针、Health Connect、小米云、小米 Provider 和相关 Android 组件；BLE 扫描生命周期和 GATT 连接由 `XiaomiBleProbeController` 归口，BLE 扫描结果缓存和设备列表映射由 `XiaomiBleScanResults` 承接，GATT 服务枚举、公开特征读取队列和心率通知订阅由 `XiaomiBleGattProbe` 承接，BLE 标准服务/特征 UUID 由 `XiaomiBleProfiles` 管理，广播、设备名/地址、心率字节和特征值格式化由 `XiaomiBleFormatter` 承接；Health Connect 前台授权、设置入口、复制结果和页面日志由 `HealthConnectActivity` 承接，前台最近 24 小时心率结果行渲染由 `HealthConnectForegroundHeartRateProbe` 归口，前台/后台共用心率读取和样本归一化由 `HealthConnectHeartRateReader` 归口，后台广播入口由 `HealthConnectReadReceiver` 承接，后台读心率/睡眠/步数由 `HealthConnectBackgroundProbe` 归口，Health Connect 时间/时长格式化和心率样本模型由 `HealthConnectFormat` 归口，后台心率 JSON 落盘由 `HealthConnectResultStore` 承接；小米云 prefs key、intent extra、文件名和 MIME 类型统一由 `MiHealthCloudContract` 管理，OAuth 页面按钮、授权回调和服务启动由 `MiHealthOAuthActivity` 编排，OAuth 表单控件和输入规范化由 `MiHealthOAuthForm` 承接，授权 URL 和回调参数解析由 `MiHealthOAuthAuthorizationUrlBuilder` / `MiHealthOAuthCallbackParser` 承接，OAuth 配置、token 保存、状态文本和云拉取 Service Intent 由 `MiHealthOAuthSettingsStore` 归口，云拉取请求参数由 `MiHealthCloudProbeRequest` 解释，最近一次结果和 raw 证据目录由 `MiHealthCloudArtifacts` 归口，云拉取 Intent/defaults 由 `MiHealthCloudProbeIntents` 构造，云拉取通知由 `MiHealthCloudNotificationPresenter` 生成，SDK/HTTP 超时由 `MiHealthCloudCallRunner` 统一执行，小米云 SDK 的 data source / dataset 分页由 `MiHealthCloudSdkPageRunner` 执行，raw HTTP 请求取证由 `MiHealthCloudRawHttpRecorder` 承接，raw 响应文件清理/落盘由 `MiHealthCloudRawHttpFiles` 归口，raw 响应 JSON 摘要由 `MiHealthCloudRawHttpSummary` 归口，本次探针的 source/page/error/point 缓冲和 SDK DataPoint 归一化由 `MiHealthCloudResultAccumulator` 管理，云结果 JSON/Markdown/log/自动 ZIP 落盘由 `MiHealthCloudResultStore` 承接，云结果 Markdown 报告结构由 `MiHealthCloudMarkdownReportRenderer` 渲染，Markdown 摘要统计由 `MiHealthCloudMarkdownStatsRenderer` 计算，Markdown 点位值/转义/时间展示由 `MiHealthCloudMarkdownFormat` 归口，ZIP 证据包由 `MiHealthCloudZipExporter` 写出，时间格式化由 `MiHealthCloudTimeFormatter` 统一处理，最近结果的查看、复制、分享和保存流程由 `MiHealthCloudResultActions` 编排，JSON 摘要解析由 `MiHealthCloudJsonSummaryAppender` 承接，下载目录写入由 `MiHealthCloudDownloadExporter` 承接，系统分享 Intent 由 `MiHealthCloudShareSender` 承接。
- `modules/rokid/`：Rokid 眼镜手机侧探针，已接入 CXR-L `client-l:1.1.0`，提供授权、连接、CustomView、音频流、拍照、设备信息和亮度/音量测试入口，并包含只读状态同步服务。

Rokid 模块职责表：

| 文件 | 职责 |
| --- | --- |
| `RokidGlassModule` | 暴露 Rokid 模块和能力列表。 |
| `RokidProbeActivity` | 动作回调、Android 授权回跳和结果记录编排。 |
| `RokidProbeUi` | 页面布局和按钮列表。 |
| `RokidAuthorizationFlow` | Rokid 授权请求和回调解析。 |
| `RokidCxrController` | CXR-L 调用门面：连接、CustomView、音频、拍照和设备控制。 |
| `RokidCxrCallbacks` | 安装 CXR-L link、CustomView、audio、image 回调。 |
| `RokidCxrLinkState` | 保存 CXRLink 和眼镜蓝牙连接状态。 |
| 眼镜状态协调（原独立 service 已移除） | 由唯一全天记录 owner 协调设备状态回调，不再自行发布另一条常驻通知；真实电量、充电与断线行为仍需本轮设备验收。 |
| `RokidAudioCapture` | PCM 音频缓冲和字节统计。 |
| `RokidAudioStore` | 音频 WAV 证据保存。 |
| `RokidPhotoStore` | JPEG 证据保存。 |
| `RokidProbeDefaults` | 探针默认参数：音频通道、拍照尺寸、JPEG 质量、亮度/音量和 Hello 文案。 |
| `RokidProbeEnvironment` | 环境诊断。 |
| `RokidProbeText` | CustomView payload、token 和设备信息文本格式化。 |
| `RokidProbeReport` | 页面报告和统一结果日志。 |
| `RokidReportClipboard` | 日志复制。 |

首页是普通用户入口；设备接口测试集中在“高级诊断中心”。各模块的具体探针保留在独立页面，避免厂商术语和原始日志干扰首次连接、健康配置与眼镜连接主流程。

Rokid SDK 要求 Android 12+，因此当前 APK 的 `minSdk` 已提升到 `31`。

## 测试内容

- BLE 广播：设备名、信号强度、服务 UUID、厂商广播数据。
- 标准设备信息服务 `0x180A`。
- 标准电量服务 `0x180F`。
- 小米运动健康本地 Provider 的最近一次真实心率。
- Android Health Connect 后台读取心率、睡眠、步数。
- 小米健康云官方 SDK 列表探针：有合作方 `app_id` 和 OAuth `access_token` 时，按 `DataSource -> DataSet` 分页拉取心率样本列表。
- Rokid CXR-L 手机侧 SDK 探针：检测 Rokid AI App、请求授权、建立 CustomView 会话、读取设备信息、设置亮度/音量、打开/更新/关闭 CustomView、启动/停止音频流、拍照并保存 JPEG。
- RabiLink AIUI 状态同步：手机 RabiLink 成功连接 Relay 后保存 URL 与应用 token，启动低优先级 `connectedDevice` 前台服务，每分钟读取一次真实 `GlassInfo` 并上报电量与充电状态。
- 便携设备消息契约：通过 Android SDK 一次性提交 record-first observation，并按设备 ID/类别和独立 cursor 拉取广播或定向下行；不在测试 APK 中伪装成无限后台服务。

## Rokid 眼镜测试流程

1. 安装 `Rabi Link 设备探针`。
2. 手机安装 Rokid AI App 大陆版 1.9.0+ 或 Hi Rokid，并完成眼镜配对。
3. 打开“设备”页的眼镜授权与诊断入口，进入 `Rokid 眼镜模块`。
4. 点 `检查 Rokid 环境`，确认 CXR-L SDK 类可加载、配套 App 可见、相机/录音权限状态正常。
5. 点 `请求 Android 权限`，授予录音和相机权限。
6. 点 `请求 Rokid 授权`，完成 Rokid AI App 授权回跳。
7. 点 `连接 CustomView 会话`，等待 `onCXRLConnected=true` 和 `onGlassBtConnected=true`。
8. 逐项测试设备信息、亮度/音量、CustomView、音频流和拍照。

拍照结果会写入：

```text
Download/RabiLinkProbe/rokid/
```

音频流停止后，如果 SDK 回调返回了 PCM 字节，也会在同一目录生成 16 kHz、mono、16-bit PCM WAV。

普通第三方 APK 读取 `com.mi.health.provider.main` 会被小米健康权限拒绝；开发期可通过 `adb shell content query` 以 `com.android.shell` 权限读取。

## APK 内云端拉取心率列表的待验证路线

该路线是 `mi-health-cloud`，需要合作方 `app_id` 和 OAuth `access_token`。它不同于 `mi-health-logcat` 前台日志诊断路线；后者已能采集图表聚合数据，但不是普通 APK 后台 API。

已接入小米健康云官方 SDK：`app/libs/android-fit-20150719.jar`。

APK 新增 OAuth Activity：

```text
com.rabi.link/.modules.xiaomi.MiHealthOAuthActivity
```

它负责打开小米账号授权页，接收 `rabi-link://oauth/xiaomi#access_token=...` 回调，把 token 保存到 APK 私有 `SharedPreferences`，然后自动触发心率列表拉取。

APK 主界面也有三个按钮：

- `小米云授权`：打开 OAuth Activity。
- `拉取心率列表`：使用已保存 token 触发云端心率列表拉取；完成后会自动保存 ZIP 到下载目录。
- `全类型深扫`：使用已保存 token 扫描 SDK 暴露的所有官方 data type，默认最近 168 小时、按 24 小时分片、每页 1000 条、最多 50 页；用于排查心率是否挂在非默认类型或其它数据源下，完成后会自动保存 ZIP 到下载目录。
- `查看云结果`：显示最近一次云端列表探针保存到 APK 内部的结果摘要。
- `复制云MD`：把最近一次拉取到的完整 Markdown 心率列表复制到剪贴板。
- `分享云MD` / `分享云JSON`：通过系统分享面板发出完整结果，不依赖 ADB。
- `分享云ZIP`：通过系统分享面板发出最近一次自动保存或手动保存的 ZIP。
- `保存云文件`：Android 10+ 会写入 `Download/RabiLinkProbe/`，生成完整 Markdown、JSON，以及 `raw/` 下的原始 HTTP 响应文件。
- `保存云ZIP`：把 Markdown、JSON、raw HTTP 响应打包成一个 `mi-health-cloud-*.zip`，方便一次性分享。

OAuth 页面可以直接设置：

- `access_token`：可以通过授权回调自动保存，也可以手动粘贴后点 `保存当前 token`
- `data_types`，默认同时探测 `com.xiaomi.micloud.fit.heart_rate.bpm` 和 `com.xiaomi.micloud.fit.heart_rate.summary`
- `data_types=__all_sdk__`：探测 SDK 暴露的所有官方数据类型，用来排查数据是否挂在别的类型下面
- 最近多少小时，默认 `24`
- 分片小时，默认 `0` 不分片；填 `24` 表示按天切片拉取，每片内部继续分页
- 每页条数，默认 `500`
- 最大页数，默认 `20`

每次云拉取成功后，APK 会在私有目录保存两份完整结果：

```text
/data/data/com.rabi.link/files/mi-health-heart-rate-last.json
/data/data/com.rabi.link/files/mi-health-heart-rate-last.md
/data/data/com.rabi.link/files/mi-health-cloud-raw/*.json
```

结果摘要会同时显示总样本数、去重后样本数和疑似重复样本数。去重键基于 `dataType/sourceId/startTimeNanos/endTimeNanos/value`，用于排查分片边界或多路径拉取造成的重复。

即使 token 缺失、scope 不对、没有数据源或样本数为 0，APK 也会生成诊断 JSON/Markdown，里面包含：

- `status`
- 每个 `dataType` 的 `getDataSourceByType` 响应码、成功状态和数据源数量
- 等效 SDK endpoint：`/fitness/v1/users/me/dataSources`、`/fitness/v1/users/me/dataSources/{sourceId}/datasets/{startNs-endNs}`
- 每页 `limit/pageToken/nextPageToken` 是否存在、该页样本数、DataSet 顶层 key
- 原始 HTTP 探针：`dataSources` 和每页 `datasets` 都会记录 HTTP 状态码、响应长度、JSON 顶层 key、最多 2000 字符响应预览；URL 中 token/clientId 会脱敏
- `getDataSet` 分页错误
- 已成功返回的完整 `points`

手机独立测试流程：

1. 安装最新 `app-debug.apk`。
2. 打开 `Rabi Link 设备探针`。
3. 看首页标题下方的 `构建时间`，确认安装的是最新 APK。
4. 点 `小米云授权`，填入小米开放平台 AppID、scope、data_types、小时数。
5. 如果 OAuth 回调不方便，也可以手动粘贴 `access_token`，点 `保存当前 token`。
6. 授权或保存 token 成功后点 `拉取心率列表`；如果仍然只有一条，点 `全类型深扫`。
7. 点 `查看云结果` 确认总样本数和自动保存的 ZIP 地址。
8. 下载目录里会出现 `Download/RabiLinkProbe/mi-health-cloud-*.zip`；也可以点 `分享云ZIP` 直接发出证据包，或手动点 `保存云ZIP`、`保存云文件`、`分享云MD` / `分享云JSON`。

如果只想排查心率，`data_types` 保持默认即可：

```text
com.xiaomi.micloud.fit.heart_rate.bpm,com.xiaomi.micloud.fit.heart_rate.summary
```

如果怀疑心率挂在别的 SDK 类型下面，填：

```text
__all_sdk__
```

启动授权页：

```powershell
adb -s <adb-serial> shell am start -n com.rabi.link/.modules.xiaomi.MiHealthOAuthActivity `
  --es app_id "<小米开放平台 AppID>" `
  --es redirect_uri "rabi-link://oauth/xiaomi" `
  --es scope "<小米健康云 scope，可留空>"
```

注意：`redirect_uri` 必须和小米开放平台后台配置一致。没有健康云权限的 AppID 即使能完成小米账号登录，也无法读取心率数据。

APK 主拉取入口是前台服务：

```text
com.rabi.link/.modules.xiaomi.MiHealthCloudProbeService
```

这是测试 APK 的显式调试入口，允许 ADB 用 `am start-foreground-service` 直接触发；正式产品化时应收紧导出面或改为应用内入口。
全类型深扫运行时会启动前台服务通知，并在拉取期间持有最多 30 分钟的 partial WakeLock，防止息屏后长分页任务被系统打断；任务结束会释放，并发送“拉取完成”通知。

它会调用：

```text
FitSDK.setToken(appId, accessToken)
FitSDK.getDataSourceByType("com.xiaomi.micloud.fit.heart_rate.bpm")
FitSDK.getDataSet(dataSourceId, startTimeNs, endTimeNs, limit, pageToken)
```

触发命令：

```powershell
adb -s <adb-serial> logcat -c
adb -s <adb-serial> shell am start-foreground-service -n com.rabi.link/.modules.xiaomi.MiHealthCloudProbeService `
  --es app_id "<小米开放平台 AppID>" `
  --es access_token "<小米 OAuth access_token>" `
  --ei limit 500 `
  --ei max_pages 20 `
  --el request_timeout_seconds 30 `
  --el hours 24
adb -s <adb-serial> logcat -d -s RabiMiHealthCloud:I AndroidRuntime:E
```

授权完成后，也可以不传 `access_token`，服务会读取 APK 已保存的 token：

```powershell
adb -s <adb-serial> shell am start-foreground-service -n com.rabi.link/.modules.xiaomi.MiHealthCloudProbeService
```

安装、触发拉取并把 JSON/Markdown 拉回电脑：

```powershell
cd <repo>\apps\rabi-mobile\android
.\scripts\Collect-MiHealthCloudHeartRate.ps1 `
  -Serial <adb-serial> `
  -InstallApk `
  -DataTypes "com.xiaomi.micloud.fit.heart_rate.bpm,com.xiaomi.micloud.fit.heart_rate.summary" `
  -Hours 24 `
  -SliceHours 0 `
  -Limit 500 `
  -MaxPages 20
```

ADB 全类型深扫：

```powershell
.\scripts\Collect-MiHealthCloudHeartRate.ps1 `
  -Serial <adb-serial> `
  -InstallApk `
  -AllSdkDataTypes
```

输出目录默认是：

```text
apps\rabi-mobile\android\out\mi-health-cloud\
```

脚本会同时导出：

- `mi-health-heart-rate-*.json`
- `mi-health-heart-rate-*.md`
- `mi-health-cloud-log-*.txt`
- `raw-*`：APK 内保存的原始 HTTP 响应
- `mi-health-cloud-*.zip`：包含上述结果的证据包

可选参数：

- `data_type`：默认 `com.xiaomi.micloud.fit.heart_rate.bpm`
- `data_types`：逗号分隔的多数据类型；当前默认 `com.xiaomi.micloud.fit.heart_rate.bpm,com.xiaomi.micloud.fit.heart_rate.summary`
- `data_types=__all_sdk__`：扫描 SDK 内所有官方 data type 的数据源和样本
- `data_url`：默认 `https://data.micloud.xiaomi.net`
- `hours`：默认最近 24 小时
- `slice_hours`：默认 0 不分片；例如 `24` 表示按天分片拉取，适合排查单次大窗口被云端限制的情况
- `limit`：默认每页 500
- `max_pages`：默认最多 20 页
- `request_timeout_seconds`：默认单次 SDK 请求最多等 30 秒

当前自检结果：Receiver 可以后台触发；未传 `app_id/access_token` 时会停止并提示缺授权。该路线不能复用小米健康私有登录态，必须拿到小米健康云 OAuth 授权。

官方文档依据：

- 小米健康云当前只对小米生态链企业及合作伙伴正式开放。
- Android SDK 使用流程是：先用小米账号 OAuth 获取 token，再用 `appId + OAuth token` 初始化 SDK。
- `getDataSet(dataSourceId, startTime, endTime, limit, pageToken)` 会返回指定时间范围内的 DataPoint；超过 `limit` 时返回 `nextPageToken`，下一页继续传入该 token。

## 构建

```powershell
cd <repo>\apps\rabi-mobile\android
$env:JAVA_HOME = "<JDK 17>"
.\gradlew.bat :app:assembleDebug :glass-app:assembleDebug
```

APK 输出：

```text
app\build\outputs\apk\debug\app-debug.apk
glass-app\build\outputs\apk\debug\glass-app-debug.apk
```

仓库现在自带标准 Gradle wrapper。当前构建工具链为 AGP `8.4.2`、Kotlin `1.9.0`、Gradle `8.6`；wrapper 使用国内公开镜像并固定官方分发包 SHA-256，首次构建不再依赖本机手工安装的 Gradle 路径。这套工具链已经可以把 Rokid `phone.sdk.rfmlite` 及其 `rfmlite/rfmvad` assets、`librfmlite.so` 等 native 资源打进 APK；不要再用旧的 Gradle 7.5.1 构建本工程。

导出带版本号、时间戳和 SHA256 的测试 APK：

```powershell
cd <repo>\apps\rabi-mobile\android
.\scripts\Export-RabiLinkProbeApk.ps1 -Build
```

导出的 APK 会放在：

```text
out\apk\RabiLinkProbe-v<versionName>+<versionCode>-<yyyyMMdd-HHmmss>-debug.apk
```

手机精简包默认包含本机关键词唤醒。准备官方 `sherpa-onnx-static-link-onnxruntime-2.0.2.aar` 和预置的 `sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20` 模型目录，再运行导出。

```powershell
cd <repo>\apps\rabi-mobile\android
.\scripts\Export-RabiLinkMobileSlimApk.ps1 -JavaHome "<JDK 17>" `
    -MobileWakeAar "<路径>\sherpa-onnx-static-link-onnxruntime-2.0.2.aar" `
    -MobileWakeModelDir "<路径>\sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20"
```

原有无需本机关键词模型的构建可显式传入 `-WithoutMobileWake`。

`-SkipBuild` 验证并导出已有的 `app-debug.apk`。它默认要求包内含关键词唤醒资源，导出已构建的无本机唤醒包时再加 `-WithoutMobileWake`。

```powershell
.\scripts\Export-RabiLinkMobileSlimApk.ps1 -SkipBuild -JavaHome "<JDK 17>"
```

验收通过的文件固定输出为：

```text
app\build\outputs\apk\debug\RabiLink-Android-<versionName>-verified.apk
```

脚本先运行 JVM 单元测试并构建 APK，再检查 `arm64-v8a`、zipalign、Android v2 + v3 签名、常驻服务和可选 Rokid SDK 的 DEX 隔离。它逐个核对七条唤醒资源，并拦截额外模型资源。成品 APK 的基础包体上限为 70 MiB。唤醒资源单独计算，上限为压缩 16 MiB、解压 30 MiB。随包眼镜 APK 的上限为压缩 8 MiB、解压 20 MiB。JSON 回执包含版本、资源检查、签名、文件大小、SHA-256 和输出路径。完整语音识别和合成由所选电脑提供。

## ADB 读取真实心率

手机连接电脑并允许 USB 调试后执行：

```powershell
cd <repo>\apps\rabi-mobile\android
.\scripts\Read-MiHealthProvider.ps1 -Serial <adb-serial> -OutputJson .\mi-health-latest-heart-rate.json
```

当前已实测可读：

```text
content://com.mi.health.provider.main/heartrate/recent
projection: hrm:timestamp
```

示例结果：

```json
{
  "source": "com.mi.health.provider.main/heartrate/recent",
  "heartRateBpm": 82,
  "timestampMillis": 1783059840000,
  "localTime": "2026-07-03 14:24:00 +08:00"
}
```

## 归一化 API

`scripts/MiHealthProbe.psm1` 是当前统一入口。上层不要直接散写 `adb shell content query`，而是调用这里的函数，并按 `available` / `empty` / `blocked` 判断。

```powershell
cd <repo>\apps\rabi-mobile\android
Import-Module .\scripts\MiHealthProbe.psm1 -Force

# 构建并推送 app_process Provider 桥；查询 sleep/report、sleep/record 时需要。
Initialize-MiHealthProviderBridge -Serial <adb-serial>

# 查看当前手机上心率/睡眠 Provider 覆盖情况。
Get-MiHealthDataCoverage -Serial <adb-serial> | ConvertTo-Json -Depth 10

# 上层集成优先用摘要；默认跳过慢扫描和 Health Connect 可选后台读。
Get-MiHealthSummary -Serial <adb-serial> -SkipHealthConnect | ConvertTo-Json -Depth 8

# Node / RabiRoute 侧可直接调用这个包装器，输出同样的摘要 JSON。
node .\scripts\read-mi-health-summary.mjs --serial <adb-serial>

# 查看摘要 JSON Schema 路径。
node .\scripts\read-mi-health-summary.mjs --schema

# TypeScript 消费示例。
npx tsx .\scripts\read-mi-health-summary-typed-example.ts <adb-serial>

# 整理小米云导出的 JSON；如果同目录有 raw\，会自动扫描 raw HTTP 响应里的 dataPoint。
.\scripts\Convert-MiHealthCloudJsonToMarkdown.ps1 -InputJson .\out\mi-health-cloud\mi-health-heart-rate.json

# 整理 APK 导出的 ZIP；会自动解压、寻找主 JSON 和 raw\。
.\scripts\Convert-MiHealthCloudJsonToMarkdown.ps1 -InputZip .\out\mi-health-cloud\mi-health-cloud.zip

# raw 目录不在 JSON 同级时，显式指定。
.\scripts\Convert-MiHealthCloudJsonToMarkdown.ps1 `
  -InputJson .\out\mi-health-cloud\mi-health-heart-rate.json `
  -RawDir .\out\mi-health-cloud\raw

# 需要完整摘要时，再显式打开慢扫描。
Get-MiHealthSummary -Serial <adb-serial> -IncludeSleepHistorySearch -IncludeProviderCategoryScan | ConvertTo-Json -Depth 8

# 扫描常见 Provider 分类。当前可枚举 heartrate、sleep、hearing。
Test-MiHealthProviderCategories -Serial <adb-serial> | ConvertTo-Json -Depth 8

# 一键跑 Provider 发现：分类、心率路径、睡眠路径、服务权限。
Get-MiHealthProviderDiscovery -Serial <adb-serial> | ConvertTo-Json -Depth 10

# 慢探测：额外扫描 Provider call 方法。
Get-MiHealthProviderDiscovery -Serial <adb-serial> -IncludeProviderCall | ConvertTo-Json -Depth 10

# 读取一个组合快照。
Get-MiHealthSnapshot -Serial <adb-serial> | ConvertTo-Json -Depth 12

# 读取心率全部已封装入口：最新、24小时、单次、异常事件。
Get-MiHealthHeartRateAll -Serial <adb-serial> | ConvertTo-Json -Depth 10

# 读取睡眠全部已封装入口：能力、计划、配置、首页、最近多天日报/阶段。
Get-MiHealthSleepAll -Serial <adb-serial> -Days 3 | ConvertTo-Json -Depth 12

# 扫描睡眠 Provider 候选路径。
Test-MiHealthSleepProviderPaths -Serial <adb-serial> | ConvertTo-Json -Depth 8

# 读取最近 3 天睡眠入口，包括 report 和 stages 的逐日状态。
Get-MiHealthSleepRecentDays -Serial <adb-serial> -Days 3 | ConvertTo-Json -Depth 10

# 向前扫描睡眠日报/阶段，避免只看当天误判。
Search-MiHealthSleepData -Serial <adb-serial> -DaysBack 14 | ConvertTo-Json -Depth 8

# 单独触发 Health Connect 后台读取，不打开手机前台界面。
Invoke-HealthConnectProbe -Serial <adb-serial> | ConvertTo-Json -Depth 8

# 用更长窗口触发 Health Connect 后台读取。
Invoke-HealthConnectProbe -Serial <adb-serial> -HeartRateHours 168 -SleepHours 168 -StepsHours 168 | ConvertTo-Json -Depth 8

# 批量探测 Provider call() 方法。当前候选方法全部返回 null。
Test-MiHealthProviderCallMethods -Serial <adb-serial> | ConvertTo-Json -Depth 8

# 日常验收：检查核心 API、最近心率、睡眠计划/配置，默认不跑慢项。
.\scripts\Test-MiHealthProbe.ps1 -Serial <adb-serial> | ConvertTo-Json -Depth 8

# 完整验收：额外触发 Health Connect、睡眠历史扫描、分类扫描和 APK 构建。
.\scripts\Test-MiHealthProbe.ps1 `
  -Serial <adb-serial> `
  -IncludeHealthConnect `
  -IncludeSleepHistorySearch `
  -IncludeProviderCategoryScan `
  -BuildApk |
  ConvertTo-Json -Depth 8
```

### 当前实测覆盖

小米心率路线仍是未完全跑通状态：当前只有 `heartrate/recent` 可以作为最近一次心率探针；完整历史心率还没有稳定后台接口。前台心率页 `DailyHrReport` / logcat 脚本能采集图表聚合数据，但它依赖小米健康页面和日志 side effect，只能作为诊断证据，不能算普通 APK 可直接调用的后台 API。

| 数据 | API | 状态 | 说明 |
| --- | --- | --- | --- |
| 快速摘要 | `Get-MiHealthSummary` | `composite` | 上层集成推荐入口；默认不带 raw，慢扫描需显式开启。 |
| Node 摘要包装 | `scripts/read-mi-health-summary.mjs` | `composite` | RabiRoute/Node 侧调用 PowerShell API 的桥接脚本，输出摘要 JSON。 |
| 摘要契约 | `schemas/mi-health-summary.schema.json` | `schema` | `Get-MiHealthSummary` / Node 包装器输出的 JSON Schema。 |
| TypeScript 类型 | `types/mi-health-summary.d.ts` | `type` | `MiHealthSummary` 及状态枚举，供上层集成时引用。 |
| 日常验收 | `scripts/Test-MiHealthProbe.ps1` | `ok` | 检查核心 API、最近心率、睡眠计划/配置和已知权限边界。 |
| 心率全量聚合 | `Get-MiHealthHeartRateAll` | `partial` | 聚合 latest、last24Hours、singleMeasurements、abnormalEvents；除 latest 外当前多为 blocked，不能视作完整历史已可用。 |
| 最近一次心率 | `Get-MiHealthLatestHeartRate` | `available` | Provider 路径是 `heartrate/recent`，字段是 `hrm`、`timestamp`。 |
| 最近 24 小时心率曲线 | `Get-MiHealthHeartRate24Hours` | `blocked` | 小米健康内部有 `DailyHrReport.hrRecords` 线索，但当前 Provider 只枚举出 `heartrate/recent`。 |
| 前台心率页 logcat 采集 | `Collect-MiHealthHeartRateFromLogcat.ps1` / `Collect-MiHealthHeartRateBySwipe.ps1` | `diagnostic` | 可解析 `DailyHrReport.hrRecords` 图表聚合数据；依赖前台页面和 logcat，不是后台 API。 |
| 单次手动心率 | `Get-MiHealthSingleHeartRateMeasurements` | `blocked` | 内部模型疑似 `DailyHrReport.singleHrRecords`，未确认外部路径。 |
| 异常心率 | `Get-MiHealthAbnormalHeartRateEvents` | `blocked` | 内部模型疑似 `abnormalHrRecords` / `abnormalHrHighRecords` / `abnormalHrLowRecords` / `abnormalFibRecords`。 |
| Health Connect 心率 | `Invoke-HealthConnectProbe` | `empty` | 权限齐全，`HeartRateRecord` 最近 24 小时记录和样本数均为 0。 |
| 睡眠全量聚合 | `Get-MiHealthSleepAll` | `composite` | 聚合 capabilities、schedule、config、homepage、recentDays。 |
| 睡眠路径候选 | `Test-MiHealthSleepProviderPaths` | `composite` | 已扫 `sleep/day/history/stage/summary/trace/quality/stat` 等候选路径，除官方枚举路径外都为空。 |
| 睡眠计划 | `Get-MiHealthSleepSchedule` | `available` | Provider 路径是 `sleep/schedule`。 |
| 睡眠配置 | `Get-MiHealthSleepConfig` | `available` | Provider 路径是 `sleep/config`，当前可见 `trace_enable`。 |
| 睡眠首页 Intent | `Get-MiHealthSleepHomepage` | `available` | Provider 路径是 `sleep/homepage`，返回小米健康内部路由 Intent。 |
| 睡眠日报 | `Get-MiHealthSleepReport` | `available` | 真机已返回 `sleep_time`、`wake_time`、`duration`、`stage_list` 等字段，可归一化为睡眠会话。 |
| 睡眠阶段 | `Get-MiHealthSleepStages` | `available` | 正确 selection 是 `date_time >= ? and date_time <= ?`；真机当日已返回阶段记录。 |
| 一天睡眠聚合 | `Get-MiHealthSleepDay` | `composite` | 聚合 schedule、config、homepage、report、stages，保留每项独立状态。 |
| 最近多天睡眠聚合 | `Get-MiHealthSleepRecentDays` | `composite` | 逐日聚合 `Get-MiHealthSleepDay`；当日 report/stages 已验证可用，各日仍保留独立状态。 |
| 睡眠历史扫描 | `Search-MiHealthSleepData` | `conditional` | 会向前逐日扫描 `sleep/report` 和 `sleep/record`；当前真机至少能命中当日睡眠数据。 |
| Health Connect 睡眠 | `Invoke-HealthConnectProbe` | `empty` | 权限齐全；7 天窗口内心率、睡眠、步数记录仍为 0。 |
| Provider 分类扫描 | `Test-MiHealthProviderCategories` | `composite` | 当前可枚举 `heartrate`、`sleep`、`hearing`；`step/spo2/stress/energy/...` 等常见分类未注册。 |
| Provider 一键发现 | `Get-MiHealthProviderDiscovery` | `composite` | 默认聚合分类扫描、心率候选、睡眠候选、HealthProviderService；`-IncludeProviderCall` 才跑慢探测。 |
| Provider call 方法 | `Test-MiHealthProviderCallMethods` | `empty` | `content://.../path#method` 形状可调用，但心率/睡眠候选方法当前均返回 `Result: null`。 |
| HealthProviderService | `Get-MiHealthHealthProviderServiceCapabilities` | `blocked` | 服务存在，action 是 `com.mi.health.action.HEALTH_PROVIDER`，权限是 `signature|privileged|preinstalled`。 |

### 反编译证据

- `heartrate/recent` 最终调用小米健康内部 `IHeartRateRepository.getReportList("", "days", ...)` 读取 `DailyHrReport`。
- `heartrate/recent` 的字段映射函数只处理 `hrm` 和 `timestamp`，分别来自 `DailyHrReport.latestHrRecord.hr` 与 `DailyHrReport.latestHrRecord.time * 1000`。
- `DailyHrReport` 内部还能看到 `hrRecords`、`stepHrRecords`、`singleHrRecords`、`abnormalHrRecords`、`abnormalHrHighRecords`、`abnormalHrLowRecords`、`abnormalFibRecords`，但当前 Provider 没有暴露这些列表。
- `sleep/record` 的默认字段是 `begin_time`、`end_time`、`stage`，并强制要求 selection 含 `date_time` 且 `selectionArgs` 正好 2 个。
- `sleep/record` 不接受 `date_time between ? and ?`；实测可执行形状是 `date_time >= ? and date_time <= ?`，当日已返回阶段记录。
- `sleep/report` 字段包括 `sleep_time`、`wake_time`、`duration`、`waking_times`、`stage_list`、`waking_duration`、`evaluation`，真机当日已返回完整日报；`stage_list` 还能解析出带起止时间的阶段项。
- `sleep/config` 的 `trace_enable` 不能单独用来判断 report 是否存在；即使该值为 0，当前真机仍能返回睡眠日报和阶段。
- `Search-MiHealthSleepData` 会保留逐日状态；历史窗口是否有数据取决于小米健康本机实际留存，不能再用旧设备上的空结果概括所有日期。
- `Invoke-HealthConnectProbe -HeartRateHours 168 -SleepHours 168 -StepsHours 168` 已验证 7 天窗口内 Health Connect 仍没有小米健康写入记录。
- `Test-MiHealthProviderCategories` 已验证当前 Provider 可枚举分类是 `heartrate`、`sleep`、`hearing`；其中 `hearing` 属于听力保护/耳机噪声入口，不作为手环心率/睡眠主数据源。
- `DataContentProvider.call()` 的方法参数不是普通方法名，而是 `content://com.mi.health.provider.main/<path>#<method>`；当前对 `heartrate/recent`、`heartrate`、`sleep/report`、`sleep/record` 的 `get/query/read/recent/report/record/records/history/list/daily/day` 候选方法实测都返回 `Result: null`。
- `com.mi.health_provider.HealthProviderService` 存在，但需要 `com.mi.health.permission.health_provider`，保护级别是 `signature|privileged|preinstalled`，不能作为普通第三方 APK 的稳定通道。

```mermaid
flowchart TD
    A["小米手环"] --> B["小米健康 App"]
    B --> C["小米健康本地 Provider"]
    B --> K["Health Connect"]
    C --> D["heartrate/recent<br/>最近一次心率 available"]
    C --> E["sleep/schedule<br/>睡眠计划 available"]
    C --> F["sleep/config<br/>睡眠配置 available"]
    C --> G["sleep/homepage<br/>内部路由 available"]
    C --> H["sleep/report<br/>日报 available"]
    C --> I["sleep/record<br/>阶段 available"]
    B --> J["内部 DailyHrReport / HrRecords<br/>24小时心率暂未暴露"]
    K --> L["HeartRateRecord / SleepSessionRecord<br/>权限齐全但当前 empty"]
    C --> M["Provider call()<br/>候选方法 empty"]
    B --> N["HealthProviderService<br/>signature/privileged blocked"]
    C --> O["hearing/querySetup<br/>听力保护入口，不属于手环心率/睡眠"]
```

## APK 测试步骤

1. 把 `app-debug.apk` 安装到 Android 手机。
2. 授予蓝牙权限。
3. 点击“扫描”。
4. 在列表中选择小米手环。
5. 查看日志里显示了哪些可读服务和特征。

实时心率广播路线已经放弃：它要求在手环设置里主动开启心率广播，不适合当前需求。

## 如何判断结果

- 如果出现“未发现心率服务”，说明手环当前没有暴露标准 BLE 心率服务。
- 如果 Provider 脚本输出 `heartRateBpm`，说明手机侧能通过小米健康本地数据读取最近一次真实心率。
- 如果设备信息或电量读取失败，说明这些数据可能被手环隐藏，或需要配对/授权。
- 一天的心率历史通常不是通过 BLE 广播读取。当前实测 Health Connect 为空，小米健康私有 Provider 对普通 APK 有权限墙，开发期先使用 ADB 数据桥。

## 双指单击唤醒 AIUI 测试

乐奇 CXR 测试页提供“测试双指单击唤醒 AIUI（实验）”。先在乐奇 App 配置该手势打开 AIUI，再显式连接、查询并启动随包眼镜组件。回执报告广播阶段，实际唤醒与路由自动投递待真机验证。见 [唤醒验证](../../rabilink-aiui/docs/aiui-wake-probe.md)。

打开手机眼镜设置时会刷新有效期5分钟的配对码，并复用同一连接服务，不撤销已配对眼镜。眼镜本地连接凭据有效期15分钟；活动连接每分钟检查一次，在剩余5分钟时调用本地 `/session/renew`。手机使用配对时保存的原设备凭据重新向Relay核验实际设备ID，在请求前后复核原连接范围和session，成功后只延长同一私有access的期限。PC45秒委托授权仍按原设备token链独立续租。鉴权失败、撤销、范围变化或凭据已过期时停止连接，不复活旧session、不重派业务写入；长连接也会在续期失败时断开。


0.3.61-dev（64）将记录页统一为青白主题：顶部固定“记录”与设备入口，采集开关保留在状态卡内；音频实时声波采用紧凑视图，继续读取实测音量并遵循转写参考线显示设置。日期、前后事件与刷新入口合并为一行，记录范围、类型和来源改为三个下拉项；列表按真实事件显示时间、时长、来源、转写和归档状态，回看按钮进入原播放器。时间尺与底部导航独立，拖动、缩放、分页、录音开关和保存策略沿用原拥有者。未收到数据时显示真实启动、恢复、暂停或错误状态，不用演示波形或示例记录填充。横屏采用预览与列表双栏，深浅色由现有主题管理。

0.3.62-dev（65）：消息列表读取 PC 完整角色目录，按已同步的最近聊天时间倒序排列；未聊过的角色置后，同时间按名称稳定排序。置顶区与普通列表分别沿用这一顺序，取消置顶后回到普通列表对应位置。

角色名称旁显示浅色来源电脑标签；优先采用角色来源电脑名，来源尚未确认时明确标注，置顶角色也保留来源标识。

0.3.64-dev（67）进一步对齐记录页视觉稿：紧凑卡片与浅色时间轴、状态标题及独立音源副标题、胶囊开关、实测对称声波、居中计时和“返回实时”按钮。列表统一为时间／类型／时长来源三行，圆形播放入口；选中记录后展开转写、缩略图和标记，受阻状态保持可见。未收到音频时显示平直占位和未开始计时，不填入示例声波或记录。底部标签字号和选中标识同步调整。

Manager 通用连接从已鉴权 `/meta.timeoutOverrides` 获取身份核验和请求超时，分别为 `android.manager.identity`（默认 12 秒）与 `android.manager.request`（默认 45 秒）。快照按账号与目标电脑保存在本机缓存；首次连接或写操作的身份核验刷新设置，后续请求使用该快照。SDK HTTP、LAN/P2P/Relay 隧道、录音持久化与录像停止、定位、眼镜文本/视频启动及原生语音握手也读取相同范围的设置。`android.*` 在 WebGUI 超时页配置；独立 SDK 直连从验证后的发现响应读取快照，手机的 Relay HTTP 使用已验证电脑选择对应的缓存，Relay 请求携带该次预算。未覆盖保留各操作原默认值；播放默认值仍随音频时长增加。源码编译与配置单元测试通过，真机验收待完成。

## 移动端交互更新（0.3.71-dev / 74）

- 记录页依据实际采集数据显示状态；保存的记录开关不作为采集成功证据。等待、异常和空间不足时就地显示原因与检查/恢复入口。
- 「设置 → 连接与电脑」和记录设备页提供电脑选择，消息页直接汇总会话。连接设置提供「打开消息」。
- 置顶保留完整会话行；翻看聊天时保持阅读位置，新消息通过按钮提示，点击后返回底部。
- 失败消息旁可重试原队列项目、查看原因；重试沿用原消息 ID、会话和已有载荷。消息文本支持选择、复制和网页链接。
- 通话突出可说话、等待回复、播报、静音和断网状态。麦克风授权后续接原会话的通话请求；播报期间不支持插话。
- 日常语音设置保留自动播放和主动联系偏好；模型标识、声线和存储参数默认折叠到高级设置。

构建、安装和真机交互验证分别记录；真实多轮语音及网络恢复仍按对应专题验收。

移动端交互验收可单独选择安全的 UI runner（不发送消息、不创建录音夹具）：

```powershell
.\gradlew.bat :app:assembleDebugAndroidTest -PmobileSlim '-PmobileTestRunner=com.rabi.link.test.MobileUxInstrumentation'
adb shell am instrument -w com.rabi.link.test/com.rabi.link.test.MobileUxInstrumentation
```

聊天滚动检查复用本机已有且已读的历史；历史不足会明确报告未覆盖。运行 instrumentation 会重启目标应用，已有记录应先暂停保存，结束后按原开关恢复。

## 实时与历史分开显示（0.3.72-dev / 75）

打开记录页，上方显示当前模式的真实采集预览。顶部录制状态、开始／暂停开关与更多菜单保持可见；更多菜单保留记录设备、采集设置、转写设置和存储管理入口。实时区域没有播放进度条，时长表示本次开启时长，不代表实际录音覆盖。

在记录列表上下滑动时，实时区域随手势缩小并收起，历史获得腾出的空间。回到今天最新记录后继续下拉，实时区域随手势展开，松手返回实时；在旧记录中间、其他日期或电脑归档不会误触发。也可点“返回实时”。点记录行打开详情；音视频行的播放按钮直接回放；位置只显示地点名称（若有）、时间、坐标、精度和来源。没有位置活动推断或示例地图。

回放弹窗包含播放／暂停、可拖动进度和实际媒体时长；更多菜单提供前后跳转、倍速与分享。音频显示原始转写或真实处理状态；未转写、处理失败、完成但无文字分别显示，完整原音频独立可播放。长原文在弹窗内滚动，关闭后停止回放并保持历史位置。读取／播放失败可针对同一记录重试，不承诺缺失原件仍存在。

筛选按范围（本机／电脑归档）、类型和手机／眼镜来源分别选择，点应用生效，重置清除选择。日期以本地自然日查询，分页沿用同一日期和筛选，不自动跨到另一天补结果，也不因换日或刷新自动打开记录。本机每页最多追加100条，窗口最多1000条；电脑归档保留协议中的本页早→晚与下一页，待上传只展示有限预览。未配置、离线未知、缓存目录和目录过期分别提示，目录缓存不保证媒体可播放。

开关意图、最近采集数据和保存结果独立判断。停止保存期间不提前显示已暂停，本次保存失败保持可见。加载、空结果、权限不足、恢复中和空间不足都有对应状态。健康模式只显示当前采集状态，完整健康历史不在本机混合列表。

2026-11-16：0.3.72-dev（75）已覆盖安装；327 项 Android 单元测试、APK 和设备测试包构建通过。真机通过实时区完全收起及同次手势继续滚动、顶部操作保留、205 条隔离记录分页、弹窗保留列表位置、暂停采集时本机回放、拖动进度保持暂停及一键重播。完整范围见[记录界面验收](../../../docs/rabilink-mobile-recording-ui.md)；眼镜视频、电脑归档与长稳仍需分别验收。
