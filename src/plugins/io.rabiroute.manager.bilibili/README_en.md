[简体中文](README.md)

# Bilibili Open Platform

Use an approved Bilibili Open Platform app to read the authenticated account's display name and app-scoped Open ID, or submit a plain-text article. Article submission enters platform review. The returned article ID confirms submission.

1. Apply for the applicable permissions and authorize the account through OAuth. Profile reads require `USER_INFO` and article submissions require `ATC_BASE`.
2. Choose a local account reference such as `MY_ACCOUNT`. Supply `RABIROUTE_BILIBILI_MY_ACCOUNT_CLIENT_ID`, `RABIROUTE_BILIBILI_MY_ACCOUNT_APP_SECRET` and `RABIROUTE_BILIBILI_MY_ACCOUNT_ACCESS_TOKEN` in the private environment that starts RabiRoute. API requests carry the account reference.
3. Check local credentials with `manager.bilibili.account.status.read` and confirm the authorized account with `manager.bilibili.account.read`.
4. Use the platform's article subcategory ID and submit the title, summary, and body with `manager.bilibili.article.submit`. The title accepts up to 40 characters, the summary at least 200 characters, and the body 200–40,000 characters. For an uncertain result, check the original request ID and the account's submission history.

## Video submissions and statistics

Video upload, submission, and draft lookup require `ARC_BASE`. Video statistics require `ARC_DATA`. Add `RABIROUTE_BILIBILI_MY_ACCOUNT_VIDEO_DIR` to the RabiRoute host's private environment. Set it to an absolute directory dedicated to approved video files for this account.

1. Call `manager.bilibili.video.upload` with the video path relative to that directory and its lowercase `sha256` digest. The host verifies the path, file identity, and digest before uploading. MP4 and FLV are supported up to 4 GB. Files up to 100 MB upload directly, and larger files use consecutive 10 MiB parts.
2. Get the supported subcategory IDs with `manager.bilibili.video.categories.read`. Submit the returned `uploadRef`, `title`, `category`, `tags`, and `copyright` (1 for original or 2 for repost) with `manager.bilibili.video.submit`. Supply `repostSource` for a repost. The upload reference is scoped to the account and the current runtime for 30 minutes. Submission enters review and returns a native `resourceId`.
3. Find drafts with `manager.bilibili.video.list` and check individual review and publication status with `manager.bilibili.video.read`. Use `manager.bilibili.video.statistics.read` to get plays, danmaku, comments, favorites, coins, shares, and likes. For an uncertain submission, check the original request ID and the matching draft before retrying.

Video transport is tested against isolated fixtures. Live acceptance requires an approved account. The Bilibili message endpoint provides inbox, live chat and video submission. Use `manager.bilibili.video.inspect` for the size and SHA-256 of a file in the designated directory.

[Upload initialization](https://open.bilibili.com/doc/4/0c532c6a-e6fb-0aff-8021-905ae2409095) · [Part uploads](https://open.bilibili.com/doc/4/733a520a-c50f-7bb4-17cb-35338ba20500) · [Video endpoint directory](https://3810220770.github.io/bili-open-mcp-bilibili-mcp-server/endpoints.html)

[Account profile](https://open.bilibili.com/doc/4/feb66f99-7d87-c206-00e7-d84164cd701c) · [Submit an article](https://open.bilibili.com/doc/4/b14b77b6-8889-8c8b-2e83-17c5a4c550fb) · [API signatures](https://open.bilibili.com/doc/4/8673959e-f7bb-56e6-6e68-d225f971b81b)
