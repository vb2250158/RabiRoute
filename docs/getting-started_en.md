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

When WebGUI opens in your browser, follow [Run your first route](user-guide/first-route_en.md) to create a role, bind a Codex task, and verify delivery by matching the test ID in that task. Start with scheduled triggers and add QQ when needed. Once you bind a QQ account, use the NapCat card to sign in and check the OneBot connection. Follow the card prompts if QQ requires fresh verification. [NapCat sign-in guide](napcat-unattended_en.md)

### Find the conversation from Home

1. Under **Role services → Roles**, select or create a local role. Choose the existing task in **Role settings → Message connectors**, save it and complete the delivery test above.
2. Go to Home. Check the computer, project and Agent under Recent conversations. Open the original conversation to find the test ID. If it is missing, press **Ctrl+K** and search for its name or check Agent services.
3. For a second computer, verify the name and online status in My devices before starting [remote control](user-guide/computer-control_en.md). To personalize the workspace, try a [desktop note](user-guide/interface-theme_en.md).

### Check for a public Windows update

Keep the installed version when it is newer than the public release. Use the installer above for a regular installation. An agent with a source checkout can run the command below to see the installation path, installed version, available version and suggested action. Add `-Install` to download, verify SHA-256 and open Setup. Pass `-InstallRoot` for custom or portable installations. Use the configured channel for internal updates.

```powershell
.\scripts\Install-PublicWindowsRelease.ps1
```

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
