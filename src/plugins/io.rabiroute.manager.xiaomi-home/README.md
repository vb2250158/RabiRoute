<!-- docs-language-switch -->
<div align="center">
<a href="./README_en.md">English</a> | 简体中文
</div>
<!-- /docs-language-switch -->

# Xiaomi Home Manager 插件

米家 Setup 另提供[扫地机云地图连接（实验）](../../../../docs/vacuum-cloud-map.md)：米家扫码会话由同一组件保护保存，Agent 共用只读设备与原始文件接口。支持 version-2 解码和地图显示，位置快照时效未验证；尚未提供坐标导航或机器人音频桥接，不新增后台地图轮询；页面可显式开启5/10/30秒刷新。

RabiRoute 的唯一 `xiaomiHome` 消息端。它通过 Home Assistant REST API 提供设备目录和状态查询，通过 WebSocket 订阅状态变化，并提供 typed capability 动作门、有人移动事件和本机摄像头 artifact 账本。

插件用同一组可执行合同注册全部 54 个精确接口，包括部署 SSE、地图 HTML、录像 Range 和 MP4 字节读取；原生账号、回执与设备服务继续拥有业务状态。入口、取消和验收边界见[接口合同](../../../../docs/xiaomi-home-api-contract.md)。

消息端菜单、卡片、登录、设备协议、事件监听、设置与回执服务由本插件提供。构建生成独立 `manager-runtime.mjs`，并把 HA 安装脚本和摄像头子进程放入包内 `resources/`、`workers/`；运行不依赖源码目录。Manager 只通过 `host.message-endpoints@1` 提供原有 Route 执行、共享鉴权、存储与超时等资源。禁用插件会移除本端入口和接口，停止并等待本端子进程退出，保留原账号、设置、事件账本与回执；重新启用沿用这些记录。

## 配置与授权

米家适配器的「小米账号」标签页提供统一扫码连接，复用原有受保护的小米云会话；扫地机地图等现有功能使用同一会话。小米云连接与 Home Assistant 长期访问令牌分别管理。摄像头录像是否可用仍取决于实际接入的数据源。

连接故障与授权提示在连接卡片处理；事件监听状态和重新检查入口位于监听开关旁，录像关闭时显示“已关闭”；连接成功后即可控制设备。米家卡片顶部仅保留整体状态，不再重复展示“环境和依赖”告警列表。尚未保存的开关变化单独标记，不冒充已生效状态。

### Home Assistant 安装与启动

安装时显示当前阶段与进度条。下载阶段按实际接收字节显示百分比和已下载 / 总大小；管理员确认、Hyper-V 启用、镜像校验、解压、虚拟机创建及网络等待使用动态进度条，不估算总体百分比。页面通过本机 `GET /api/agent/xiaomi-home/deployment/events` 订阅安装器状态变化，刷新页面后继续显示当前状态，离开页面释放订阅。需要重启或安装失败时停止进度条并显示对应说明；安装完成仍需单独检查服务是否就绪。

连接卡片先显示“Home Assistant 安装与启动”。已有 Docker 安装选择“本机 Docker 容器”并填写容器名称；检测结果显示官方镜像、容器位置和 `/config` 的实际挂载目录。引擎不可达显示“安装状态未知”，不会误报未安装；找不到指定容器才显示“未找到安装”。Setup 中的“安装 Home Assistant OS”自动按页面显示的本机预设路径安装 Hyper-V 虚拟机：检查并启用 Hyper-V、下载官方稳定版 VHDX、校验 SHA256、创建 2 核 / 2 GiB 虚拟机，并在本机动态分配回环端口。首次启用需要 Windows 管理员确认，要求重启时暂停；重启后再次点击安装继续。路径固定在米家本机运行目录的 `home-assistant-os/`，不由浏览器传入。已有 Docker 容器只保留检测和启动；不会自动安装 Docker Desktop。Windows 虚拟机或远端安装选择“外部服务”，由其宿主管理启动。

启用“启动 Rabi 时自动启动 Home Assistant”并保存后立即执行一次启动检查，此后米家插件启动时自动复用或启动该容器。Windows Docker Desktop 引擎离线时，启动动作尝试官方 `docker desktop start`；失败显示错误，不改用任意脚本。仅管理官方 Home Assistant 镜像且本机 `8123/tcp` 端口映射与已保存服务地址一致的容器，启动使用检测得到的不可变容器 ID。请求串行化，已就绪不重复启动；就绪等待最多 60 秒，失败后可以重试。关闭 Rabi 取消等待，但不会停止共享的 Home Assistant 容器或 Docker 引擎。

部署绑定与自动启动开关由本机 `home-assistant-deployment.json` 唯一保存，独立于登录凭据和 Route 策略。`GET/PUT /api/agent/xiaomi-home/deployment` 与 `POST /api/agent/xiaomi-home/deployment/start`、`POST /api/agent/xiaomi-home/deployment/install` 接受已鉴权且启用的远端连接；修改要求当前 Manager lifecycle fence 与部署 revision。安装和启动仍在 Manager 所在电脑执行，保留系统管理员交互与安装归属检查。启动是按目标状态执行的幂等操作。页面只有在已保存地址的服务就绪后才允许打开登录和令牌页。小米账号仍在[小米官方集成](https://github.com/XiaoMi/ha_xiaomi_home/blob/main/doc/README_zh.md)中授权。

在 WebGUI 的“消息适配器”中为当前 Route 添加“米家 / Xiaomi Home”，展开后先在 Setup 标签提交 Home Assistant 地址和长期访问令牌，再在设置标签配置事件、设备控制和录像。首次保存前，完整设置来自插件 Profile；首次保存后，本机 Xiaomi Home 运行目录中的 `settings.json` 是策略设置真源。Manager 使用 revision 围栏与原子写入热加载客户端、事件监听和录像抓取，无需编辑 `dist/plugins/profiles/desktop.json`。

登录凭据只由本机受保护凭据库保存：Windows 使用当前用户 DPAPI，其它系统使用权限受限本机密钥和 AES-256-GCM。Route 配置、设置文件、日志和 API 响应不会保存或回显明文 token。认证请求必须携带当前 Manager lifecycle fence 与稳定 `Idempotency-Key`；地址和候选令牌会先一起验证，随后才提交。录像内容复用 Manager 连接鉴权，无独立读取凭据。

所有 PUT/POST/DELETE mutation 都要求从当前 Manager `/meta` 取得并携带：

- `x-rabiroute-expected-application-generation-id`
- `x-rabiroute-expected-manager-instance-id`

WebGUI 使用相对 Manager API，并在每次保存前重新读取 `/meta`，不固定或扫描 Manager 端口。

从已授权的局域网 WebGUI 可以读取健康状态并保存该消息端配置。设备目录、控制动作和录像内容也可使用已有连接鉴权；安装部署操作仍在本机执行。

Home Assistant 连接成功后即可控制设备，不再提供额外设备控制开关。动作仍使用稳定幂等键和最新状态版本。

默认可使用配置的 Home Assistant 域名、公网地址和 HTTP(S) 端点。只有显式设置 `allowPublicBaseUrl=false` 才限制到回环或私网 IP，`allowInsecurePrivateHttp=false` 才要求非回环地址使用 HTTPS；已有显式设置继续生效，两项均可在设置页修改。基础地址须为不含凭据、路径、查询或 fragment 的 origin，REST 重定向遵循相同的用户设置；跨 origin 不携带原地址的认证头。

同一设备动作的完整 intent 会绑定到持久 `Idempotency-Key` receipt。并发请求和 Manager 重启只会读取或恢复同一 receipt；不同 intent 返回冲突。外部调用结果不确定时仅做 Home Assistant 状态读回，无法确认就停止，绝不自动重发设备动作。

## 事件与摄像头录像

音箱播报、媒体动作参数与持久回执查询见[家庭设备 Agent 接口](../../../../docs/home-device-agent-api.md)。在设置页维护 `speechBindings`；媒体动作按 HA feature 开放，服务受理不证明发声。动作摘要绑定当前 HA origin，旧回执可读，旧摘要键重提返回冲突。

`eventDeliveryMode=significant` 默认只投递离线、事件和移动告警。事件监听器内部支持指定设备的状态变化，但当前设置接口未提供 `monitoredEntityIds`，不要把它写入设置。`all` 模式投递其它设备的实际状态变化，普通属性刷新不触发状态变化事件。摄像头移动实体必须在真实 Home Assistant 资源枚举后加入 `cameraMotionEntityIds`；不要仅凭名称猜测摄像头归属。

事件历史保留在所属角色的 `xiaomi-home-events.jsonl`，以事件 `occurredAt` 写入 `time`/`isoTime`。Manager 通过单写入队列异步追加（最多 64 个待处理事件、每条不超过 256 KiB），角色目录缺失时不重建。写入失败记录脱敏审计，事件路由仍继续。该历史保持追加语义，不承诺跨重启去重；本次不增加自动轮转、归档或删除，也不迁移旧记录。

小米官方 Home Assistant 集成不提供摄像头图片或视频流。社区链路可使用 Xiaomi Miot Auto 暴露的 `motion_video_*` 属性：抓取 Worker 读取 HTTP(S) HLS，处理 AES-128 分片并合并 MP4，再登记为本机 artifact。`cameraClipCaptureEnabled` 默认关闭；开启后 `cameraClipAllowedHosts` 留空不限域名，用户填写名单时同时限制重定向、分片和密钥地址。相对媒体地址按重定向后的播放列表地址解析。

录像列表和元数据通过 `/api/agent/xiaomi-home/artifacts` 读取；内容通过 `/api/agent/xiaomi-home/artifacts/:artifactId/content` 读取，复用 Manager 连接鉴权，支持 HTTP Range，并记录读取审计。临时云 URL 和本机文件路径都不会直接交给 Agent。

### HA OS 安装边界

启动检查会沿 Hyper-V 检查点磁盘链确认安装归属；同目录且回溯到安装时创建的基础磁盘的检查点可以继续使用，外部磁盘和循环链会被拒绝。

服务就绪后，Rabi 使用系统分配的本机回环端口连接 Hyper-V 实际网卡地址；来宾中的 Core 端口通过检查 80 和 8123 确定。旧版凭据仅在旧转发与虚拟机归属得到核验后迁移；Core 恢复后重新读取地址。DHCP 更换地址不会撤销同一所属 VM 的历史转发证明：旧回执的 VMID、端口及原系统映射仍须精确一致，凭据只发送到当前已核验 VM 的动态连接。缺失或不匹配的回执、外部来源凭据和逻辑地址不匹配仍拒绝迁移，不重建固定端口转发。

托管部署记住最近一次通过就绪检查的本机端口。同一虚拟机重启后优先复用原地址，让浏览器继续使用 Home Assistant 的「保持登录状态」。端口不可用或虚拟机更换时重新分配。浏览器会话由 Home Assistant 管理，Rabi 的 API 凭据继续使用本机受保护存储。

预设路径必须在本机固定磁盘且不经过 reparse point。下载需要至少 40 GiB 空间；只接受官方 GitHub 稳定 release 的 VHDX ZIP 与 SHA256。已有磁盘和同名其他程序创建的虚拟机不覆盖。安装器使用独立互斥锁防止重复创建，不自动重启 Windows，不创建 LAN 防火墙放行规则。安装状态不等于服务就绪；Manager 另行检查 Home Assistant HTTP 响应。首次初始化、Home Assistant 账号和小米授权仍由用户完成。

HA 由现有插件托管的隐藏子进程检查与恢复，不再注册独立的 HA 恢复计划任务。Rabi 的管理员启动、降级提示、有界保活、Core 恢复和摄像头落盘见[摄像头与 HA 恢复](../../../../docs/home-camera-events.md)。旧 HA 恢复任务与 ProgramData 文件只在人工确认迁移验收后清理，源码不会自动删除。

## 全部设备查询与控制

通过[家庭设备接口](../../../../docs/home-device-agent-api.md)查询全部已接入 HA 实体，发现其当前按钮、设置与结构化动作。`home.entity.action@1` 与原有动作共用连接鉴权、生命周期／状态／Schema 校验和持久回执；上游音视频流和地图限制如实报告。

米家栏新增“设备列表”，按 HA 登记设备显示卡片，可查询单项状态、查看 Agent 能力并预演／测试动作。扫地机详情有地图快照刷新和选点，导航指令尚未验证。见[设备使用说明](../../../../docs/user-guide/home-devices.md)。


地图页的手动遥控与 Agent 共用 `/vacuum-remote` 会话接口，设备动作仍通过 HA。进入前确认清扫暂停，初始化后支持前进/左右转与松键停止；视频不设播放时长上限，中继失败可显式重新连接。详见[设备 API](../../../../docs/home-device-agent-api.md)。

## 候选发布与原生 owner 退役

候选准备只读取原设置和录像账本，构造不创建运行目录、不重写 `artifacts/index.json`，也不启动 Home Assistant 恢复、事件监听或 Activity 订阅。同步 publication 只切换当前 activation 的 owner 指针，失败时可回滚；已经发布的旧实例继续拥有自己的资源。

发布成功后，插件先等待 `previousRetirement` 确认真正完成，再核对本 activation 的取消信号。随后 `XiaomiHomeRuntimeController.activate` 重新读取最新设置、凭据与完整录像账本，初始化派生索引并启动原有 deployment/monitor/activity owner。旧实例在候选准备后新增的记录不会被旧快照覆盖。等待期间公开接口返回 `503 xiaomi_home_runtime_starting`，这是运行状态，不是新功能许可。显式 Manager 只读模式保留读取合同，但不做启动初始化、自动恢复或订阅。

退役只关闭本 activation 的 HTTP 注册、遥控／视频资源、部署恢复和 monitor；会等待已接受的事件投递、录像抓取、Activity 保存以及 socket 实际关闭。旧录像抓取完成后不再追加事件投递。设置热切换也先等待旧 monitor/capture 退出，再订阅新配置。停止使用同一个 Promise，取消或超时不表示资源已经释放；未确认的旧 owner 不能被新实例绕过。发布后的初始化失败不回滚已经完成的持久写入，只清理当前实例。

现有设备来源、设置 revision、动作幂等回执、生命周期请求头和连接权限保持原合同。相关测试使用临时目录、受控部署／网络／投递依赖与真实插件 generation；不代表真实设备、Hyper-V、跨重启恢复或全天运行已经验收。

## HAOS 只读启动诊断

已有自动恢复观察通过原部署接口的可选 `diagnostics` 返回最近观察时间、虚拟机状态、当前来宾 IPv4 与未就绪分类。只有安装归属校验通过才返回虚拟机及网卡信息；权限或查询失败继续报错，不冒充“未找到虚拟机”。观察不写状态文件、不启动或重启虚拟机、不读取日志或控制台，不携带令牌。诊断仅是带时间的观察快照，不证明已发布可用连接；Core 就绪仍需原有端点与身份验证。

自动启动只启动已确认归属且处于 Off 的 HAOS VM；Running VM 的 Core 尚未就绪时只观察，不自动关闭或重启，以免打断首次镜像拉取或更新。启动内存不足（包括本次 Start-VM 的 0x800705AA）按原冷却时间等待，不消耗启动重试预算；资源恢复后无需点击页面即可自动续起。预算计数仅属于当前插件 runtime，不持久化。等待与具体失败由本次子进程的唯一结构化结果回传；全局 status.json 仅供状态展示，不据旧状态判定资源等待。
