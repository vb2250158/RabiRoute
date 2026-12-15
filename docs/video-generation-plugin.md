[English](video-generation-plugin_en.md) | 简体中文

# 媒体工作台

视频预览默认循环播放；播放器控制栏中的循环开关位于静音与全屏之间，可随时关闭。

图片节点支持 Z-Image Turbo 文生图，输出 PNG，使用官方配套 8 步、CFG 1、res_multistep/simple 和 AuraFlow shift 3。图片与 H3 共用 ComfyUI 进程及串行队列。模型管理可扫描或按需下载主模型、Qwen 3 4B 编码器和 AE VAE；不自动下载。当前只需配置一个模型主目录，按清单中的图像、视频分类读取，切换目录前须停止服务。图像尺寸提供 1K 比例预设和 2048×2048，服务端限制 256–2048 且为 32 的倍数。生成图可导入视频参考；此版本未提供图片编辑模型、批量生成或参考图生图。

画布支持节点拖动、左键框选、中键平移、小地图、节点复制与移除；选中节点下方显示编辑区。项目、卡片和参数自动保存到服务端，刷新后按项目 ID 恢复；保存失败与并发冲突会显示错误。生成任务和资产由服务持久化，详见[媒体项目与自动保存](video-projects.md)。

音频卡片通过 RabiSpeech 合成，按模型能力显示音色、语速、语言和风格参数。固定音色从所选电脑的 VITS 配置读取；停顿标签在浏览器中拼接静音片段。生成音频随项目保存，也可上传为视频参考，上传仍须满足参考素材限制。切换项目后，原音频任务未提交的后续片段不再发送到新项目的电脑。


画幅预设包括 16:9、4:3、1:1、3:4、9:16、21:9；分辨率提供 480P、720P 目标档位，以短边为基准并将宽高对齐到 32 的倍数。页面显示实际尺寸，例如 16:9 的 720P 档为 1280×736。超过 1032192 总像素的组合不可选；切换画幅若超限则保留当前设置并提示先降低分辨率。页面当前仅提供上述画幅与清晰度预设；自定义尺寸可通过受保护的任务 API 提交。

`io.rabiroute.manager.video` 在 RibiWebGUI 提供独立的“媒体工作台”页面（`/#/video`），与语音服务并列。Manager 管理插件、鉴权、进程租约和事件；插件管理任务与结果；所选电脑的 ComfyUI 执行 H3 推理。不会进入 Agent 或自动发送生成视频。

创作页提供文生视频、首尾帧和多模态参考三个入口。深色工作区内，居中的预览卡与紧凑编辑器组成创作区域；左侧工具栏按需展开作品历史，选择作品后收起。预览下可下载或复用参数，图片、视频、音频参考横向排列，点击编号插入提示词。首尾帧可交换，模型与视频参数集中在编辑器底部。时长通过参数弹层中的滑条调整，范围约 0.92–10.83 秒，每步 17 帧，自动对齐 H3 支持的帧数；任务 API 保留宽高、帧数和种子字段。筛选历史不打断当前预览，窄屏保留侧栏开关与纵向创作区域。

文字与首尾帧使用 MiniMax H3 FL2VA INT8，多图、视频、音频参考使用独立的 Ref2VA INT8。两种底模均提供标准与快速路线，并可选择生成声音；具体候选、依赖与旧 API 兼容规则见[视频工作流配置与验收](video-workflow-profiles.md)。声音参考属于生成条件，不保证配音、对口型或直接复制原声。运行环境、模型可用性、真实推理和画面验收分别确认。

首尾帧无需与输出尺寸一致，也可彼此不同。生成工作流使用 ComfyUI 的 `ResizeAndPadImage`，将每张原图等比缩放、居中补黑边到所选输出尺寸，不裁剪、不拉伸，原图和草稿保持不变。页面显示实际适配尺寸。每张 PNG 最多 9 MB，宽高各为 1–4096 像素；缩放后任一边不足 1 像素的极端比例会明确报错。缺少适配节点时在入队前提示更新运行环境，不影响文生视频。

## 使用 AutoDL 云端工作流

在「模型服务 → 视频生成模型」点击「添加服务 → 添加 API 模型」，选择 AutoDL ComfyUI 和具体工作流，在密码栏填写 AutoDL 的 ComfyUI 分组令牌，保存连接。27 个视频工作流在媒体工作台选择；IndexTTS2 在语音服务页使用。这里不需要安装 CUDA 模型，也不会改动已有的本地模型。

选中已保存的连接后，按表单填写该工作流的必填项。参考素材须使用供应商可访问、且你同意交给供应商的媒体网址；本地路径不会自动上传。生成可能计费。若提示提交结果未确认，先在 AutoDL 查看原任务，不要直接重试。供应商结果链接有效期为 24 小时。

## 选择模型服务电脑

在「互联设置 → 配置 → 模型服务」开启本机向已授权设备提供模型，并在同一页的「模型范围」分别设置语音合成、语音识别和工作台模型。新安装默认开启，实际可用性取决于服务连接和模型就绪状态。关闭后拒绝该范围的新远端模型请求，工作台已提交的推理仍可读回原任务结果。

再次进入工作台时，项目和画布列表先显示最近一次读取的内容，再后台刷新。列表提供手动刷新，画布和作品状态会随服务事件更新。连续编辑会合并保存，切换画布前会保存最新编辑。

直接打开哪台 RabiPC 的 URL，就查看和操作那台电脑的工作台、项目及制作历史。模型下拉改变该工作台的模型与算力来源，原有 URL 和 API 访问方式继续可用。

打开图片、视频或音频卡片的模型下拉，先选本机或已连接的 RabiPC，再选该机器上的模型。画布会保存通过模型下拉选择的机器。只有旧版工作台机器设置的画布从本机打开，已有任务仍可在原任务记录中查看。所选机器已有可用模型时，即可用它的算力生成。

当前 Manager 保存项目、素材、任务和作品历史，预览与下载始终读取本机资源。只把模型查询、模型管理、运行控制和推理交给所选电脑；参考素材校验也可使用其解码环境。推理所需的输入临时复制到远端，结果取回本机并检查容器后才标记成功。远端推理回执不进入该电脑的作品历史，并与其本机生成共享 GPU 队列。

两端须支持 `computeProtocol: 1`。远端临时输入与推理回执位于 `data/video/compute`；正常完成后清理输入与输出，保留不含提示词的最小幂等回执；重放原键不会再次执行。未确认操作保留，超过 24 小时的终态任务输入输出和无任务引用的输入在后续算力查询时清理。正在执行的输入不会清理。断线、超时或失败不改用本机、不重投推理；本机保留失败状态，恢复该目标需显式启动。原幂等键仍回读本机原任务。切换服务电脑不迁移或删除已保存内容。

音频卡片通过所选电脑合成语音；音频播放、停顿拼接和项目保存留在当前工作台。打开「模型服务」右侧齿轮，可以选择安装目标、设置目录和启停生成服务。

## 请求权限与撤销

已认证且启用的远端 Agent 与本机调用具有相同的公开视频 API 权限，包括模型目录、安装、素材、项目、运行控制和任务接口。权限不允许任意命令、可执行文件、网络模型目录或任意工作流；本机固定磁盘、进程租约、只读模式、资源归属和正文大小限制保持不变。没有 Agent principal 的模型管理请求仍须满足 loopback socket、Host、同源 Origin 与无代理转发条件；失效 Agent 不会退回本机豁免。

请求在正文读取、串行队列等待、文件操作、进程和网络派发、媒体响应头及原始流创建边界重新核对原始授权。全局开关、Agent 禁用或节点撤销后，即使重新启用或重新注册，旧请求仍被拒绝。权限失败只返回脱敏 403，不附业务数据、ETag 或幂等信息；写请求的 `mutation: "not_started"` 表示尚未派发写入，`"unknown"` 表示已派发的变更结果未知，不表示回滚。响应头已发送时中断连接，不能再返回 JSON 403。

启动、停止、取消、提交前检查始终绑定当前请求。已接受的模型下载、运行环境安装和生成任务由插件生命周期拥有，不保留发起请求的授权；随后撤销不会宣称这些后台任务已撤回。任务状态以重新授权后的查询为准。

## 本机安装

模型和推理环境单独安装。在「模型服务」右侧齿轮配置模型目录并安装运行环境，再回模型库的「图片生成模型」或「视频生成模型」，点击「添加模型」下载。需要 NVIDIA CUDA 显卡。下载窗口显示可下载的模型与文件大小，共用文件可以复用。新增下载检查大小与官方 SHA-256，已有文件检查大小和 safetensors 头。失败下载保留独立临时文件，重试会重新下载缺失模型。

只需保存一个模型主目录：H3 使用其 `video/minimax-h3` 子目录，Z-Image 使用 `image/comfyui` 子目录，分类来自模型清单。已有 TTS/ASR 配置不会被媒体插件修改。留空仍使用 `components/video/ComfyUI/models`。旧配置未标记布局时按平铺目录读取；在页面保存主目录是迁移到分类布局的唯一入口，不自动搬移文件。

“初始化服务器环境所需模型”先显示保存的目录、缺失权重下载量、新增磁盘占用和磁盘剩余空间，再由“开始下载”执行。共用文件按目标路径去重，已有有效文件跳过；空间不足、文件损坏或运行环境未安装时显示具体错误。预算仅包含权重，不包含 Python/CUDA 依赖；未完成临时文件已占用的空间反映在磁盘剩余量中。下载前重新检查目录版本和空间，每个文件落盘前再次检查空间。下载校验大小及 SHA-256，不覆盖已有文件。

启动只要求运行环境和至少一个完整工作流；缺少可选音频或加速权重不会阻断已有无声工作流。模型管理列出缺失文件及受影响工作流；所有工作流缺失时启动返回具体文件名。目录设置和安装接口允许本机同源页面，以及通过 Manager 凭据认证且当前启用的远端 Agent；仍不能与推理同时进行。关闭程序会停止下载，重启不会自动重试。全新机器的 CUDA 驱动兼容性须在目标机器验证。

初始化接口（与模型管理相同的本机页面或已认证启用 Agent 鉴权）：`GET /api/video/models/initialization` 返回 `{revision, modelRoot, files, downloadBytes, additionalBytes, availableBytes, canDownload, errors}`；`POST /api/video/models/initialize` 接收 `{expectedRevision}`，返回后台任务，由 `GET /api/video/models` 和 `video.models` 事件跟踪。过期目录版本、空间不足或无效已有文件返回 409，不启动下载；同一安装进行中拒绝重复请求。目录 PATCH 可附 `layout: "categorized"`，旧客户端省略时保留原布局。预览不下载，POST 后页面可关闭但应用需保持运行。

也可使用下列手工导入流程。部署者准备支持 H3 的 ComfyUI Git 源码、具备 CUDA/PyTorch/ComfyUI 依赖的本机 Python，以及以下四个模型（旧 FL2VA 无声 8 步路线；完整标准、声音与 Ref2VA 依赖见工作流文档）：

- `diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors`
- `text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors`
- `vae/minimax_h3_video_vae_fp16.safetensors`
- `loras/minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors`

在视频插件包目录执行：

```powershell
.\Install-RabiVideo.ps1 -InstallRoot C:\RabiPC -ComfySourceRoot C:\Sources\ComfyUI -PythonExecutable C:\VideoPython\Scripts\python.exe -ModelSourceRoot D:\VideoModels
```

安装器导出指定 Git HEAD 的源码，把模型复制到本机 `components/video/ComfyUI/models` 并检查 safetensors 可解析。已有组件目录不会被覆盖；失败保留 staging 供排查。Python 环境属于该电脑，换机须重新指定，不能把虚拟环境目录直接当可迁移包。模型遵循其上游许可证，Rabi 的 MIT 许可不替代模型许可。

安装后从 Rabi 页面开关启动。插件只启动固定组件目录的 ComfyUI，绑定操作系统分配的本机回环端口，不接收任意脚本或工作流。插件停用及 Host 退出会回收其子进程；重启不会自动恢复生成。

## API

通过局域网或广域网给外部客户端提供视频模型时，在「模型服务 → API 管理」发放 Key 并查看地址。见[对外提供模型 API](model-service-api.md)。

### 多模态参考

Ref2VA 按需安装，复用文本编码器与视频 VAE，额外需要约 20.1 GiB 的 Ref2VA 和音频 VAE 权重。未下载 Ref2VA 不影响已安装的 FL2VA。两个新增文件为 `diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors` 和 `vae/minimax_h3_audio_vae_fp32.safetensors`。

先安装运行环境，再通过 `POST /api/video/assets?kind=image`（或 `video`、`audio`）上传原始二进制。解码校验成功后返回素材 ID；`GET /api/video/assets/:id` 预览，附加 `?metadata=1` 读取类型、尺寸和时长。

参考任务使用 `model: "minimax-h3-ref2va"`、`references: ["上传返回的素材ID"]`，可选布尔值 `generateAudio`、`referenceVideoSound`，不能混入首尾帧。最多 9 张 PNG（每张 9 MB、最大 4096×4096）、3 段 H.264 MP4（每段 64 MB、24 FPS、2–15 秒、最多 1920×1080 像素）、3 段 WAV（每段 16 MB、最长 15 秒、最多双声道、96 kHz）。损坏或超限素材不发布可用 ID。

提示词以 `<Picture 1>`、`<Video 1>`、`<Audio 1>` 引用素材，编号按类型从 1 开始。启用参考视频原声时，其音轨排在独立音频之前。点击素材编号插入提示词，移除素材同步修正编号。复用参考任务恢复已保存素材；旧首尾帧任务仍需重新选图。素材在本机 `data/video/assets` 保存，未完成上传文件保留，不自动删除。

### 通用接口

使用 Host 当前 READY 发布并经 `/meta` 核对的 Manager 地址。其他电脑使用 Rabi 已有的受鉴权局域网入口，不直接暴露 ComfyUI。RabiLink 的通用 Manager 隧道承载模型与算力接口。

| 请求 | 结果 |
| --- | --- |
| `GET /api/video/status` | 服务状态、模型、状态标签、最近 100 个任务 |
| `GET /api/video/models` | 本机运行环境、模型安装状态与进度 |
| `GET /api/video/models/settings` | 本机模型目录及 revision |
| `PATCH /api/video/models/settings` | `{modelRoot: string或null, expectedRevision: number}` |
| `POST /api/video/models/runtime` | 按需安装运行环境 |
| `POST /api/video/models/:id/download` | 下载清单中的模型；不接受任意 URL |
| `POST /api/video/runtime/start` | 启动并检查节点和模型枚举 |
| `POST /api/video/runtime/stop` | 没有待完成任务时停止 |
| `POST /api/video/jobs` | 使用 `Idempotency-Key` 创建或回读同一任务 |
| `GET /api/video/jobs` | 最近 100 个任务 |
| `GET /api/video/jobs/:id` | 单个任务 |
| `POST /api/video/jobs/:id/cancel` | 取消尚未开始的任务 |
| `GET /api/video/jobs/:id/video` | MP4，支持单段字节范围读取 |
| `GET /api/video/jobs/:id/image` | PNG 图片结果 |
| `GET /api/video/projects` / `POST /api/video/projects` | 列表 / 创建项目 |
| `GET /api/video/projects/:id` / `PUT /api/video/projects/:id` | 读取 / 携带 revision 保存 |

状态、模型管理、运行控制、素材上传和任务提交可携带 `computeDeviceId` 查询参数；留空使用本机。项目、任务读取、取消和媒体资源路径始终属于当前 Manager。远端算力协议提供 `GET /api/video/compute/status`、`POST /api/video/compute/runtime/start|stop`、`GET /api/video/compute/events`（仅状态通知）、`POST /api/video/compute/assets` 与 `DELETE /api/video/compute/assets/:id`、`POST /api/video/compute/jobs`、`GET /api/video/compute/jobs/:id`、`GET /api/video/compute/jobs/:id/events`（真实任务进度）、`GET /api/video/compute/jobs/:id/image|video` 及终态 `DELETE /api/video/compute/jobs/:id`。推理提交仍只接受 catalog 校验的生成参数，须带原幂等键，不接受原始工作流。音频模型与合成接口支持同一 `computeDeviceId`，该请求不修改全局语音服务器。

```json
{"model":"minimax-h3-fl2va","prompt":"A paper boat floats on a quiet pond, locked camera.","width":512,"height":512,"frames":22,"seed":1}
```

可选 `firstFrame` / `lastFrame` 为 PNG 原始 Base64，每张最多 9 MB。宽高为不小于 256 的 32 倍数，总像素不超过 1032192；帧数为 `17k+5`，范围 22–260，24 FPS。512×512、22 帧只适合快速冒烟测试。

同一个幂等键与相同参数回读原任务，参数变化返回 409；丢响应必须重放原键。队列最多 8 个待完成任务。本机推理失败时停止插件自己的生成进程；远端失败时暂停该目标并中断本机尚未提交到该目标的任务，不停止其他电脑的进程，不自动重提。执行中的任务不能单独取消，关闭本机 Rabi 会中断本机任务记录；已送出的远端推理可能继续，需核对原回执。

任务保存在本机 `data/video/jobs`，输入与成品在 `data/video/provider-input`、`data/video/provider-output`，运行日志在 `logs/video`。当前不自动删除历史、压缩或迁移文件。API 不返回本机文件路径。`succeeded` 说明本次 H3 回执对应的 MP4 已存在且容器头有效，不代表画面、动作和质量已由人工验收。

Manager `/api/events` 的 `plugin_event` 发布 `video.changed` 和 `video.progress`。客户端重新连接后回读快照。生成卡片显示当前处理阶段、该阶段的真实百分比、采样步数及已用时间；后端未提供计数的阶段使用滚动进度条，不估算整段视频完成比例或剩余时间。切换到解码、保存等新阶段时清除上一阶段百分比。排队时间单独从提交时刻计算，执行时间从 `startedAt` 计算。

`video.progress` 与任务快照提供 `progressStage`、`progressValue`、`progressMax`、`progressUnit` 和 `startedAt`；计数不可用时为 null。兼容字段 `progress` 表示当前节点的 0–1 进度，不是整段视频的完成比例。阶段标签来自模型清单的 `progressStages`，进度来自 ComfyUI 的 executing/progress 事件；不通过轮询日志估算。

## 验证

在本机源码目录执行：

```powershell
node --test src/plugins/io.rabiroute.manager.video/service.test.mjs
npm run build
npm run check:config
```

上线还须通过新安装版本验证插件启停、真实生成、视频播放、Host 退出后租约回收及目标电脑的鉴权访问。
