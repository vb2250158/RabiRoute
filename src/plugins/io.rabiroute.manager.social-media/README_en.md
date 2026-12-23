English | [简体中文](README.md)

# Social media publishing and data

Publish content to Chinese and international social platforms. Backed by the [`dreammis/social-auto-upload`](https://github.com/dreammis/social-auto-upload) (MIT) `sau` CLI.

## Platform accounts and capabilities

Open **Message services → Social platforms** or search in **Add message endpoint**. Hupu offers video posts, Zhihu offers articles and videos, and YouTube also matches “油管”. Select a platform to manage messaging accounts, sign in to publish or check available data queries. Link a configured inbox to a role in role settings. See the [integration assessment](../../../docs/social-media-integration-assessment_en.md) for platform permissions and coverage.

Choose **Sign in and publish** to select a saved alias or enter a new one. Enter the original alias for older YouTube profiles until the next successful sign-in saves it. Bilibili and X each use the last account signed in locally. Check the session before publishing. Platforms that only support publishing do not create message connections.

`GET /api/social-media/capabilities` returns search terms in `aliases`, inboxes in `messageEndpoints`, saved aliases in `publishing.accounts`, mandatory fields by format in `publishing.requiredFields` and data queries in `publicData`. Tool readiness, sign-in availability and session validity are separate checks.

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
| X | | ✓ | |

The platform list and every publication kind were verified against the real `sau <platform> --help` subcommands, not upstream marketing. `facebook`, `facebook-page`, and `instagram` have platform names in the CLI help but no upload subcommand at all, so they are not listed as publishable — declaring them only produces entries that fail on call.

TikTok uses the repository's own Chrome uploader and has no `sau` subcommand, so it is out of scope here.

**X has no `sau` subcommand.** It is driven by this Manager's browser compose page: the session lives in the login plugin's encrypted store, and posting fills text and media into X's compose page. X's `account` is therefore not a `sau` account name.

## Personal accounts

Open `#/social-publish?platform=douyin&account=creator_1` or `#/social-publish?platform=xiaohongshu&account=creator_1` to preselect a publishing account. Use 1–64 Han characters, Latin letters or digits, with underscores and hyphens allowed after the first character. Switching the account or platform clears the draft, QR code and check result on this page. Opening a link never submits a post.

The `messageEndpoints` array in `GET /api/social-media/capabilities` reports the personal bridge and the official business or mini program endpoint separately. The existing `privateMessages` field still describes the official endpoint. A connected bridge says nothing about the publishing account. For these two platforms, `publishing.toolAvailable` indicates CLI discovery and `publishing.loginAvailable` checks the interpreter and configuration. Verify the account separately.

## Install

Clone [social-auto-upload](https://github.com/dreammis/social-auto-upload) into `%LOCALAPPDATA%\RabiRoute\components\sau\src`. Create a sibling `.venv` with Python 3.10–3.12. Run the following commands from the component directory.

```powershell
py -3.11 -m venv .venv
uv pip install -e src --python .venv\Scripts\python.exe
.venv\Scripts\patchright.exe install chromium
```

On first install, copy the complete `src/conf.example.py` to `src/conf.py`, including browser and debug settings. Keep `BASE_DIR` pointing at the source directory so login and publishing use the same cookies directory. Preserve existing settings on upgrades. Verify both `sau douyin upload-note --help` and `sau xiaohongshu upload-video --help` in the virtual environment, then refresh the publishing page.

Log in and save a session before the first use of each platform. The single entry is `POST /api/social-media/login` with `platform` and `account`:

- The eight `sau` platforms (Douyin, Xiaohongshu, Kuaishou, WeChat Channels, Weibo, Baijiahao, Alipay, Hupu) run as an asynchronous session: read the QR code through `GET /api/social-media/login/status?sessionId=` instead of holding one HTTP request open for the whole scan.
- **X** uses the shared browser login host (`manager.login-browser@1`) and has no QR code: `x.com/i/flow/login` offers only phone, Google, Apple, or email + password, and the card says so instead of pretending a QR exists.
- **Bilibili**'s `sau login` delegates to `biliup` (a local interactive terminal, not always installed), so the unified entry uses Bilibili's own passport QR API instead: `POST /api/social-media/login` returns the QR code and, after a phone scan, writes the session into the `bilibili-inventory/credential.json` that duplicate check and submission read (same-account `buvid3` is preserved).

Use `GET /api/social-media/check?platform=&account=` for all platforms. Bilibili, X and YouTube each use their own local session provider. For the other platforms served by `sau`, you can also run `sau <platform> check --account <account>`.

## Sign in to YouTube Studio

1. On the social publishing page, select YouTube, enter an account alias and click **Open Chrome for this account**. You can preselect an alias with `#/social-publish?platform=youtube&account=creator_1`. Each alias uses a separate Chrome profile on the computer running Rabi.
2. Sign in to Google manually in the dedicated Chrome window. Open YouTube Studio, confirm the destination channel and close all dedicated windows for that account. Rabi never receives your Google password or imports your everyday browser profile.
3. Rabi opens the saved profile to verify the channel. After sign-in succeeds, check the session to see the channel ID. An incomplete sign-in, a missing channel and a network failure have separate messages.

On Windows, if the dedicated window stays open after you cancel sign-in or restart Rabi, use the same alias and click **Open Chrome for this account** again. Rabi resumes waiting for all dedicated windows for that alias to close. You can leave your everyday browser and other accounts open.

Chrome manages the local session. Rabi records the verified channel ID next to the profile. Cancelling the check leaves Chrome and its local data intact. To sign out of Google, use the dedicated window. Sign in again to confirm a channel change. A mismatched channel stops submission.

`GET /api/social-media/capabilities` reports `publishing.loginMethod` as `chrome-profile`. Use the same alias for sign-in, checks and posting. A legacy account can use its existing `sau` session until you open a dedicated profile for that alias. Schedule videos in Studio when using a dedicated profile. If submission returns no video link, check the Studio content list before trying again.

## Bilibili submissions via Agent Send

The video submission API also accepts `expectedUid` to check the creator account and look for duplicate titles before upload.

### Delete the submitted video

After the form receives a complete Bilibili receipt, choose **Delete this submission** and check the creator account, title and BV number before confirming. **Deletion is permanent.** If Bilibili requires identity verification, complete it in Creator Center and check the submission again.

For `manager.social-media.bilibili.video.delete`, provide the creator UID as `expectedUid` together with the original `aid`, `bvid` and `title`. The operation returns `deleted: true` only after a successful platform response and a complete inventory showing the video is gone. Recheck unclear results without repeating the deletion.

The [Bilibili endpoint](../io.rabiroute.endpoint.bilibili/README_en.md#agent-send) shares this plugin's publisher. It checks the account UID and all archive pages before uploading. An unverified inventory or a matching title stops the submission. The publisher uploads `cover` (16:9) and optional `cover43` (4:3) separately. The two AI labels `含AI生成内容` and `作者声明：该视频使用人工智能合成技术` select the structured AI declaration. A BV ID confirms submission, not approval. On timeout check the original delivery receipt and creator inventory; do not resubmit.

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
| POST | `/api/social-media/login` | Start the platform's own browser sign-in; Rabi owns the browser lifetime |
| GET | `/api/social-media/login/status?sessionId=` | Read one sign-in session: its state, QR code and saved account file |
| DELETE | `/api/social-media/login/cancel?sessionId=` | Stop a sign-in session and release its browser |
| GET | `/api/social-media/check?platform=&account=` | Report whether a saved session is still valid |
| GET | `/api/social-media/bilibili/inventory` | Read this account's Bilibili submissions for duplicate checks |
| POST | `/api/social-media/bilibili/videos` | Submit one Bilibili video with the full field set (two covers, AI declaration, originality/source, no-reprint, schedule) |
| POST | `/api/social-media/bilibili/videos/delete` | Verify the creator and video, delete one confirmed submission and check the account inventory again |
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
