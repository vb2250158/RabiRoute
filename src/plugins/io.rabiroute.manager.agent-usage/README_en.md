# Usage statistics

[简体中文](README.md)

Open **Agent services** in the Rabi sidebar and select the **Usage statistics** tab. Apply a date range, then filter by computer, agent, or model. Switch the daily line chart between total, cached input, uncached input, output, and requests. Select a day to inspect its breakdown or export it as CSV. Dates use your browser’s time zone. A query can span up to 90 days.

The collector reads reported usage from local Codex, DeepSeek Harness, WorkBuddy, CodeBuddy, Claude Code, and OpenCode sessions. Missing model attribution is displayed as **Model unreported**. Total tokens are input plus output. Input includes cache reads and separately reported cache writes. Providers own subscription quotas and invoices.

The page also reads the Model Services call ledger on each computer. The Agent or service filter can show these calls on their own. Call IDs prevent duplicate totals, and input without reported cache attribution is shown separately.

Each full Rabi host runs its own collector. WebGUI queries hosts through the configured Manager connections. Coverage identifies offline hosts, missing collectors, lightweight nodes and unavailable log sources. Each host aggregates agent sessions by day, agent, and model. Model Services usage comes from the authorized call ledger.

The collector keeps parsed usage and file signatures in a local SQLite index that survives restarts. The page shows the previous totals first and reads each computer when you open the page, return to it, change dates, or select Refresh. Each computer's totals update as soon as its collection completes. Queries covering the past three days check sources when the cache is more than a minute old. Older ranges recheck after six hours. A scan parses only new files, changed files, and files that need wider coverage.

`GET /api/agent-usage/snapshot` accepts inclusive `from` and `to` dates (YYYY-MM-DD) and an IANA `timeZone`. Use `refresh=1` to check sources immediately. The endpoint returns the current snapshot by default. Pass `wait=1` to await the collection result for that date range.
