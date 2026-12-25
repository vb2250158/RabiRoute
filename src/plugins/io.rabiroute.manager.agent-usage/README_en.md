# Usage statistics

[简体中文](README.md)

Open **Agent services** in the Rabi sidebar and select the **Usage statistics** tab. Apply a date range, then filter by computer, agent, or model. Switch the daily line chart between total, cached input, uncached input, output, and requests. Select a day to inspect its breakdown or export it as CSV. Dates use your browser’s time zone. A query can span up to 90 days.

The collector reads reported usage from local Codex, DeepSeek Harness, WorkBuddy, CodeBuddy, Claude Code, OpenCode, OpenClaw, Qwen Code, Gemini CLI, Antigravity, Antigravity CLI, and MiniMax Code sessions. Missing model attribution is displayed as **Model unreported**. Total tokens are input plus output. Input includes cache reads and separately reported cache writes. Providers own subscription quotas and invoices.

Antigravity desktop and IDE usage appear together. The CLI has its own row. The collector matches session and step IDs across both transcript files and flags missing usage in older logs under Coverage. MiniMax Code counts each request ID once in its local v2 ledger, including subtask calls. The data directory comes from `MINIMAX_DATA_DIR`, then `MAVIS_DATA_DIR`, then `~/.minimax`.

Gemini CLI messages are deduplicated by session and message ID. Qwen Code counts parent calls from assistant messages and adds separately identified subagent calls. Tool prompts count as input and thinking counts as output. OpenClaw input includes separately reported cache reads and writes. Missing counts are never inferred from text length.

The page also reads the Model Services call ledger on each computer. The Agent or service filter can show these calls on their own. Call IDs prevent duplicate totals, and input without reported cache attribution is shown separately.

Each full Rabi host runs its own collector. WebGUI queries hosts through the configured Manager connections. Coverage identifies offline hosts, missing collectors, lightweight nodes and unavailable log sources. Each host aggregates agent sessions by day, agent, and model. Model Services usage comes from the authorized call ledger.

When you open the page, return to it, change dates or select Refresh, the page shows each computer's cached totals for the selected range while it checks logs in the background. Queries covering the past three days check sources when the cache is more than a minute old. Older ranges recheck after six hours.

The local SQLite index keeps request counts, file signatures and read positions across restarts. Codex and DSH reuse daily totals for the selected time zone. For plain Codex, Claude Code, WorkBuddy, CodeBuddy, OpenClaw, Qwen Code, Gemini CLI, Antigravity and Antigravity CLI JSONL logs, the collector checks the file header and the previous read boundary before reading appended data. It rereads the file after truncation, a failed check or a change following an unfinished line. Compressed logs are decompressed again when they change. Unchanged files reuse the index unless an older index needs backfilling.

`GET /api/agent-usage/snapshot` accepts inclusive `from` and `to` dates (YYYY-MM-DD) and an IANA `timeZone`. Use `refresh=1` to check sources immediately. The endpoint returns the current snapshot by default. Pass `wait=1` to await the collection result for that date range.
