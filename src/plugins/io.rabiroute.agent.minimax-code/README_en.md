English · [简体中文](README.md)

# MiniMax Code

Use Install Skills or Update Skills in the directory to sync Rabi skills to `~/.minimax/skills`. With `MINIMAX_DATA_DIR` or `MAVIS_DATA_DIR` set, the target is the `skills` folder under that directory.

The Agent directory detects Desktop and CLI installations separately. Rabi reads visible, unarchived top-level conversations from the current local MiniMax v2 profile in read-only mode. Index changes notify Rabi to refresh activity. Background discovery falls back to `mcode acp` if the index is missing or incompatible. History and continuation still require a working `mcode`.

In **Role settings → Message connectors → Add Agent**, choose **This PC → MiniMax Code** to add the connector. To handle role messages with MiniMax Code, select it as the primary Agent in **Basic Info**. For the first binding, select an existing `mcode` session and its working directory, then save. You can also enter the full session ID. See the [official installation and sign-in guide](https://github.com/MiniMax-AI/minimax-code/blob/main/docs/installation.md).

| Operation | Owner and evidence |
| --- | --- |
| Session discovery | Local v2 index or the official `mcode acp` operation `session/list`. |
| Delivery | RabiRoute sends the prompt on stdin to `mcode exec` with the saved session ID. The native result confirms the session and turn IDs. |
| Models, authentication, and permissions | The CLI uses its active profile and the headless `smart` permission policy. Use the official client to sign in or switch profiles. |
| Installation and status | The configuration card links to official installation instructions. The npm build uses system Node.js as specified by MiniMax. The CLI starts independently of RabiRoute. |

## Agent thread bridge and delivery modes

The adapter declares the `agentThreads` capability, so the RabiRoute Agent thread bridge can list, read and deliver to MiniMax Code sessions by their complete session ID (`POST /api/agent/threads` with `action` set to `list`, `read` or `send`).

| Target session state | Delivery result |
| --- | --- |
| Idle | Delivered immediately with an `accepted` receipt, confirmed by the native session and turn IDs. |
| Running | Treated as not sent: the original delivery ID is kept and the delivery becomes `queued`, and the recovery timer retries it after the current turn ends. |

`deliveryMode=queue` matches the default behaviour. `deliveryMode=steer` does not apply to this adapter: MiniMax Code can only steer a running turn from the desktop process that owns it, so a separate RabiRoute process returns an explicit error instead of pretending the message was steered. Selecting a delivery mode explicitly also needs the Manager-side `minimaxCode` delivery mode support, which arrives with the next Manager rebuild.

This experimental adapter targets the official terminal sessions. Create a session in `mcode` before selecting it in RabiRoute. Inspect the original session when a result needs confirmation.
