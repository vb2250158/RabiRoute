[English](model-service-api_en.md) | 简体中文

# 对外提供模型 API

在「模型服务 → API 管理」选择运行模型的电脑。页面列出该电脑当前的局域网地址和已连接的 RabiLink HTTPS 中转地址。同一电脑发出的 API Key 可用于其所有地址。局域网地址沿用该电脑的局域网访问设置。广域网地址要求模型电脑登录 RabiLink 账号，并与中转服务保持连接。

添加 API Key 时填写名称，从有效期下拉菜单中选择期限，并勾选本机可用的模型。可选 7、30、90、180、365 天或长期有效，默认 30 天。CLI 不参与授权。天数从保存时开始计算。新密钥仅在创建时显示一次。删除密钥后，持有者无法继续调用接口或读取此前结果，已受理的任务继续执行。API Key 只用于模型接口。

## 添加和导入模型服务

「模型服务」按 API 连接列出模型和额度。点「添加服务 → 添加 API 模型」。使用 OpenAI 兼容接口时，填写完整的聊天接口地址、默认文本模型 ID 和密钥，保存后会读取模型目录。目录不全时，点「补充模型」，填写模型类型和 ID。

同一条 API 可以包含文本、图片、视频和语音等多种模型。「模型库」按输出类型分别列出，点「查看」可定位到同一台电脑上的对应服务，查看额度。标有「官方目录 · 权限待确认」的型号来自 [MiniMax 官方目录](https://platform.minimax.cn/docs/guides/models-intro)，具体权限以账号为准。调用还需相应功能已支持该接口协议。

电脑之间一次导入整条 API 连接和手动补充的模型，目标电脑独立读取服务商目录。两台电脑需要在线、登录同一 RabiLink 账号并安装支持导入的版本。先在来源电脑开启对应服务的模型共享，再在目标电脑点「添加服务 → 从其他电脑导入」，选择来源电脑和服务或订阅账号，点击「导入到本机」。

目标电脑会独立加密保存 API Key 或选中的 Codex、Grok 订阅授权。来源电脑离线后仍可调用，后续修改和移除不会同步。重复导入相同连接或已有账号会保留原配置。服务商轮换授权时可能需要重新登录。依赖本机客户端登录的服务和本地接口无法导入。若未收到确认，先刷新目标电脑的服务列表再决定是否重试。

## 在额度列表管理 Codex 账号

Codex API 的两种订阅接入都要求模型服务电脑配置 HTTP 或 HTTPS 代理，包括鹈鹕测试、模型目录、额度查询、搜索、文本生成和服务端续期。先检查账号代理，再检查进程的 `HTTPS_PROXY`、`HTTP_PROXY` 和 Windows 用户代理。仅开启系统隧道不能替代代理地址。

若提示需要代理，请检查代理地址以及 `NO_PROXY` 等绕过规则是否匹配 `chatgpt.com`、`auth.openai.com` 或 `api.openai.com`。若提示代理不可用，请检查监听端口和代理服务。修复后重试，Rabi 不会切换为直连。重新登录时，Rabi 也会在启动授权工具前检查代理。浏览器、Codex 桌面端以及代理软件自身的出口规则由各自的设置控制。

点击某一行的「重新登录」，授权区会显示该账号及其完整的本机备注。取消后改用「跨设备登录」仍保留同一账号。选择「改为添加新账号」后，原账号和备注会从授权区消失。

在本机的「账号额度」列表中，点击账号名下方的「删除账号」，核对账号后点「确认删除」。需要重新登录的账号也可以直接删除。RabiRoute 将停止使用该账号的模型，保留本机备注。此操作不会退出 Codex 桌面端，也不会注销 OpenAI 账号。如需同时清除备注，请先点「编辑」，清空内容并保存。

在「模型服务 → 服务列表 → Codex API」打开账号额度。「当前登录」标出本机 Codex 登录的账号。账号额度列表和批量鹈鹕测试的账号选择列表都会在账号名下方常驻显示已保存的备注。备注以明文保存在本机，请勿用来存放密码或双重验证密钥。

点「切换」，核对目标后点「切换并重启」。请先保存工作，退出桌面应用可能中断任务。主额度已用完、读数过期或无法取得时，确认框会提示风险。独立功能的额度不影响主额度分类。确认期间登录发生变化，请核对后再试。

Rabi 确认窗口与后端退出后才替换登录，将原登录保留在 Codex 的其他账号中，并按原启动方式重开应用。切换不修改模型和代理配置，使用同一登录文件的 CLI 也会读到新账号。未收录的账号不能从 Rabi 列表直接切回。换号前的本机登录文件保留最近两份受保护备份，旧备份不会自动导回。

本机登录通过核对后，页面会短暂检查新进程的连接、模型输出和原会话继续活动的数量。此检查不会发送测试消息。空闲、日志不可用或后端尚未就绪时，部分结果可能待确认。可在 Codex 中查看任务进度，不必再次切换。

支持正在运行的 Windows 商店版 Codex 和文件登录。旧授权无法补齐时，请按提示重新登录该账号。未确认退出时保留原登录。若启动结果待确认，请先查看 Codex 窗口和列表中的当前标记，再决定是否重试。

`GET /api/model-services/codex-desktop-account` 返回 `currentId`、`currentRevision`、`supported`、`busy`、`identity` 及可选的 `verification`。未匹配到已保存账号时，`currentId` 为 `null`。经用户确认后向同一路径发 `POST`（合同 2.0），携带下文的两个 Manager 身份头、目标账号 `id`、刚读到的 `currentId` 和 `currentRevision`（分别填入 `expectedCurrentId` 和 `expectedCurrentRevision`）及 `confirmRestart: true`。旧版页面请刷新后操作。请求断开后重新读取状态，避免重复重启。

### 主额度较低时自动切换

在「Codex API → 账号额度」底部打开「自动切换账号」，勾选可用的备用账号，拖动或用箭头调整优先级。只保存排序不会开启自动切换。开启后可关闭页面，RabiRoute 需保持运行。当前登录发生变化时，原规则会停用。

触发阈值可设为 0 至 99 的整数。设为 2% 时，只要 5 小时或 7 天主额度中较低的一项剩余不超过 2%，且第二次实时读取仍然如此，系统就会按顺序选择主额度剩余超过 2% 的已选账号，重启 Codex 并切换一次。设为 0% 时用完才切。启用时若已达到阈值，首次检查就可能触发重启。

桌面额度事件会触发合并复查，漏掉事件时后台也会定期核对。读数不明、已过期或需要登录的账号会跳过。网络故障、授权错误和单个模型的限额不会触发切换。重启前即停用规则，结果不明时不尝试下一个账号。自动切换接口 1.1.0 增加可选字段 `thresholdPercent`。旧数据按 0 读取，保存时省略该字段会保留现有值。

勾选自动恢复后，原会话上下文将由新账号继续处理。请只选择有权处理这些任务的账号。重启后先等待 Codex 自行恢复。桌面直连可用时，对仍停在原轮、明确空闲且无未决操作的中断任务，最多补发一次继续。手动停止、归档、已进入新轮次及等待确认的会话会跳过。直连修复需在本机确认，重启会中断在途任务。

`GET /api/model-services/codex-desktop-auto-switch` 返回当前登录、设置版本、优先级、最近检查结果和直连状态。向同一地址 POST 时带上当前 Manager 的两项身份请求头，并提交 `expectedRevision`、`expectedCurrentId`、`expectedCurrentRevision`、`order`、`targetIds`、`enabled`、`resume` 和 `confirmRestart`。启用需明确确认重启，优先级按 `order` 中被 `targetIds` 选中的账号排列。写入断线后先 GET 回读。恢复计数只代表已观察到活动或投递已确认，待确认数保留给用户核对。

## 添加和管理订阅账号

在模型服务电脑上打开「模型服务 → 服务列表 → 添加账号」。Windows x64 版可独立登录，无需安装 DSH。授权成功后，账号由本机加密保存，服务和额度自动更新。

- **Codex** 在服务行点「添加账号」，或在顶部「添加账号」中搜索 Codex，点「使用 ChatGPT 登录」。在模型服务电脑上用浏览器确认后，账号会自动加入列表。若浏览器拦截了新窗口，点「打开授权页」。从另一台设备访问时，请在账号面板选择「跨设备登录」并按提示输入设备码。模型电脑需安装 Codex CLI。每次登录使用独立的临时目录，保留客户端原有登录。可以重复添加不同账号，也可按需导入本机 DSH 授权。额度明细显示完整账号名。点「重新登录」后，请用弹窗标题中的账号完成授权。
- **WorkBuddy** 自动扫描本机国内版和国际版当前桌面登录记录，忽略历史备份。返回页面时自动重新扫描。国内版与已保存的账号和企业匹配时只显示一行，已有有效授权可直接使用。未授权时点「连接此账号」，按提示在官网确认。桌面账号变更时，自动跟随已连接的国内版账号。手动切换或单独添加其他账号后，保留你的选择。移除当前账号后需手动选择其他账号。国际版仅显示桌面登录状态。

登录接口为 `POST /api/model-services/subscription-login`。使用 `provider` 指定 `codex` 或 `workbuddy`，`action` 为 `start`、`poll` 或 `cancel`。仅 Codex 的 `start` 可选传 `mode`，默认 `browser` 由本机回调接收授权，`device` 返回设备码。连接扫描到的国内版账号或重新登录时用 `accountId` 指定 `desktop` 或 `accounts` 中的 `id`，确认授权时再次校验目标和身份，轮询与取消使用本次的 `loginId`。授权地址和设备码只在启动时返回，请勿转发。WorkBuddy 账号用 `GET /api/model-services/workbuddy-accounts` 查询，用 `POST` 提交 `action`（`activate` 或 `remove`）和账号 `id`。写入均使用对应账号列表返回的 Manager 身份头。

RabiRoute 每 24 小时自动续期一次已保存的 Codex 登录，即使登录仍有效。启动或唤醒后会补做错过的续期。与 Codex 桌面端共用的当前登录由桌面端续期。额度或模型请求在返回内容前收到 401 时，服务会尝试续期并重试一次。网络故障、限流和访问限制会单独提示。续期凭据缺失，或服务明确判定它已过期、被撤销、已使用或无效时，才需要重新登录。

已获模型设置权限的客户端可以读取 `GET /api/model-services/codex-subscription-accounts`。响应的 `accounts` 和 `available` 分别是已连接和可添加的账号。往同一路径 `POST` 提交 `{ "id": "…" }` 添加，向 `DELETE /api/model-services/codex-subscription-accounts/{id}` 请求移除。写入须从列表响应的 `identity` 取值，附上 `X-RabiRoute-Expected-Application-Generation-Id` 和 `X-RabiRoute-Expected-Manager-Instance-Id` 请求头。操作结果未确认时重新读取列表。接口返回账号标识、用户名和需要重新登录的状态，凭据留在模型电脑。

在「模型服务 → Codex API → 查看账号」中，点击账号或「编辑」打开 Markdown 源码，保存后在账号下方显示。链接在新标签页打开。RabiPC 按账号 ID 将备注保存为本机明文 Markdown 文件。能读取文件的人也能看到备注中的凭据。清空后保存可清除内容。本机 GET / PUT `/api/model-services/codex-subscription-accounts/:id/note` 读写备注。写入须附带读取时的 revision、markdown 和账号管理接口的两个 Manager 身份请求头，409 时重新读取并核对。

在「批量鹈鹕测试」中查看每个账号最近一次的结果，点缩略图或状态看详情。选择模型和思考强度，勾选账号后点「开始测试」。浏览器会记住模型和思考强度。切换模型时保留仍可用的勾选项。「已实测」表示该账号曾成功调用此模型。「未列出 · 可试用」表示此模型在其他账号的目录可见，本机可单独勾选试用。全选会跳过未验证的试用账号。

各账号并发请求，分别消耗订阅额度，不切换桌面登录。测试由本机 RabiRoute 执行，关闭窗口或浏览器后仍会继续，请保持 RabiRoute 运行。点「查看正在进行的测试」回到进度网格，点卡片查看正文和工具状态。单次生成最多等待 10 分钟。「停止全部」会中止未完成的请求，已发送的请求仍可能计费。

如果测试在后台结束，点「查看测试结果」先看完整批次。看完后关闭再打开就会回到账号列表。当前浏览器按账号保存最近的结果，包括失败和停止的记录。只重测部分账号会保留其余账号的结果。「清除缓存」可清除当前浏览器保存的测试结果。

在账号列表中点「编辑」旁的「登录此账号」即可切换本机 Codex 账号，无需勾选或先做测试。核对账号并确认「切换并重启」后才会更改登录，原有勾选保持不变。当前账号标记为「当前登录」。

结果页按周期显示各账号的剩余额度。刷新额度不会重新发起测试。每个账号测试结束后，也可在结果卡或详情中点「登录此账号」。缓存结果也支持此操作。

`POST /api/model-services/codex-batch` 接收 `ids`（1–64 个同模型 Codex 订阅服务 ID）、`model`、`input` 和 `reasoningEffort`（`low`、`medium`、`high`、`xhigh`）。SSE 的 `progress` 事件按 `index` 返回正文快照、工具状态与完成或错误结果。连接断开后不自动重试。单次 `generate-text` 亦支持可选的 `reasoningEffort`。

本机后台测试使用同一路径下的 `POST /start`，另传 UUID v4 格式的 `id`，仅接受固定鹈鹕测试提示词。每次运行的插件在内存中保留当前或最近一批。用 `GET /current` 核对任务，`GET /:id/events` 订阅快照及进度，`DELETE /:id` 停止该批。断开订阅不停止生成。提交回执不明时只查询原任务，勿重复提交。

在「模型服务 → API 管理 → 搜索服务」配置独立的搜索提供商。已配置的服务可在 API Key 的模型权限中授权，通过 `/search` 调用。

工作台的「联网搜索」按 Codex 模型列出服务。同一模型连接多个账号时，只需选择一次。当前账号限流、额度用尽或需要重新登录时，工作台会尝试同模型的其他已授权账号。可在「Codex 账号」中查看各账号的额度。

## 查看远端模型目录

重新打开远端模型库时，页面核对当前连接和目标电脑身份，优先显示已保存的 语音模型目录，再在后台刷新。退出登录、切换电脑或读权限失效会清除页面中的旧目录。缺少身份校验合同的旧节点继续实时读取。

## 查看媒体模型额度

「模型服务」的「额度」列从所选的模型电脑读取 AutoDL 钱包余额和火山豆包语音合成资源包的剩余字符。资源包有到期时间时显示倒计时。两个查询都使用模型电脑上的独立凭据，模型推理的 API Key 继续用于原来的调用。

在运行 Manager 的模型电脑上，通过该服务的私有环境配置 `RABIROUTE_AUTODL_DEVELOPER_TOKEN`。火山豆包使用具有语音资源包查询权限的 `RABIROUTE_VOLCENGINE_ACCESS_KEY_ID` 和 `RABIROUTE_VOLCENGINE_SECRET_ACCESS_KEY`。用 `RABIROUTE_VOLCENGINE_SPEECH_PROJECT` 指定该语音连接所在的项目，省略时查询 `default`。凭据不会返回到浏览器。

## 查看调用记录

外部模型调用的来源 IP 在详情的调用方一行显示。局域网直连记录连接对端地址，公网中转使用 Relay 签名传递的入口地址。旧记录或中转缺少可验证的来源时，这一项留空。

在「模型服务 → 调用记录」选择电脑，按来源、模型类型或状态筛选，也可搜索调用方、模型、提供方和编号。调用方可显示 API Key 名称或工作台调用来源，提供方列显示服务、主机和模型。列表展示时间、状态、耗时，以及服务方已上报的 Token、额度或音频秒数。详情显示主机、模型字段、模型显示名和已保存的参数。图片和视频可预览生成结果与仍保留的参考素材。

调用记录默认显示全部机器，按时间合并已授权的电脑记录。已有列表、分页和详情优先使用当前浏览器会话中的缓存；页面可见时后台更新，离线电脑继续显示可用的缓存记录。滚动到媒体行时才制作并缓存图片或视频缩略图，打开详情后可查看原图或播放视频。「全部机器」下的媒体容量按钮管理本机，选中某台电脑可查看该电脑的容量。

运行和排队中的调用放在列表顶部，可按「运行中」或「排队中」筛选。运行时长从开始执行计算，等待时长从请求入队计算。视频服务有上报时会显示当前阶段、已完成的步骤和所在电脑的队列位置。进行中的状态在页面可见时独立更新，旧版电脑仍可显示已上报的活动记录和时间。

「调用记录 → 媒体容量」可为所选电脑的 API 图片与视频设置合计容量。默认留空并长期保留。启用上限后，生成结果和已上传的参考图片、视频超出容量时，最早的文件会先清理。正在被任务使用的参考素材等任务结束后再参与清理。调用状态、耗时、用量、任务编号和幂等回执继续保留。

## 从其他电脑调用

打开 RabiLink 的「生成记录」页面（中转站点下的 `/api/rabilink/model-history/`），填入「API 管理」给出的 HTTPS 广域网中转地址和 API Key。连接成功后，地址和 Key 保存到当前浏览器，可从「API 连接 → 清除保存」移除。页面显示此 Key 提交的图像和视频任务，包括排队、运行及历史记录。点击有文件的作品即可预览或下载。

模型库、工作台、共享目录和外部 `GET /models` 读取模型电脑上的同一份订阅目录缓存。模型电脑重启后可以从文件恢复近期目录，并在后台更新。OpenCode 的目录按当前连接凭据匹配，Codex 的目录按当前已连接账号匹配。缓存文件只保存目录所需的模型信息和内部匹配标识。外部请求仍按当前 API Key 权限过滤，实际模型调用会检查当前授权。

把 `BASE_URL` 换成页面列出的完整访问地址，`API_KEY` 换成创建时复制的密钥。调用方可以直接使用 HTTP 客户端。

```sh
curl -H "Authorization: Bearer API_KEY" "BASE_URL/models"
```

| 请求 | 用途 |
| --- | --- |
| `GET /models` | 列出此 Key 已授权的模型，`kind` 表示模型能力。用返回的 `id` 调用。 |
| `GET /models?view=jobs` | 读取同一 Key 的图像和视频任务。可用 `status=active` 或 `status=finished` 筛选。返回 `jobs`、`queued`、`running` 和 `nextCursor`。下一页传 `cursor`，`limit` 支持 1–100，默认 30。 |
| `POST /chat/completions` | 传 `model` 和文本 `messages`，返回非流式对话结果。 |
| `POST /audio/speech` | 传 `model`、`input`，返回 WAV。AutoDL IndexTTS2 需要 HTTPS `reference_audio` 和 `Idempotency-Key`。 |
| `POST /audio/transcriptions` | 以 multipart 发送 `model` 与 `file`。两类模型均已授权时，可传本机 `speaker_model` 返回匿名说话人分段。 |
| `POST /search` | 传联网搜索服务的 `model` 与 `query`。 |
| `POST /images` | 提交图像任务，带上 `Idempotency-Key`。通过 `GET /images/{id}` 查状态，再下载 `content`。 |
| `POST /assets?kind=image` | 上传参考素材。请求正文直接放 PNG、MP4 或 WAV，`kind` 对应 `image`、`video` 或 `audio`。返回的 `id` 可用于同一 Key 的本地多模态任务。 |
| `POST /videos` | 提交视频任务。请求头带上唯一的 `Idempotency-Key`。同一 Key 重试同一任务时，沿用原幂等键和原参数。 |
| `GET /videos/{id}` | 查询原任务。任务成功时返回相对于 `BASE_URL/` 的 `content` 路径。 |
| `GET /videos/{id}/content` | 下载 MP4。支持 `Range`。中转上传和单段下载默认最多 40 MiB，大视频可分段下载。 |

增加使用现有协议的模型时，在模型主机登记连接和模型 ID。调用方重新读取 `GET /models` 后即可按相同协议调用已获授权的模型。工作台从模型主机读取 `invocation`，据此选择文本生成、语音合成或视频工作流。视频参数来自主机返回的工作流定义。接入不同的上游协议时，由模型服务把该协议接入现有调用方式。

在「模型库 → 视频生成模型」点击 ComfyUI 的「详情」，即可查看所选电脑上的 MiniMax H3 工作流。`minimax-h3-fl2va` 支持纯文字生成，也支持图生视频。图生视频传入 `prompt` 和 `firstFrame`（起始图）、`lastFrame`（结束图）或两者。`minimax-h3-ref2va` 用于多模态参考，将 `/assets` 返回的素材 ID 填入 `references`。

```sh
curl -X POST "BASE_URL/videos" \
  -H "Authorization: Bearer API_KEY" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: video-example-001" \
  -d '{"model":"minimax-h3-fl2va","prompt":"A slow pan across a quiet lake"}'
```

ComfyUI 和 AutoDL 共用 `POST /videos` 提交、`GET /videos/{id}` 查进度和 `GET /videos/{id}/content` 下载。同一个 API Key 可调用其授权范围内的工作流。AutoDL 的 `GET /models` 条目提供工作流 ID（`workflows`）和输入定义（`inputRules`）。

先使用同一个 API Key 和 Base URL 把 PNG 文件的原始字节发给 `POST /assets?kind=image`，取返回的 `id`。在两种工作流中都可以把图片写成 `{"assetId":"IMAGE_ID"}`，或直接填 PNG 纯 Base64（去掉 `data:image/png;base64,` 前缀）。

| 工作流 | `POST /videos` 请求示例 |
| --- | --- |
| 本地 MiniMax H3 | `{"model":"minimax-h3-fl2va","prompt":"微风吹过湖面","firstFrame":{"assetId":"IMAGE_ID"}}` |
| AutoDL H3 首尾帧 | `{"model":"api:MODEL_ID","workflowId":"minimax_h3_lightx2v","parameters":{"prompt":"微风吹过湖面","first_frame":{"assetId":"IMAGE_ID"},"last_frame":{"assetId":"END_IMAGE_ID"}}}` |

画布可以直接把已上传的素材节点连到对应工作流字段。AutoDL 由 RabiLink 自动生成有效期 24 小时的素材地址，复用模型主机配置的 AutoDL 账户及额度。已有的 HTTP(S) 素材地址仍可作为 AutoDL 媒体值。其他字段见 [AutoDL 工作流目录](../packages/autodl-workflows/README.md)。
