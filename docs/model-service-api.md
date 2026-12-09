[English](model-service-api_en.md) | 简体中文

# 对外提供模型 API

在「模型服务 → API 管理」选择运行模型的电脑。页面列出该电脑当前的局域网地址和已连接的 RabiLink HTTPS 中转地址。同一电脑发出的 API Key 可用于其所有地址。局域网地址沿用该电脑的局域网访问设置。广域网地址要求模型电脑登录 RabiLink 账号，并与中转服务保持连接。

添加 API Key 时填写名称，从有效期下拉菜单中选择期限，并勾选本机可用的模型。可选 7、30、90、180、365 天或长期有效，默认 30 天。CLI 不参与授权。天数从保存时开始计算。新密钥仅在创建时显示一次。删除密钥后，持有者无法继续调用接口或读取此前结果，已受理的任务继续执行。API Key 只用于模型接口。

## 管理 Codex API 订阅账号

在「模型服务 → 模型库 → 大语言模型 → Codex 账号」查看已连接账号。额度按用户名显示。新账号先在模型电脑的 DSH「设置 → 订阅 → Codex」通过「添加账号」登录，再回 RabiRoute 刷新并选择要添加的账号。移除需要确认，移除后该账号的模型不再出现在 RabiRoute，DSH 中的登录可继续使用。

已获模型设置权限的客户端可以读取 `GET /api/model-services/codex-subscription-accounts`。响应的 `accounts` 和 `available` 分别是已连接和可添加的账号。往同一路径 `POST` 提交 `{ "id": "…" }` 添加，向 `DELETE /api/model-services/codex-subscription-accounts/{id}` 请求移除。写入须从列表响应的 `identity` 取值，附上 `X-RabiRoute-Expected-Application-Generation-Id` 和 `X-RabiRoute-Expected-Manager-Instance-Id` 请求头。操作结果未确认时重新读取列表。接口返回账号标识、用户名和需要重新登录的状态，凭据留在模型电脑。

## 查看调用记录

在「模型服务 → 调用记录」选择电脑，按来源、模型类型或状态筛选，也可搜索调用方、模型、提供方和编号。API 调用可显示 Key 名称，工作台记录可显示节点和运行编号。列表保留执行位置、状态、耗时及上报的输入、输出与缓存 Token、额度或音频秒数。点击「查看详情」可读取完整编号、时间与用量，图片和视频可预览生成结果和仍保留的参考素材。文字调用记录保存元数据，用量以服务方上报为准。

「调用记录 → 媒体容量」可为所选电脑的 API 图片与视频设置合计容量。默认留空并长期保留。启用上限后，生成结果和已上传的参考图片、视频超出容量时，最早的文件会先清理。正在被任务使用的参考素材等任务结束后再参与清理。调用状态、耗时、用量、任务编号和幂等回执继续保留。

## 从其他电脑调用

模型库、工作台、共享目录和外部 `GET /models` 读取模型电脑上的同一份订阅目录缓存。模型电脑重启后可以从文件恢复近期目录，并在后台更新。OpenCode 的目录按当前连接凭据匹配，Codex 的目录按当前已连接账号匹配。缓存文件只保存目录所需的模型信息和内部匹配标识。外部请求仍按当前 API Key 权限过滤，实际模型调用会检查当前授权。

把 `BASE_URL` 换成页面列出的完整访问地址，`API_KEY` 换成创建时复制的密钥。调用方可以直接使用 HTTP 客户端。

```sh
curl -H "Authorization: Bearer API_KEY" "BASE_URL/models"
```

| 请求 | 用途 |
| --- | --- |
| `GET /models` | 列出此 Key 已授权的模型，`kind` 表示模型能力。用返回的 `id` 调用。 |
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

本地视频示例使用 MiniMax H3 文生视频。首尾帧可使用 `firstFrame` 和 `lastFrame` 传入 Base64 编码的 PNG。选择多模态参考模型时，用 `references` 传入上传返回的素材 ID。

```sh
curl -X POST "BASE_URL/videos" \
  -H "Authorization: Bearer API_KEY" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: video-example-001" \
  -d '{"model":"minimax-h3-fl2va","prompt":"A slow pan across a quiet lake"}'
```

调用 AutoDL 时，使用 `GET /models` 返回的模型 `id` 和工作流 `workflows`，提交 `model`、`workflowId` 和该工作流需要的 `parameters`。调用复用模型主机配置的 AutoDL 账户及额度。工作流参数见 [AutoDL 工作流目录](../packages/autodl-workflows/README.md)。
