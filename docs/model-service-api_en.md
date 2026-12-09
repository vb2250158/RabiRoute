[简体中文](model-service-api.md) | English

# Share model services over HTTP

Open **Model services → API management** and select the computer that runs the models. The page lists its LAN addresses and connected RabiLink HTTPS relay addresses. An API key works at every address for the computer that issued it. LAN addresses follow that computer's LAN access setting. For WAN access, sign the model host into a RabiLink account and keep it connected to the relay.

Name the key, select callable models from the local model library, and choose 7, 30, 90, 180, or 365 days or no expiry. The default is 30 days. CLI entries are excluded. The duration starts when you save. Copy the key when you create it, since the full value is displayed once. Deleting a key ends access to inference and existing results for that key. Jobs already accepted continue running. API keys grant access to model inference only.

## Manage Codex API subscription accounts

Open **Model services → Model library → Large language models → Codex accounts** to see connected accounts. Quota appears under each username. For a new account, use **Add account** under **Settings → Subscriptions → Codex** in DSH on the model computer. Then refresh the list in RabiRoute and select the account to add. Removing an account requires confirmation. Its models are removed from RabiRoute and its DSH sign-in remains available.

Clients with model settings access can read `GET /api/model-services/codex-subscription-accounts`. The response lists connected accounts in `accounts` and accounts eligible to add in `available`. Add an account by sending `POST` with `{ "id": "…" }` to the same path. Remove it with `DELETE /api/model-services/codex-subscription-accounts/{id}`. For writes, set the `X-RabiRoute-Expected-Application-Generation-Id` and `X-RabiRoute-Expected-Manager-Instance-Id` headers from the list response's `identity`. Read the list to confirm an uncertain result. Responses include account IDs, usernames and whether sign-in is required. Credentials stay on the model computer.

## View call history

Select a computer under **Model services → Call history**. Filter by source, model type, or status, or search by caller, model, provider, or reference. API calls can show the key name, and Workbench calls can show the node and run. Rows include the execution location, status, duration, and reported input, output and cached tokens, credits, or audio seconds. Open a record to see full references and timestamps and preview a generated image or video and any retained reference media. Text calls record metadata, and usage comes from the service.

Open **Call history → Media storage** to set a combined limit for API images and videos on the selected computer. Leave the limit empty to retain media indefinitely. A limit removes the oldest generated files and uploaded reference images or videos first. Reference media in use is eligible after the job ends. Status, duration, usage, job IDs, and idempotency receipts are retained.

## Call from another computer

The model library, Workbench, shared catalog, and external `GET /models` use the same subscription catalog cache on the model host. After a restart, the host can restore a recent catalog from disk and refresh it in the background. The OpenCode catalog is scoped to the current connection credential, and the Codex catalog is scoped to currently connected accounts. The files contain model metadata and internal scope identifiers. External requests are filtered by the current API key permissions, and inference uses current authorization.

Replace `BASE_URL` with a complete address shown on the page and `API_KEY` with the saved key. Any HTTP client can call the API.

```sh
curl -H "Authorization: Bearer API_KEY" "BASE_URL/models"
```

| Request | Purpose |
| --- | --- |
| `GET /models` | List models authorized for this key. Use the returned `id` for requests and `kind` to identify the model capability. |
| `POST /chat/completions` | Send a `model` and text `messages` for a non-streaming completion. |
| `POST /audio/speech` | Send `model` and `input` for WAV audio. AutoDL IndexTTS2 also needs an HTTPS `reference_audio` and `Idempotency-Key`. |
| `POST /audio/transcriptions` | Send `model` and `file` as multipart form data. When both local models are authorized, pass `speaker_model` to include anonymous speaker segments. |
| `POST /search` | Send a search service `model` and `query`. |
| `POST /images` | Submit an image job with `Idempotency-Key`. Check `GET /images/{id}` and download the returned `content`. |
| `POST /assets?kind=image` | Upload a PNG, MP4, or WAV reference as the raw body with the matching `image`, `video`, or `audio` kind. Use the returned `id` in a local reference job submitted with the same key. |
| `POST /videos` | Submit a video job with a unique `Idempotency-Key` header. Retry the same job with the original key and parameters. |
| `GET /videos/{id}` | Check the job. A successful job returns its `content` path relative to `BASE_URL/`. |
| `GET /videos/{id}/content` | Download the MP4. The endpoint supports `Range`. Relayed uploads and individual download ranges are limited to 40 MiB by default. |

To add a model that uses an existing protocol, register the connection and model ID on its host. Clients can reload `GET /models` and use the same protocol for any authorized model. Workbench uses the model host's `invocation` field to select text generation, speech synthesis, or a video workflow. It reads workflow parameters from the host. To support a different upstream protocol, integrate it at the model service and expose the appropriate existing operation.

The local example uses MiniMax H3 for text-to-video. Pass Base64-encoded PNG images as `firstFrame` and `lastFrame`. For the multimodal reference model, pass uploaded asset IDs in `references`.

```sh
curl -X POST "BASE_URL/videos" \
  -H "Authorization: Bearer API_KEY" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: video-example-001" \
  -d '{"model":"minimax-h3-fl2va","prompt":"A slow pan across a quiet lake"}'
```

For AutoDL, take the model `id` and a workflow from `GET /models`. Submit `model`, `workflowId`, and the workflow's `parameters`. Requests use the AutoDL account and quota configured on the model host. See the [AutoDL workflow catalog](../packages/autodl-workflows/README.md) for inputs.
