[简体中文](README.md) | English

# Antigravity CLI

Model Services → Large Language Models automatically reads the models advertised by the local Antigravity CLI. Open Details, select a model and reasoning level, and run a connection test. The official CLI makes a real request in a separate session.

Workbench text nodes use the same catalog to select a model and reasoning level, then run it through the local official CLI. New models appear after a catalog refresh. Open model details to see why a refresh failed.

The first read runs `agy models`. After a successful scan, Manager atomically writes the model IDs, names, and scan time to `stateRoot/data/plugins/io.rabiroute.agent.antigravity-cli/model-catalog.json`. Later visits can display that list across restarts. Once the list is 5 minutes old, the next read refreshes it in the background. A manual refresh queries the CLI immediately. A temporary failure keeps the previous successful list available for up to 24 hours. The CLI can rebuild the cache.

Add **Antigravity CLI** in Rabi’s route settings and save the route. Install Google’s CLI with support for `agy acp`. Rabi discovers the CLI and its sessions when you open the settings page. Use the refresh button in the upper-right corner to scan again.

Select an existing session or enter a working directory for a new one, then enter and send a message. Rabi continues the exact session ID. Replies appear in the card, and Antigravity CLI stores the native conversation. You can save the returned session ID to the route. The card cancels tool requests that require user approval. The CLI’s own permission settings still apply.

Manual turns use the official CLI’s sign-in. For automated routing, configure a Google AI Studio `GEMINI_API_KEY` in the Rabi runtime environment and bind a session. Automated requests explicitly select the ACP Gemini API Key authentication method. Google’s CLI handles account credentials and the API key.

CLI sessions and Antigravity Desktop sessions have separate adapters. The ACP adapter is experimental. If a connection drops and the delivery result is uncertain, inspect the original CLI session before retrying.

[Google ACP documentation](https://antigravity.google/docs/cli/acp/) · [Google Terms of Service](https://antigravity.google/terms)
