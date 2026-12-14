English | [简体中文](README.md)

# Social media publishing and data

Publish content to Chinese and international social platforms. Backed by the [`dreammis/social-auto-upload`](https://github.com/dreammis/social-auto-upload) (MIT) `sau` CLI.

## Platform accounts and capabilities

Open **Message services → Add message endpoint → Social platforms** to configure an available inbox, then link it to a role. The platform endpoint receives messages, records them, and replies through the originating account. See the [integration assessment](../../../docs/social-media-integration-assessment_en.md) for platform permissions and coverage.

This plugin provides video, image post, and article publishing and public data reads. Publishing selects an account saved in `sau`. Each inbox endpoint uses the platform's messaging authorization and callback settings.

## Supported platforms

| Platform | Video | Images | Article |
| --- | --- | --- | --- |
| Bilibili | ✓ | | |
| Douyin | ✓ | ✓ | |
| Xiaohongshu | ✓ | ✓ | |
| Kuaishou | ✓ | ✓ | |
| WeChat Channels | ✓ | | |
| WeChat Official Accounts | | | ✓ |
| Weibo | ✓ | | |
| Zhihu | ✓ | | ✓ |
| Baijiahao | ✓ | | |
| Dayu | ✓ | | ✓ |
| Alipay Life Account | ✓ | | |
| Hupu | ✓ | | |
| Xueqiu | | | ✓ |
| YouTube | ✓ | | |
| Facebook | ✓ | ✓ | |
| Facebook Page | ✓ | ✓ | |

TikTok uses the repository's own Chrome uploader and has no `sau` subcommand, so it is out of scope here.

## Install

This plugin does not bundle the CLI. Run once in the `social-auto-upload` repository root:

```powershell
uv pip install -e .
# Video publishing also needs a browser engine
$env:PLAYWRIGHT_DOWNLOAD_HOST="https://npmmirror.com/mirrors/playwright"
patchright install chromium
```

Log in and save a session before the first use of each platform:

```powershell
sau bilibili login --account my-account
```

## Risk

- **Not an official channel.** Everything drives a saved browser session.
- **Medium-to-high account risk.** Platform risk control acts on the account itself, not just the IP.
- **No preview mode.** The CLI has no fill-only switch, so a call publishes for real, and a timeout may already have published.
- **Xiaohongshu is especially sensitive.** Its `robots.txt` is a site-wide `Disallow`, and the leading open-source project in this space was removed after a platform compliance notice.

## API

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/social-media/status` | Report whether the CLI is installed, plus platforms and publication kinds |
| GET | `/api/social-media/platforms` | List platforms and kinds |
| GET | `/api/social-media/capabilities` | Report each platform's publishing types, data methods, message endpoint, and local state |
| POST | `/api/social-media/publish` | Publish one item for real |
| GET | `/api/social-media/youtube/video/:id` | Read a public video and available statistics |
| GET | `/api/social-media/youtube/channel/:id` | Read a public channel and available statistics |
| GET | `/api/social-media/youtube/video/:id/comments` | Page through published comments on a public video |
| GET | `/api/social-media/tiktok/profile` | Read the authorized user's public profile |
| GET | `/api/social-media/tiktok/videos` | Page through the authorized user's public videos and statistics |
| GET | `/api/social-media/tiktok/video/:id` | Read one public video on the authorized account |
| GET | `/api/social-media/collect/status` | Report whether the collection service is configured and reachable |
| POST | `/api/social-media/collect/parse` | Submit one Douyin/TikTok link, returns a task id |
| GET | `/api/social-media/collect/task/:taskId` | Read one collection task |

`publish` requires `platform`, `kind`, `account` and `title`, plus `file` (video), `images` (images) or `contentFile` (article) according to `kind`.

Set `RABIROUTE_YOUTUBE_DATA_API_KEY` in the Manager's environment for [YouTube Data API v3](https://developers.google.com/youtube/data/guides/authentication). Set `RABIROUTE_TIKTOK_DISPLAY_ACCESS_TOKEN` to an authorized [TikTok Display API](https://developers.tiktok.com/docs/en/display-api-overview) token. Profiles require `user.info.basic` and videos require `video.list`. Pass the returned `nextCursor` as `cursor` on the next list request. The capabilities response includes configuration state only.

## Collection

Collection is **read-only against public content** and keeps its risk separate from publishing. It talks to a self-hosted
[`Evil0ctal/Douyin_TikTok_Download_API`](https://github.com/Evil0ctal/Douyin_TikTok_Download_API) (Apache-2.0), which is still not an official platform API.

Two plugin configuration keys, kept local and never accepted from a request:

| Key | Purpose |
| --- | --- |
| `collectBaseUrl` (or `baseUrl`) | Your collection service, e.g. `http://127.0.0.1:8000` |
| `collectApiKey` (or `apiKey`) | That service's API key; may be empty |

Deploy the service (upstream maps container port 80 to local 8080):

```powershell
docker run -d --name dtk -p 8080:80 evil0ctal/douyin_tiktok_download_api:latest
```

Then set `collectBaseUrl` to `http://127.0.0.1:8080`.

Collection is **asynchronous**: `collect/parse` only returns a `taskId`; call `collect/task/:taskId` to poll, and `pending: true` means the result is not ready.

It retrieves posts, authors, comments, sounds, hashtags, live rooms, trending boards and search results, plus watermark-free video and image albums.

Risk: the service works by reverse engineering request signing, so account and IP risk belongs to whoever deploys it. Anonymous reads of other people's public content carry less risk than reads with a login session, but that is not the same as being compliant.
