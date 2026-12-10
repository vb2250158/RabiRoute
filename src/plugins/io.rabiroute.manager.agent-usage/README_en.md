# Usage statistics

[简体中文](README.md)

Open **Usage statistics** in the Rabi sidebar. Apply a date range, then filter by computer, agent, or model. Switch the daily line chart between total, cached input, uncached input, output, and requests. Select a day to inspect its breakdown or export it as CSV. Dates use your browser’s time zone. A query can span up to 90 days.

The collector reads reported usage from local Codex, DeepSeek Harness, WorkBuddy, CodeBuddy, Claude Code, and OpenCode sessions. Missing model attribution is displayed as **Model unreported**. Total tokens are input plus output. Input includes cache reads and separately reported cache writes. Providers own subscription quotas and invoices.

The page also reads the Model Services call ledger on each computer. The Agent or service filter can show these calls on their own. Call IDs prevent duplicate totals, and input without reported cache attribution is shown separately.

Each full Rabi host runs its own collector. WebGUI queries hosts through the configured Manager connections. Coverage identifies offline hosts, missing collectors, lightweight nodes and unavailable log sources. Each host aggregates agent sessions by day, agent, and model. Model Services usage comes from the authorized call ledger.

`GET /api/agent-usage/snapshot` accepts inclusive `from` and `to` dates (YYYY-MM-DD) and an IANA `timeZone`. The endpoint returns usage and source coverage for the current Manager’s computer. The initial response may be `collecting`. The process caches parsed records and rereads files whose contents or requested coverage have changed.
