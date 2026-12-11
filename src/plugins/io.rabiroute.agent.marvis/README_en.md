[简体中文](./README.md) | English

# Marvis

This package integrates Tencent Marvis. RabiRoute discovers the desktop app through the system application directory and prepares the prompt and clipboard for the user to continue in Marvis. Tencent's published documentation covers the application interface. No public session-directory or message-submission interface was identified. [Tencent Marvis documentation](https://marvis.qq.com/docs)

The manifest declares `entries.web.module: "./web/client.mjs"` directly. The complete Web build generates this file, re-exporting `activate` from the package's independent `/assets/…` module. The publisher pins the card assets to the same Web release; no additional `web.mjs` forwarding file is needed.

See the [Agent integration requirements](../../../../docs/agent-adapter-standard-requirements_en.md) for configuration switching and shared-task dependencies, and the [SDK](../../../contracts/plugin-sdk/README_en.md) for lifecycle contracts.
