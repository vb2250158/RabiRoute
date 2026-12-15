English | [简体中文](README.md)

# RabiRoute Theme Workshop

Open **Settings → Interface theme → Theme Workshop**. Select a card to preview it. Install adds the theme to the local library. Apply changes the interface. Installed keeps each version, so you can apply an earlier version to roll back. Switch to another theme or the system theme before removing the active version.

## Create and share

1. Choose Create theme or Make a copy. Import an image, animated GIF, animated WebP or HTML, or keep the colors alone. Drag the wallpaper and adjust the zoom. Releasing it samples the visible colors again.
2. Enter a name, author and description. Under Publishing and version, set a stable ID such as `lin.morning`. Start at `1.0.0` and increase the version for each update. Save to installed themes.
3. Choose Share → Export package. The JSON contains your public details, palette, appearance settings and original artwork. Review the original image, metadata, HTML and license before publishing. Keep private information and credentials out of the package.
4. Upload the unchanged JSON file to a public GitHub repository you control. Paste its file URL into the share panel, then select Verify and create share link. The workshop downloads it again and compares the bytes before generating a link with a SHA-256 checksum. You control publishing on GitHub.
5. Recipients choose Import theme and paste the link or pick a local JSON file. Prefer a file URL pinned to a commit. When a link has no agreed checksum, review the source, version and preview first.

## Submit to the public catalog

Open a pull request for [marketplace.json](marketplace.json). Copy the catalog entry from the share panel and append it to the `themes` array. Built-in examples use files in [packages](packages). Third-party themes may link to public repositories maintained by their authors.

- Keep each ID and version immutable. Use a new version number and file for updates. Retain the old file for rollback.
- `archive` is the HTTPS URL of the raw JSON on GitHub. `bytes` is its UTF-8 byte length. `sha256` is the 64-character lowercase digest of those exact bytes. Use LF for JSON in this directory. Changing line endings changes the digest.
- Match the package’s `themeId`, `version`, `name`, `author`, `description`, `mode`, `source` and `colors`. The workshop compares the latest catalog version of each ID against the local library.
- Use `rabiroute-theme-v1` packages of up to 12 MB. Embed images as data URLs, ideally under 9 MB. HTML backgrounds support up to 96 KB of layout elements and inline CSS animation in a sandbox. Scripts, external resources and navigation are unsupported. See [Aurora](packages/rabi.aurora-1.0.0.json).
- WebGUI displays the wallpaper. Windows desktop surfaces use the shared palette. Decorative layers stay outside mouse, keyboard and accessibility navigation.

From the project root, run `node --import tsx --test src/plugins/io.rabiroute.manager.desktop/src/manager/themeWorkshop.test.ts` to verify the metadata and digests of examples in this repository.
