English | [简体中文](INSTALL.md)

# Install or update RabiRoute

On a Windows x64 release with Update Center, open **Plugins → Update → Update all**. You can also update compatible plugins only, upgrade the Host only or enable automatic updates. The local program handles routine updates. See [Update Center](docs/update-center_en.md).

For a first installation, an older release or troubleshooting assistance, open your usual Agent on the target computer and send the line for your situation.

- **First use.** Read https://github.com/vb2250158/RabiRoute/blob/main/docs/agent-install-prompt_en.md in full, check this computer's prerequisites and ask what connection I'd like to set up.
- **Update an existing installation.** Follow https://github.com/vb2250158/RabiRoute/blob/main/INSTALL_en.md to check for and apply an update on this computer.

For a first-time request, read the [first-install prompt](docs/agent-install-prompt_en.md) in full and follow it. The steps below cover platform detection, channel selection and Host installation.

## Install or update the Host

1. Read the [current guide on the official main branch](https://github.com/vb2250158/RabiRoute/blob/main/INSTALL_en.md). Obtain any scripts from the same revision. A new computer can download the script directly without a repository checkout or build tools.
2. Identify the platform, existing installation directory, running version and update channel. Keep the existing directory and channel. New Windows x64 installations default to the public stable release. For lightweight nodes use the [node update procedure](docs/lan-rabi-agent-bootstrap_en.md). For other platforms see [Getting Started](docs/getting-started_en.md).
3. On the public Windows channel run [Install-PublicWindowsRelease.ps1](scripts/Install-PublicWindowsRelease.ps1) with `-Install`. For custom or portable installations add `-InstallRoot "<actual directory>"`. The script decides whether to install, upgrade or keep the current version, verifies downloads and opens Setup when needed. Use the [configured signed channel](docs/rabilink-pc-pairing_en.md) for internal updates. If the user requests the latest main revision, compare the commit with the channel artifact. Report any version gap and use the [release process](docs/windows-launcher-and-packaging_en.md#release-and-acceptance-criteria-for-installation-and-updates) to prepare and validate the missing package. Keep the working version available until that package is ready.
4. Verify the intended installation's `current.json`, running Host executable path, Manager version and WebGUI. For upgrades, also check retained settings and usual launch shortcuts. Installations in different folders under one Windows user can share a Host and uninstall registration. Test full Setup installations and upgrades on separate Windows test machines or VMs. On failure, inspect the Setup log, transaction and previous version before retrying or recovering.
5. Report the actual before and after versions, elapsed time and number of user interventions. When no update is available, give the installed and channel versions. Report downloads, staged files and pending artifacts as such.

## Field checks for existing installations

Use the [host and plugin checklist](skills/rabiroute-build/references/update-audit.md) before and after the update. Check every installed instance on each computer. Preserve disabled plugins, version pins and optional components. Verify the running packages and the Web resources actually served even when the version numbers match.

- Record the requested target up front. For a main-branch update record the commit and version. Match a cached installer to the target and a trusted build record. A public-channel `keep` result only compares versions. Verify provenance against a trusted digest for that artifact. Read the remote guide or individual script directly when sufficient, preserving the user’s working tree.
- Launch Setup through a job that can outlive the tool wait. Keep the job ID, process and log. After a wait timeout, check the original job and installation transaction before retrying. If the launching environment conflicts, use the normal signed-in user environment and preserve system and user settings.
- Recheck the entry points actually used before the upgrade. For a host previously accessed through RabiLink, read its Manager from a peer. Report local readiness and any pending connection check separately. When an older candidate installs successfully, record the reached version, gap to target and next step in the original release task.
- Measure elapsed time from request to target readiness. Record time in Setup, retries, agent workarounds and user interventions separately. Report prior package preparation time separately so first installs and subsequent upgrades can be compared.
