English | [简体中文](README.md)

# Weibo public interactions

Read posts authored by and public comments received by the account currently selected in Weibo Open Platform's official CLI. The CLI owns account credentials. RabiRoute returns the contents, timestamps, and original platform IDs.

Prepare `@weibo-ai/weibo-cli` using Weibo's documented setup and confirm the account in the CLI. For a custom installation, set `RABI_WEIBO_CLI_PATH` in the RabiRoute host environment to the absolute CLI entry point. Windows supports an executable or the JavaScript entry point of the npm package.

| Rabi operation | Official CLI |
| --- | --- |
| `GET /api/weibo/status` | Locate the entry point locally. Verify login inside the CLI. |
| `GET /api/weibo/posts?count=20` | `weibo statuses user_timeline/biz --count 20 --output json` |
| `GET /api/weibo/comments?count=20` | `weibo comments to_me/biz --count 20 --output json` |

Comments are public interactions. Creator DMs require separate Weibo eligibility and a messaging interface. This plugin exposes read operations and uses the account and service environment configured in the official CLI session.

[Weibo Open Platform CLI](https://open.weibo.com/cli) · [Official quickstart](https://open.weibo.com/cli/quickstart)
