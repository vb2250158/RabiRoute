# RabiLink 眼镜小组件维护与真机排障

[English](rokid-glass-widgets_en.md) | 简体中文 · [乐奇开发指南](rokid-development.md)

**看到“眼镜端安装未完成”，先打开手机乐奇 App → 首页 → 工具箱 → 眼镜应用管理，查 Rabi Glass 的实际版本。** 首页的应用服务列表可以向下滚动。安装回调只说明本次请求的结果。已装版本、启动结果和布局回执要分开核对。

## 保存后组件消失怎么查

RabiLink 0.3.141-dev (144) 与 Rabi Glass 0.3.6 (17) 首次连接发送完整布局。收到 ready.widgetApi ≥ 16 后，后续保存只发变化的组件、被移除的键和必要的绘制顺序。眼镜用 WidgetDelta 在副本上校验，应用后回传 applied 和修订号。重复修订只补回执。连续保存时，手机每次收到回执都用已确认的布局和最新保存结果比较。只移动位置会保留消息过期时间、运行列表、桌宠和已加载的动画。移除桌宠、换人格或切换气泡模式只重载该桌宠。

1. 先看手机是否已保存。若提示等待眼镜确认，镜端可能还在用上一版，点重试同步，保留现有连接。
2. 调试包筛选 RabiWidgets 日志。移动其他组件，检查 Layout applied 和 retainedPet=true，再对比多次心跳中的 Rendered agents。序号 0 表示只绘制数量或没有会话详情。实际光学画面另行核对。
3. 会话缺失时逐台检查在线电脑的 /api/agent/thread-directory?scope=local&state=running。RabiLink 访问该接口只返回目标电脑的本地来源。手机复用已鉴权的 HTTP 中转，最多同时查两台，按电脑、来源和会话合并。分别核对超时和 HTTP 404。组件可见时，有任务每 15 秒拉取一次，空闲时 30 秒，状态事件合并刷新，连续失败后降低频率。来源不完整时保留上次数据最多 45 秒。眼镜每次轮换只接收一行，不拉聊天记录。
4. 检查电池外框内的百分比，分开验证两端充电标志，包括百分比没变的情况。语音助手用本次采集的新识别结果测试，排除通话和过期回执。桌宠台词最多 240 个 Unicode 码点，气泡按原时间过期。长句配短停留时间会滚得较快。

## 实时摆放

预览框标出眼镜能显示的 480 × 640 区域。中间的标线只作参考，组件可以居中、重叠，也可以拖到框外。眼镜只显示框内部分。找不到组件时，在「已添加」选中它，点「移回屏内」。点垃圾桶可以移除，误操作可撤销。

眼镜连接后，点预览右上角的「实时」，边拖边看眼镜里的位置。关闭「实时」后，眼镜恢复已保存的布局，手机保留当前草稿。满意后点右上角对勾保存。离线保存的布局会在下次连接时同步。

自由坐标对应 RabiLink 0.3.139-dev (142) 和 Rabi Glass 0.3.4 (15)。先更新两端，旧版眼镜可能拒绝居中或越界的布局。「实时」默认关闭。手机检查当前会话的 `ready.preview`，每 125 毫秒最多发送一次组件标识、坐标、大小和摘要开关，每 2 秒刷新一次。拖动不会传输桌宠动画帧。眼镜丢弃旧序号，只在临时图层绘制。退出编辑器时停止预览。即使停止消息丢失，眼镜也会在最后一次更新 5 秒后恢复已保存的布局。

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
| 编辑、拖拽、搜索、预览 | `app/src/main/assets/glass-widgets.html`，原生桥 `RokidGlassesActivity.kt`。上方预览，下方四列独立滚动，两页分别搜索。 |
| 新增组件 | `shared/src/main/java/com/rabi/link/protocol/GlassWidgets.java` 定义键、尺寸、旧布局迁移和校验。同步编辑器、事件源、`WidgetView.java` 与测试。眼镜电量用 `battery`，手机电量用 `phoneBattery`。 |
| 启动、保活和路由 | `app/src/main/java/com/rabi/link/modules/rokid/` 下的 `RokidCompanion.kt`、`GlassWidgetLink.kt`、`RokidCxrController.java`。录音由 `RabiConversationService.java` 协调，共用一个 CXR 会话，避免新控制器切断当前连接。 |
| 眼镜渲染 | `glass-app/src/main/java/com/rabi/link/glass/` 下的 `GlassAudioClientActivity.java` 和 `WidgetView.java`。两端共用 480 × 640 逻辑坐标。素材保留彩色，预览优先采用眼镜回执的 `mono` 或 `color`。默认靠边，用户可自由移动。 |
| 桌宠 | 手机 `PetAssets.kt`、`PetSession.kt`，共享 `GlassPet.java`，眼镜 `PetPlayer.java`。配置时先选电脑，再选已有虚拟形象的人格。 |

桌宠通过后台任务准备资源，按哈希缓存。先发 `petOffer`，按 `petAck` 的偏移发送 `petChunk`，命中缓存后用 `petPlay`，缺失时处理 `petMiss`。每个动作最多 6 帧，每帧 48 × 48，动作包上限 32 KiB。每 200 ms 最多 1,152 字节，原始分片上限为 5,760 字节/秒。Base64、协议封装和其他消息另计。过期事件核对 `expires` 和 `ttl`，丢弃过期气泡。桌面提供待机台词，当前抽取时机独立。PNG 序列支持多帧，单文件 GIF/WebP 只取首帧。

## 改完怎样验收

1. 在 Android 工程运行 `.\gradlew.bat -PmobileSlim :app:testDebugUnitTest :app:assembleDebug`。导出沿用[精简包脚本](../apps/rabi-mobile/android/scripts/Export-RabiLinkMobileSlimApk.ps1)。核对最终手机 APK 内嵌的眼镜 APK，分别记录两端版本。
2. 保存布局和录音状态。仅排查连接时保留手机进程。覆盖安装手机会重启应用，按授权先保存录音，完成后恢复并验证录音持续写入。
3. 验证编辑器两页搜索、拖入、移动、参数、移除、保存后重进。检查两种电量各取各的数据。连接按查询、启动、同会话 `ready`、心跳和真实事件依次记录。分别测开关重连和手机冷启动。
4. 用测试布局验证桌宠首包、缓存命中免重传、缺包补发、工作事件、过期气泡和实际流量。完成后恢复原布局。本次保留了 Agent 动态、待我回答、收到回复、眼镜电量四项。冷启动和桌宠眼镜端实测仍待完成。
