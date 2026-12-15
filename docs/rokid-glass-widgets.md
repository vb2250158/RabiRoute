# RabiLink 眼镜小组件维护与真机排障

[English](rokid-glass-widgets_en.md) | 简体中文 · [乐奇开发指南](rokid-development.md)

## 在手机上更新眼镜应用

RabiLink 精简版 `0.3.145-dev (148)` 随包提供 Rabi Glass `0.3.8 (19)`。新版小组件协议为 `widgetApi=19`。

1. 打开「设置 → 眼镜小组件」，先点对勾保存布局。开启手机 WLAN，确认已授权并连接眼镜。
2. 点编辑页右上角的下载图标，在弹窗查看版本。确认安装或更新后，按眼镜提示操作。更新期间小组件会暂时停止。
3. 重新连接后核对本次 `ready` 的 `versionName` 和 `widgetApi`。继续检查布局回执和眼镜画面。
4. 若提示未能确认安装，点「打开乐奇」。快捷入口只能启动乐奇 App。到「首页 → 工具箱 → 眼镜应用管理」核对 Rabi Glass。首页服务列表可向下滚动。

CXR-L 的包查询只返回是否安装。旧眼镜仅报告协议时，手机按 API 16 和 17 分别显示 `0.3.5` 和 `0.3.6`。其他缺失的版本保留为未知。

安装失败回调可能早于设备完成安装。若本次连接已收到过 `ready` 且链路仍可用，手机约 1.8 秒后复查一次，避免重复上传。首次安装缺少回执时，先在乐奇核对版本。

## 设置小组件

- **尺寸**。选中组件后切换迷你、小、标准、大或详细，上方预览立即变化。迷你只显示精简内容，放大后沿用原来的内容选择。字号单独设置。
- **Agent 动态**。可只看数量，也可显示 1 至 5 条运行会话。自动行数在大和详细模式下显示两条，其他非迷你模式显示一条。关闭轮换后固定显示第一页。
- **桌宠**。从组件库重复添加，每只分别选择电脑、人格、气泡和形象大小。到「已添加」按编号和名称区分。每个布局最多 16 个组件，只有桌宠可重复。
- **拖拽**。预览左侧的磁铁默认开启。靠近画布边缘、内边距、中心或其他组件时出现吸附线。点磁铁关闭后可自由微调。辅助线只在手机显示。

组件根据位置选择最近的九宫格锚点。贴底的多行 Agent 列表从标题向上展开，第一条紧邻标题。拖动时暂停入场动画，松手后按新位置排版。

### 近眼显示动效规范

- 文字、计数、图标和未变化的行保持亮度稳定。轮换时原位替换内容，心跳不重播动效，也不重置滚动。
- 优先让矢量线条小幅变形或位移，保持线宽和长度。Agent 状态变化时，五条线在一秒内依次移动一次，最大位移 1.5 个逻辑像素。长标题只在自己的区域滚动，贴底时标题栏固定在列表下方。
- 避免快速淡入淡出、闪烁和循环明暗变化。确需渐变时，采用缓慢、轻微的变化，并佩戴眼镜核对观感。手机预览遵循同一规则，开启减少动态效果时停用装饰性动效。
- 分别用 1、2、5 行测试连续翻页、重复心跳、真实状态变化和气泡到期。核对标题栏不闪、文字不跳，静止后不再连续绘制。

### 调整桌宠

桌面样式沿用电脑上的猫爪或简洁主题。眼镜按台词库和显示时长独立播放，长句先停留，最长 2.1 秒后滚动。电脑当前显示的原句不会转发到眼镜。

「形象大小」可选 36、48、64 或 80，默认 48。它只改变形象的基础边长。「尺寸」等比缩放整个组件。桌宠切到迷你时保留已选气泡。

| 气泡 | 展示方式 |
| --- | --- |
| 仅形象 | 隐藏台词 |
| 简易气泡 | 默认单行。右侧桌宠的文字朝左，其余朝右 |
| 桌面样式 | 圆角气泡尾巴指向形象。靠上时气泡在下方，其他位置在上方 |

两种气泡使用同一条台词和同一过期时间。手机编辑器展示示例台词。桌宠待机台词在设备间的抽取时机见下文。

## 设置显示条件

点预览左下方的「显示条件」。亮度和动画帧率随时可调，向上滑动可查看更多设置。

- **亮度**。默认沿用眼镜系统设置。开启「跟随手机」后使用手机亮度百分比。关闭后可选「系统默认」或「手动调节」，拖动滑杆设为 0% 至 100%。手机预览仅模拟明暗，最低档仍可编辑。
- **动画帧率**。选择每秒 15、30 或 60 帧，默认 30。此项设置动画上限，眼镜屏幕的硬件刷新率不变。
- **常驻显示**。默认开启。关闭后，分别设置「持续显示」和「短暂亮起」。面板顶部会总结当前组合。

| 想要的效果 | 持续显示 | 短暂亮起 |
| --- | --- | --- |
| 手机息屏时一直显示 | 手机息屏 | 点「全不选」 |
| 手机锁屏时一直显示，其他时候只在有消息时亮 5 秒 | 手机锁屏 | 仅选「有提问或回复」，时长 5 秒 |
| 仅手机息屏且有消息时亮 5 秒 | 关闭 | 生效时机选「仅息屏」，仅选「有提问或回复」，时长 5 秒 |

息屏看手机屏幕状态，锁屏看系统锁定状态。持续显示选「关闭」时，事件可选「随时」「仅息屏」或「仅锁屏」。选了持续显示条件后，事件在其他时候触发。

可多选已添加组件对应的事件。每次选中的事件触发，整组组件一起亮起 3、5、10 或 30 秒。再次触发会重新计时。未选任何有效条件时，保存前会提示组件将保持隐藏。

点「完成」回到布局，再点右上角对勾保存。条件只控制组件亮灭，编辑预览始终可见。API 17 仍会常驻显示，请先更新眼镜应用。

| 事件 | 对应组件 | 协议值 |
| --- | --- | --- |
| 运行会话变化 | Agent 动态 | `agent` |
| 有提问或回复 | 待我回答或收到回复 | `message` |
| 每分钟 | 时间 | `minute` |
| 桌宠互动 | 任一桌宠 | `pet` |
| 语音助手活动 | 语音助手 | `voice` |
| 录音状态变化 | 记录状态 | `record` |
| 发送状态变化 | 发送状态 | `delivery` |
| 充电状态变化 | 手机或眼镜电量 | `battery` |

手机通过 `loadDisplay()` 读取全局设置，调用 `saveWithDisplay(layout,display)` 一并保存。默认值为 `always=true`、`seconds=5`、`locked=false`、`screenOff=false`、`gate=any`，`triggers` 默认全选。

`screenOff` 和 `locked` 为互斥的持续显示选项。仅当两者与 `always` 均关闭时，事件可用 `gate=off` 或 `gate=locked` 限定触发时机。

`follow` 默认 `false`。`brightness=-1` 表示使用眼镜系统亮度，0 至 100 是手动百分比。跟随手机时保留手动设置。`fps` 可取 15、30、60，默认 30。

API 18 收到 `display` 或 `ping` 时读取策略和手机当前的 `locked`、`off` 状态。`GlassDisplay` 使用眼镜本机运行时间计时。心跳不会续亮，调整策略会清除旧事件计时。

## 布局协议与旧版兼容

| 字段 | 当前约定 |
| --- | --- |
| `scale` | 75、90、100、115、130，缺省 100。除桌宠外，75 临时启用精简布局，保留原 `brief`。旧字号 `size` 仍可取 20、24 或 28。 |
| `rows`、`rotate` | 仅用于 Agent。0 表示自动，1 至 5 为指定行数。轮换默认开启，`seconds` 可选 3、5、10。 |
| `k`、`id` | `k` 表示类型，实例标识 `id` 缺省取 `k`。新增桌宠使用 `pet-1` 等唯一标识。资源与事件按 `petId` 分发，缺省为 `pet`。 |
| 桌宠 | `petSize` 缺省 48，`bubble` 缺省 `simple`，桌面气泡为 `desktop`。`brief=true` 时仅显示形象。 |
| 实时预览 | 每行按 `[k,x,y,size,brief,scale,rows,id]` 发送。仅桌宠追加第九项，取 `[36,48,64,80]` 的零基索引，`desktop` 再加 4。保存后才切换人格和轮换策略。 |

首次连接先发送兼容布局，暂缓发送额外桌宠。收到当前会话的 `ready.widgetApi ≥ 18` 后，手机用增量包补上其余实例。

**API 17 的限制**。眼镜只接收默认实例，额外桌宠留在手机。点「实时」会引导用户更新眼镜。底层兼容路径只接受标准尺寸、自动或一行、默认实例，并只发送前五个字段。超出范围会停止镜端预览。先更新眼镜，再核对多行、缩放和多桌宠。

## 保存后组件消失怎么查

协议 API 16 起支持增量保存。手机发送变化的实例、移除的标识和必要的绘制顺序。`WidgetDelta` 在副本上校验。眼镜应用后返回 `applied` 和修订号，相同修订只补回执。

连续保存时，手机按最新保存结果和上次确认的布局计算差异。组件在可见范围内移动会保留消息期限、运行列表和动画。移除桌宠、换人格或切换气泡模式只重载该实例。

1. 先看手机是否已保存。若提示等待眼镜确认，镜端可能还在用上一版，点重试同步，保留现有连接。
2. 调试包筛选 RabiWidgets 日志。移动其他组件，检查 Layout applied 和 retainedPet=true，再对比多次心跳中的 Rendered agents。序号 0 表示只绘制数量或没有会话详情。实际光学画面另行核对。
3. 会话缺失时逐台检查在线电脑的 /api/agent/thread-directory?scope=local&state=running。RabiLink 访问该接口只返回目标电脑的本地来源。手机复用已鉴权的 HTTP 中转，最多同时查两台，按电脑、来源和会话合并。分别核对超时和 HTTP 404。组件可见时，有任务每 15 秒拉取一次，空闲时 30 秒，状态事件合并刷新，连续失败后降低频率。来源不完整时保留上次数据最多 45 秒。按页发送当前会话标题，检查 `titles` 和首条来源，不拉聊天记录。
4. 检查电池外框内的百分比，分开验证两端充电标志，包括百分比没变的情况。语音助手用本次采集的新识别结果测试，排除通话和过期回执。桌宠台词最多 240 个 Unicode 码点，气泡按原时间过期。长句配短停留时间会滚得较快。

## 实时摆放

预览框标出眼镜能显示的 480 × 640 区域。中间的标线只作参考，组件可以居中、重叠，也可以拖到框外。眼镜只显示框内部分。找不到组件时，在「已添加」选中它，点「移回屏内」。点垃圾桶可以移除，误操作可撤销。

眼镜连接后，点预览右上角的「实时」，边拖边看眼镜里的位置。关闭「实时」后，眼镜恢复已保存的布局，手机保留当前草稿。满意后点右上角对勾保存。离线保存的布局会在下次连接时同步。

自由坐标对应 RabiLink 0.3.139-dev (142) 和 Rabi Glass 0.3.4 (15)。先更新两端，旧版眼镜可能拒绝居中或越界的布局。「实时」默认关闭。手机检查当前会话的 `ready.preview`，每 125 毫秒最多发送一次布局预览，每 2 秒刷新一次。拖动不会传输桌宠动画帧。眼镜丢弃旧序号，只在临时图层绘制。退出编辑器时停止预览。即使停止消息丢失，眼镜也会在最后一次更新 5 秒后恢复已保存的布局。

2026-12-15 真机测试收到 `RabiWidgets: Live layout acknowledged`，在手机上将 Agent 动态拖至中央、移出左边界，再撤销两次。回执能确认眼镜进入预览，佩戴时的视觉对齐需另行确认。验证录音时，分开检查麦克风、分段进度和新文件。正常说话几秒再停顿，核对片段编号、时间和大小。安静时可能没有新文件。

## 先辨认应用

| 位置 | 应用 ID | 用途 |
| --- | --- | --- |
| 手机 RabiLink | `com.rabi.link` | 设置、布局、事件、资源和连接管理 |
| 手机乐奇 | `com.rokid.sprite.aiapp` | 连接眼镜、管理眼镜应用、转发 CXR 请求 |
| 眼镜 Rabi Glass | `com.rabi.link.glass` | 小组件，入口 `com.rabi.link.glass.GlassAudioClientActivity` |
| 眼镜 Rabi 录像 | `com.rabi.link.glass.video` | 独立录像应用，另做验收 |

手机在「设置 → 眼镜小组件」编辑布局。先保存未提交的改动，再切换应用或更新。确认「随手机启动」已开。已授权时，手机优先静默连接，必要时在前台唤起乐奇。眼镜负责显示和轻交互，配置留在手机。

## 安装失败时怎么查

1. 核实乐奇首页当前连接的眼镜。记录固件、手机和眼镜应用版本。确认乐奇服务、眼镜蓝牙和目标包的 `CUSTOMAPP` 会话分别就绪。电脑的历史配对名可能属于另一副眼镜。
2. 打开「眼镜应用管理」。详情页可能只有大小和权限。此时从手机 ADB 读取乐奇刚返回的应用清单，见下节。按包名核对 `versionCode` 和 `versionName`。清单缺失时把版本记为未知。
3. 按下表选下一步。每次保留同一次尝试的查询、上传、启动和布局回执。避免多次点击更新后把不同尝试的日志拼在一起。

| 观察结果 | 下一步 |
| --- | --- |
| 未安装，或版本低于目标 | 校验随手机包分发的眼镜 APK、签名、ABI、可用空间和路径。用 RabiLink 更新。必要时通过乐奇「安装新应用」选同一 APK 做对照，保留原数据。 |
| `onInstallAppResult=false` 或 `Sys_Apk_Install_Failed` | 刷新应用清单。记录 Wi-Fi 直连建组、传输和断开时间。有眼镜 ADB 时取 PackageInstaller 错误码。单凭回调无法判断签名冲突或传输是否完成。 |
| 已装目标版本，手机仍要求更新 | 查 `GlassWidgetLink.onGlassAppInstallationChecked` 和手机安装记录。旧版可能启动麦克风，先确认当前眼镜的兼容版本。下方有本次修复的前提。 |
| 启动成功，仍未连接 | 查 `onOpenAppResult(true)` 或 `onGlassAppResume(true)` 后的 `layout`、本次 `session` 和 `ready`。检查新旧回包是否串线。 |
| 已连接，某个组件没显示 | 查已保存布局的组件键、数据来源和过期时间。检查心跳与对应事件。桌宠另查资源回执。 |

### 从手机读取证据

在 PowerShell 运行。用 `adb devices -l` 列出的小米或其他目标手机序列号替换占位符。以下读取不停止录音。不要公开完整日志、偏好文件、令牌或设备标识。

```powershell
adb devices -l
$phone = '<phone-serial>'
adb -s $phone shell dumpsys package com.rabi.link | Select-String 'versionCode=|versionName='
adb -s $phone shell cmd appops get com.rabi.link RECORD_AUDIO

# 先在乐奇打开眼镜应用管理。仅输出目标应用的版本。
$rokidPid = (adb -s $phone shell pidof -s com.rokid.sprite.aiapp)
if ($rokidPid) {
    adb -s $phone logcat -d --pid=$rokidPid -t 6000 | ForEach-Object {
        if ($_ -match '"packageName":"com\.rabi\.link\.glass"[^}]*"versionCode":(\d+)[^}]*"versionName":"([^"]+)"') {
            "Rabi Glass $($Matches[2]) ($($Matches[1]))"
        }
    }
}
```

上面的字段顺序来自乐奇 1.18.0.1127。日志可能轮转，也可能包含旧记录。切换设备时先重新打开清单，按本次时间核对。手机上的 `dumpsys package` 只能查手机本机的包。

```powershell
# 操作前取手机时间。操作后再运行日志过滤。
$since = adb -s $phone shell 'date "+%m-%d %H:%M:%S.000"'
# 在手机上重连一次，或执行一次已确认的更新。
adb -s $phone logcat -d -T "$since" |
    Select-String 'onQueryAppResult:com\.rabi\.link\.glass\s*,\s*install:\w+|uploadAndInstall|on(InstallAppResult|OpenAppResult|GlassAppResume)[:=]\w+|Sys_Apk_Install_Failed|P2P-GROUP-[A-Z]+' |
    Where-Object { $_.Line -notmatch 'adbd\s*:' } |
    ForEach-Object { $_.Line.Substring(0,18) + " " + $_.Matches[0].Value }

# 仅限可调试的 RabiLink。只读开关、版本标记和待发送 APK 的摘要。
adb -s $phone shell 'run-as com.rabi.link grep -o -E "widget(Installed14|Enabled).{0,22}" shared_prefs/rokid_probe.xml'
adb -s $phone shell run-as com.rabi.link sha256sum cache/rabi-glass-debug.apk
```

缓存可能尚未生成。比较同一构建的 `assets/rabi-glass-debug.apk` 与手机缓存的 SHA-256。匹配只能证明手机备好的文件一致。用 Android SDK 的 `apksigner verify --print-certs` 和 `aapt dump badging` 分别核对证书、版本及 ABI。

### 什么时候用眼镜 ADB

- **查已装版本或安装 APK**。先用[乐奇工具箱](https://forum.rokid.com/post/detail/3585)。手机 CXR-L 安装与 USB 调试各有入口。
- **查眼镜系统错误**。在乐奇「眼镜设置 → 开发者」确认「眼镜 ADB 调试」。按[官方开发环境](https://custom.rokid.com/prod/rokid_web/84feb39f8ef141b0ad0326f902ab881f/pc/cn/fa92e9303bc848e6b4a20c062f2c792b.html?documentId=945bb1daed634365a5e8801724654f0f)使用磁吸开发数据线，确认眼镜独立列为 `device`。随附充电线只充电。用眼镜序列号运行 `adb -s <glasses-serial> shell dumpsys package com.rabi.link.glass`，复现时查眼镜侧 `PackageInstaller`、`PackageManager` 和 `INSTALL_FAILED_*`。
- **手机直连眼镜**。乐奇「眼镜设置 → 设备 → 眼镜 Wi-Fi 联网」里确认实际连接和 IP。手机可以做客户端。眼镜需要提供可用的调试服务。按[Android 无线调试](https://developer.android.com/tools/adb?hl=zh-cn#wireless)核对配对端口与连接端口。只有 Wi-Fi 开关、能 ping 通或 `adb mdns services` 为空都不足以判定服务状态。此次 5555 拒绝连接，眼镜端也没有可见的无线调试菜单。版本核对和恢复均通过手机完成。

## 2026-12-15 真机复盘

手机 RabiLink `0.3.137-dev (140)`，眼镜 Rabi Glass `0.3.3 (14)`，大陆版 YodaOS-Sprite `1.31.012`。从乐奇清单确认目标包已存在。15:58 的上传返回失败，具体哪次安装生效、哪一步失败仍未知。

手机在查询到已安装后还会检查 `rokid_probe` 中的 `widgetInstalled14`。它是手机本地的旧版兼容保护，只在安装成功回调后写入。此次缺少标记，手机停在 `install`，没有发送启动请求。

维护者先核实目标包和版本，再用可调试手机包调用现有 `GlassWidgetLink.Session.launch()`。16:37 收到启动成功及当前会话的 `ready`，随后才通过应用设置补记本机的版本标记。16:47 在编辑页关闭再开启「随手机启动」，查询已安装后直接启动，回读 `stage=ready`、`live=true`、`pending=false`，录音服务和麦克风仍在运行。

**这是单机恢复。** 未重装手机或眼镜，也未实现通用自动修复。不要按包名、文件大小或安装失败回调直接写标记。换眼镜时重新验证。后续设计应将兼容确认绑定到当前设备和版本，并用真实布局回执确认可用性。

[新版 CXR-L 自定义应用文档](https://custom.rokid.com/prod/rokid_web/84feb39f8ef141b0ad0326f902ab881f/pc/cn/fa92e9303bc848e6b4a20c062f2c792b.html?documentId=02d67861458e47ad8eef5536105a7173)介绍 `SessionConfig` 和 `connect(token)`。本次核对的 `client-l:1.1.2` 在已安装时可能直接启动现有应用。迁移时要单独验证旧版覆盖，保留旧麦克风保护。旧接口的布尔失败无法直接映射到新版错误 5003。

## 下次改哪里

以下路径相对 [Android 工程](../apps/rabi-mobile/android/)。按本次开发版列出，部分小组件源码尚未合入主线。先核对当前分支与实际构建。

| 改动 | 入口 |
| --- | --- |
| 编辑、拖拽、搜索、预览 | `app/src/main/assets/glass-widgets.html`，吸附算法 `glass-alignment.js`，原生桥 `RokidGlassesActivity.kt`。上方预览，下方四列独立滚动，两页分别搜索。 |
| 新增组件 | `shared/src/main/java/com/rabi/link/protocol/GlassWidgets.java` 定义键、尺寸、旧布局迁移和校验。同步编辑器、事件源、`WidgetView.java` 与测试。眼镜电量用 `battery`，手机电量用 `phoneBattery`。 |
| 启动、保活和路由 | `app/src/main/java/com/rabi/link/modules/rokid/` 下的 `RokidCompanion.kt`、`GlassWidgetLink.kt`、`GlassAppUpdate.kt`、`RokidCxrController.java`。录音由 `RabiConversationService.java` 协调，共用一个 CXR 会话，避免新控制器切断当前连接。 |
| 眼镜渲染 | `glass-app/src/main/java/com/rabi/link/glass/` 下的 `GlassAudioClientActivity.java` 和 `WidgetView.java`。两端共用 480 × 640 逻辑坐标。素材保留彩色，预览优先采用眼镜回执的 `mono` 或 `color`。默认靠边，用户可自由移动。 |
| 桌宠 | 手机 `PetAssets.kt`、`PetSession.kt`，共享 `GlassPet.java`，眼镜 `PetPlayer.java`。配置时先选电脑，再选已有虚拟形象的人格。 |

桌宠通过后台任务准备资源，按哈希缓存。先发 `petOffer`，按 `petAck` 的偏移发送 `petChunk`，命中缓存后用 `petPlay`，缺失时处理 `petMiss`。每个动作最多 6 帧，每帧 48 × 48，动作包上限 32 KiB。多只桌宠共享发送间隔，每 200 ms 最多 1,152 字节，原始分片上限为 5,760 字节/秒。Base64、协议封装和其他消息另计。过期事件核对 `expires` 和 `ttl`，丢弃过期气泡。桌面提供待机台词，当前抽取时机独立。PNG 序列支持多帧，单文件 GIF/WebP 只取首帧。

## 改完怎样验收

1. 在 Android 工程运行 `.\gradlew.bat -PmobileSlim :app:testDebugUnitTest :app:assembleDebug`。导出沿用[精简包脚本](../apps/rabi-mobile/android/scripts/Export-RabiLinkMobileSlimApk.ps1)。核对最终手机 APK 内嵌的眼镜 APK，分别记录两端版本。
2. 保存布局和录音状态。仅排查连接时保留手机进程。覆盖安装手机会重启应用，按授权先保存录音，完成后恢复并验证录音持续写入。
3. 验证编辑器两页搜索、拖入、移动、参数、移除、保存后重进。检查两种电量各取各的数据。连接按查询、启动、同会话 `ready`、心跳和真实事件依次记录。分别测开关重连和手机冷启动。
4. 用测试布局验证桌宠首包、缓存命中免重传、缺包补发、工作事件、过期气泡和实际流量。完成后恢复原布局。本次保留了 Agent 动态、待我回答、收到回复、眼镜电量四项。冷启动和桌宠眼镜端实测仍待完成。
5. 在 API 17 检查更新入口、五字段预览和不兼容预览停止。升级到 API 18 后核对五档尺寸、吸附开关、Agent 分页和两只桌宠分别移动、撤销、重连后的身份与位置。
6. 关闭常驻，分别测试事件触发、超时隐藏、再次触发、锁屏、解锁和条件全关。保存后重进，确认条件和布局保持一致。
7. 分别测试跟随手机、系统默认和手动亮度，检查滑杆端点、取消、撤销和保存重进。以动画更新间隔检查三档帧率，另行核对镜片中的实际亮度。
