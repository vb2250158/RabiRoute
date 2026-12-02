English | [简体中文](INSTALL.md)

# Install or update RabiRoute

Open an agent session on the target computer and say:

> Check the remote repository's installation and update guide and update Rabi.

## Agent steps

1. Read the [current guide on the official main branch](https://github.com/vb2250158/RabiRoute/blob/main/INSTALL_en.md). Obtain any scripts from the same revision. A new computer can download the script directly without a repository checkout or build tools.
2. Identify the platform, existing installation directory, running version and update channel. Keep the existing directory and channel. New Windows x64 installations default to the public stable release. For lightweight nodes use the [node update procedure](docs/lan-rabi-agent-bootstrap_en.md). For other platforms see [Getting Started](docs/getting-started_en.md).
3. On the public Windows channel run [Install-PublicWindowsRelease.ps1](scripts/Install-PublicWindowsRelease.ps1) with `-Install`. For custom or portable installations add `-InstallRoot "<actual directory>"`. The script decides whether to install, upgrade or keep the current version, verifies downloads and opens Setup when needed. Use the [configured signed channel](docs/rabilink-pc-pairing_en.md) for internal updates. If the user requests the latest main revision, compare the commit with the channel artifact. Report any version gap and use the [release process](docs/windows-launcher-and-packaging_en.md#release-and-acceptance-criteria-for-installation-and-updates) to prepare and validate the missing package. Keep the working version available until that package is ready.
4. Verify the intended installation's `current.json`, running Host executable path, Manager version and WebGUI. For upgrades, also check retained settings and usual launch shortcuts. Installations in different folders under one Windows user can share a Host and uninstall registration. Test full Setup installations and upgrades on separate Windows test machines or VMs. On failure, inspect the Setup log, transaction and previous version before retrying or recovering.
5. Report the actual before and after versions, elapsed time and number of user interventions. When no update is available, give the installed and channel versions. Report downloads, staged files and pending artifacts as such.
