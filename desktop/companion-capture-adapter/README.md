# 陪伴采集适配器

本目录是独立运行时。Manager 将已经授权并绑定到桌面采集的活动映射给本进程。一个进程绑定一个 activityId、revision、HWND 与 PID。生命周期、角色、授权、Route 和投递回执由现有 Manager owner 管理。

## 部署文件

| 文件 | 用途 |
| --- | --- |
| runtime.py | 私有标准输入输出协议、窗口绑定和租约 |
| capture.py、capture_primitives.py | WGC 编码、进程 WASAPI、共用时间轴、分片发布、滚动保留 |
| selection.py | 原型的时间覆盖、画面和声音加权以及按时间拼图 |
| store.py | 可读分片索引和确认游标 |
| process_loopback.cpp | 进程 WASAPI 辅助程序源码 |
| requirements.txt | NumPy、OpenCV headless 和 Pillow |

在 Windows 构建机执行以下命令。输出目录必须为新目录。构建使用 VS x64 C++ 工具和 Python 3.10 pip，将 CPython 3.10.11 x64 便携版、锁定哈希的 NumPy/OpenCV/Pillow、适配器脚本及编译后的音频助手打成一个目录。build-receipt.json 记录 FFmpeg SHA-256、是否核对指定哈希与 SHA256SUMS 的摘要。SHA256SUMS 覆盖全部运行文件。可以通过 -PythonArchive 指定已缓存的同版本嵌入包。

~~~powershell
.\scripts\build-companion-capture-runtime.ps1 -OutputRoot "$candidate\desktop-runtime\companion-capture" -FfmpegPath $managedFfmpeg -FfmpegSha256 $managedFfmpegSha256
~~~

Manager 从包的版本根目录解析下列路径。FFmpeg 来自宿主管理的工具目录或显式绝对路径，由启动器注入。当前 Manager 支持 RABIROUTE_COMPANION_FFMPEG_PATH 和 %LOCALAPPDATA%\RabiRoute\tools\ffmpeg 下的版本目录。构建探测 gfxcapture、segment muxer 和 h264_nvenc。FFmpeg 及其 DLL 不随此目录分发，沿用现有工具安装、来源和许可。运行时需要支持 D3D11 读回与 NVENC 的机器。使用 FFmpeg 9.0.1 完成隔离验证。

~~~powershell
$capture = Join-Path $versionRoot "desktop-runtime\companion-capture"
& "$capture\python\python.exe" -B -I "$capture\runtime.py" --private-root $privateRoot --ffmpeg $managedFfmpeg --loopback "$capture\process_loopback.exe"
~~~

private-root 由宿主预先创建为本机用户私有目录。每次绑定创建随机子目录。文件引用是 captureRoot 下的相对路径，宿主解析时应核对真实路径仍在子目录内。租约、私有绝对路径、录像和原音留在宿主。停止后保留最后滚动窗供该租约读取。宿主开新活动时建立新 owner，旧目录由宿主按其私有产物清理策略收尾。

## 机器接口

一行一个 JSON 请求与响应，响应回显 id。成功用 ok 和 data，错误含 error.code 和 error.message。hello 返回协议版本 1 和操作名。

~~~json
{"id":"start-1","op":"start","activityId":"companion-id","revision":4,"window":{"hwnd":3085280,"pid":69392},"options":{"foregroundOnly":true,"segmentSeconds":3,"retentionSeconds":60,"fps":24,"width":960,"frames":6}}
~~~

返回 data.lease、captureRoot、publicationFile、window、capture。lease 包含 activityId、revision、token。完全相同的 start 返回同一绑定。窗口不存在、最小化或 PID 不匹配返回 window_invalid。启用 foregroundOnly 时，后台窗口返回 window_not_foreground。其他活动、窗口或配置发给已绑定进程返回 lease_active。启动成功返回 starting，status 在首帧就绪后显示 recording。

后续请求携带完整 lease。旧活动、旧 revision 或错误 token 均返回 stale_lease。

| 请求 | 参数与返回 |
| --- | --- |
| status | 返回 capture.state、throughS、startedUtc 和当前错误。 |
| read | limit 默认 1，范围 1–32。返回 cursor、retainedFromS、indexedThroughS、items 和可选 acknowledgeThrough。原视频和音轨都已发布后才发出 ready 分片。 |
| ack | through 是 read 返回的确认位置。重复确认无副作用，从未提供的序号返回 invalid_cursor。 |
| review | startS、endS 为会话相对秒，半开区间。返回相交保留分片和 reviewStartS、reviewEndS。回看保持原 cursor，不产出正常读取的确认位置。 |
| asrState | sequence、state、可选 reason。支持 pending、processing、deferred、unavailable、transcribed、empty。片已过期时返回 updated=false、retained=false。 |
| stop | 返回 accepted=true，随后进入 draining。封存最后短片后变为 stopped 或 interrupted。停止后仍能读本次保留窗口。 |

~~~json
{"id":"next","op":"read","lease":{"activityId":"companion-id","revision":4,"token":"<returned token>"},"limit":1}
~~~

ready 项包含 sequence、startS、endS、startUtc、endUtc、video、audio、foreground、sourceGaps、storyboard、asr。video 是 H.264 Matroska 视频，audio 是同一时间轴上的连续 PCM16、44.1 kHz 立体声 WAV，并带 missingS。foreground 记录目标是否为前台及时间。storyboard 可为 pending、ready、deferred 或 unavailable，ready 带相对拼图文件和选帧时间。

以已授权的 read 或 review 中的 video.file、audio.file 为准。示例为 segments/000000000/video.mkv 和 segments/000000000/playback.wav。目录编号来自视频分片，sequence 来自索引，缺口也占 sequence。宿主需在 captureRoot 内验证标准化后的真实路径和文件类型。若读时刚好过期，重新查询缺口。_source 是采集暂存区。

落后于保留窗时，同一 read 返回 expired 缺口和仍保留的第一批 items。先处理缺口，可确认 expired.acknowledgeThrough，再消费同一响应里的保留片段。两者均消费后可确认整批 acknowledgeThrough。派生队列慢或失败时，保留窗内的原视频和音轨仍可读取、回看及重处理。

foregroundOnly 默认 false，兼容固定窗口的独立原型。Manager 启动时传 true。worker 在启动时复核 HWND、PID 和前台状态，并监听 Windows 前台事件。失焦一次即结束该租约，包括切走后立刻切回。已完成分片和可安全截断的尾片保持可读，尾片的视频和音轨沿同一边界截断。随后发布 target_foreground_lost 缺口。无法安全截尾时，缺口从最后一个有效片段之后开始。窗口最小化、关闭或归属失效报告 target_window_invalid，连续 8 秒无源帧报告 video_source_stalled。事件监听无法启动时严格模式失败关闭。标准输入关闭触发停止，Windows Job 同时绑定编码子进程。

## 分片发布通知

监视 captureRoot 目录中的 publicationFile，当前为 publication.json。每次提交原片或 gap 后，worker 原子替换标记文件。首次启动和终止也会更新，kind 为 state、ready、gap 或 terminal。标记内容如下。

~~~json
{"version":1,"generation":5,"indexedThrough":4,"throughS":12.0,"kind":"ready","state":"recording"}
~~~

generation 是同一次租约的通知版本，indexedThrough 是已提交的最高分片序号。中断时间与已索引的末尾重合时，worker 保留 capture.sourceError 并发布终止通知，索引序号保持原值。完成拼图或 ASR 时可查询状态，分片标记不随派生产物更新。监听目录后立即执行一次 read，收到变更提示再按游标继续消费。文件事件可能合并，read 和 ack 始终是消费依据。stdout 只有请求响应。status.capture.publicationError 报告标记写入异常，宿主可继续用 read 查询索引。

## 与现有 owner 的接缝

- 复用桌面陪伴的活动订阅和 observationOwner、session ID、revision 检查。正式启用适配器时只保留一个主采集者。现有 JPEG 采集适合提供快速截图降级，原来的 8 Hz JPEG/MJPEG 不具备连续 H.264 录制语义。
- 复用 Manager 的 RabiSpeech 发布服务与 requestLocalSpeech，调用本机 /v1/archive/transcriptions，并沿原链路检查活动、撤销信号和保存授权。适配器先交 WAV 和 asr.pending，真正 ASR 的排队、完成和过载由 Manager 管理。ASR 更新不锁原片或拼图。跨片 ASR 若需相邻上下文和语句中点归属，由 Manager 通过相邻 WAV 拼接后计算，并保存同一正文时间轴。
- 已有 CompanionObservation 使用 JPEG、Motion JPEG AVI 和单声道 16 kHz PCM。适配器文件引用需在 owner 做权限校验和格式适配，或扩展受控媒体合同。当前适配器不写全天录音、归档或 Agent 投递。麦克风仍走原入口。
- 本候选只采画面和播放音频。键鼠没有开放在本版产品协议中。需要后续迁入时，用独立权限和验收承接原型辅助进程。
- 原片落盘、保留政策和角色播放音的抑制属正式 owner。进程树回环与原先默认输出混音存在差异，旧 suppressedMs 的计算需要重新校准。正式接管前用真实游戏及已选播放路由验收。

~~~powershell
python -B -m unittest -v test_runtime.py
~~~
