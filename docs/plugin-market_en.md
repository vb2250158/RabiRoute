English | [简体中文](plugin-market.md)

# Plugin market

Open Plugins → Plugin market to search by name, description or ID. The market merges local runtime packages with the public index and shows one release per plugin. Choose Install for a new plugin or Update for a newer version. Current plugins display their status without an action. Updates keep each instance and its enabled setting. Installed shows runtime status and opens details, version selection and uninstall controls.

## Publish an open-source plugin

Submit a pull request to the [public index](../plugins/marketplace.json). Each release supplies a unique pluginId, a semantic version, name, description, public repository URL, HTTPS runtime archive URL and the lowercase hexadecimal sha256 of the archive bytes. See Manager Echo in the index for a working entry. Include rabi.plugin.json and the runtime entries declared by that manifest.

Opening or refreshing the market reads the index from main. Local packages work offline and take precedence at equal versions. For a remote install the Manager inspects the archive, verifies its ID, version, runtime entries and digest, then imports the package and configures the instance.
