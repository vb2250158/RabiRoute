English | [简体中文](README.md)

# Doubao CLI

Install the [official Doubao CLI](https://www.npmjs.com/package/@bytedance/doubao-cli) on the machine running RabiRoute and sign in with `doubao login`. Open Persona Settings, go to Message Connectors, and search for Doubao CLI (豆包 CLI) under Add Agent. Choose a Doubao work task and a local working directory, then save. You can also enter the full session ID.

Routes send text to the selected work task through the official ACP integration. If the CLI requires interactive authorization, the adapter cancels that operation so you can handle it in Doubao. After an uncertain delivery, check the original history with `doubao --export <session-id>`.

With the same account in Doubao Desktop and the CLI, you can check whether a task created on Desktop appears in the session list. The list reflects the sessions returned by the CLI. Resuming an existing Desktop task and observing its updates on Desktop still require live verification.
