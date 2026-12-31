<!-- docs-language-switch -->
<div align="center">
English | <a href="./getting-started.md">简体中文</a> | <a href="./getting-started_ja.md">日本語</a>
</div>
<!-- /docs-language-switch -->

# Getting Started

To install with an Agent, send it the [first-use request](../INSTALL_en.md). It reads the installation prompt, checks the prerequisites and asks which message connector and Agent you'd like to set up.

## Install on Windows

1. [Windows installer](https://rabiroute.cottongame.com/#windows-download) — Download and run Setup. If the link opens the GitHub release, choose `RabiRoute-<version>-windows-x64-setup.exe` under **Assets**.
2. Open **RabiRoute** from the Windows Start menu.
3. Right-click the RabiRoute icon in the notification area and choose **Open RabiRoute WebGUI** (打开 RabiRoute WebGUI). Expand the hidden icons if needed.

Installation is complete when WebGUI opens. If Home lists recent conversations, check the computer, project and Agent, then open a conversation to continue it. Press **Ctrl+K** to search by name.

### Connect an Agent

1. If Home has no conversations yet, choose **Open Agent services** to view the sessions you can access. Use **Set up an Agent** to connect an Agent.
2. With **Message services** enabled, choose **Add message input** to connect a chat account. An independent account can work without a role.
3. To send through a role, expand **Send through a role** on Home. You can also select or create a local role under **Role services → Roles**. Choose the target task under **Role settings → Message connectors** and save.

With **Message input discovery** and a compatible Host and WebGUI, open **Message services** to view accounts and chat history. You can manage accounts without creating a role. Turning off **Roles and personas** leaves **Connection overview**, **Message services** and any enabled Voice Assistant available in the sidebar.

With the **Agent session management** plugin enabled and a WebGUI that supports standalone sessions, Agent services work even when the **Roles and personas** plugin is off. A custom Home may hide these shortcuts. Open the service from the sidebar or check the plugin and your account permissions.

### Find the conversation from Home

1. To [run your first route](user-guide/first-route_en.md), select an existing Codex session and workspace. Set Codex as the primary Agent and save. Choosing **Delivery test** on the Codex node in **Channel check** sends a real message with a test ID to that session.
2. Return to Home, open the original conversation and check the test ID. If it is missing, check the endpoint in Agent services.
3. For a second computer, verify the name and online status in My devices before starting [remote control](user-guide/computer-control_en.md). To personalize the workspace, try a [desktop note](user-guide/interface-theme_en.md).

The delivery test works without QQ. Check scheduled triggers separately. Once you bind a QQ account, use the NapCat card to sign in and check the OneBot connection. Follow the card prompts if QQ requires fresh verification. See the [NapCat sign-in guide](napcat-unattended_en.md).

### Open a saved session link

Bookmarks open their original page when available. A link with no role can use a compatible session page while retaining the computer, session and shared workspace parameters.

A role-specific link requires its original role page. If that page is unavailable, check the **Roles and personas** plugin and your permissions, then choose **Reload plugin catalog**. The link stays tied to the original role.

### Check for a public Windows update

Keep the installed version when it is newer than the public release. Use the installer above for a regular installation. An agent with a source checkout can run the command below to see the installation path, installed version, available version and suggested action. Add `-Install` to download, verify SHA-256 and open Setup. Pass `-InstallRoot` for custom or portable installations. Use the configured channel for internal updates.

```powershell
.\scripts\Install-PublicWindowsRelease.ps1
```

### When only part of a page loads

In **Connected devices**, you can use the computer list as soon as it arrives. If other devices are temporarily unavailable, the page labels their last known names. Wait for a device to come back online and offer a connection before using it.

If a bookmark opens the plugin recovery page, RabiRoute tries to return to your original page once the catalog recovers. If access was denied, check your sign-in and permissions, then select **Reload plugin catalog**.

Under **Settings → System**, folder paths and LAN access load independently. Retry the section that failed. Wait for LAN settings to load before generating or rotating an access key.

## Run from source on Windows

Install the Windows release first and have Node.js 22.13+ with npm and the .NET 9 SDK available. Double-click `Start-RabiRoute-FromSource.bat` in the checkout. The script builds the application and switches it through Host, keeping the settings and data from the installed version.

If startup fails, check `logs/source-start/`. If the script reports a dependency lock mismatch, update to a matching full installer first. See [Windows launcher and packaging](windows-launcher-and-packaging_en.md) for more build options.

## Run from source on Linux

Install Node.js 22.13+, npm, and util-linux `flock`. From the checkout, run:

```bash
bash Start-RabiRoute-FromSource.sh
```

Once the script builds the application and starts Host, run `npm run status:linux -- --json` and open the returned `managerBaseUrl` in your browser. See [Linux Host](linux-host_en.md) for read-only startup, shutdown, and logs. For QQ on Linux, follow the [Linux NapCat guide](napcat-linux_en.md) to install NapCat with the official script or Docker first.

## Run only the backend for development

On Windows or macOS, run `npm ci`, `npm run build`, and `npm run start:manager` in the checkout. Open the URL printed by that Manager process. See [Routing configuration](routing-configuration_en.md) for manual configuration.
