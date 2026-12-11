English · [简体中文](README.md)

# MiniMax Code

In **Role settings → Message connectors → Add Agent**, choose **This PC → MiniMax Code** to add the connector. To handle role messages with MiniMax Code, select it as the primary Agent in **Basic Info**. For the first binding, select an existing `mcode` session and its working directory, then save. You can also enter the full session ID. See the [official installation and sign-in guide](https://github.com/MiniMax-AI/minimax-code/blob/main/docs/installation.md).

| Operation | Owner and evidence |
| --- | --- |
| Session discovery | The official `mcode acp` process reads native sessions through `session/list`. |
| Delivery | RabiRoute sends the prompt on stdin to `mcode exec` with the saved session ID. The native result confirms the session and turn IDs. |
| Models, authentication, and permissions | The CLI uses its active profile and the headless `smart` permission policy. Use the official client to sign in or switch profiles. |
| Installation and status | The configuration card links to official installation instructions. The npm build uses system Node.js as specified by MiniMax. The CLI starts independently of RabiRoute. |

This experimental adapter targets the official terminal sessions. Create a session in `mcode` before selecting it in RabiRoute. Inspect the original session when a result needs confirmation.
