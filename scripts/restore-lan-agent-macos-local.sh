#!/bin/sh
set -eu

release_tag=${1:?Pass the first 12 hex characters of the attempted release digest}
previous_version=${2:?Pass the version that was running before the migration}
case "$release_tag" in *[!0-9a-f]*) exit 2 ;; esac
[ "${#release_tag}" -eq 12 ]
[ "$(uname -s)" = Darwin ]

root="$HOME/Library/Application Support/RabiAgent"
label=com.rabiroute.agent
domain="gui/$(id -u)"
plist="$HOME/Library/LaunchAgents/$label.plist"
node=$(/usr/bin/plutil -extract ProgramArguments.0 raw -o - "$plist")
[ -x "$node" ]
[ "$(/usr/bin/plutil -extract ProgramArguments.1 raw -o - "$plist")" = "$root/rabi-agent-launcher.mjs" ]
[ "$(/usr/bin/plutil -extract ProgramArguments.3 raw -o - "$plist")" = "$root/config.json" ]

backup=
for candidate in "$root"/.launcher-backup-*; do
  [ -d "$candidate" ] && [ ! -L "$candidate" ] || continue
  [ -f "$candidate/rabi-agent-launcher.mjs" ] && [ ! -L "$candidate/rabi-agent-launcher.mjs" ] || continue
  [ -f "$candidate/hook-client.mjs" ] && [ ! -L "$candidate/hook-client.mjs" ] || continue
  [ -f "$candidate/current-release.json" ] && [ ! -L "$candidate/current-release.json" ] || continue
  if "$node" --input-type=module -e '
    import fs from "node:fs";
    import path from "node:path";
    const [snapshot, root, version] = process.argv.slice(1);
    const entry = JSON.parse(fs.readFileSync(snapshot)).entrypoint;
    const release = path.dirname(entry);
    const releases = fs.realpathSync(path.join(root, "releases"));
    if (path.dirname(release) !== releases || path.basename(entry) !== "rabi-agent.mjs" ||
        !path.basename(release).startsWith(version + "-") || fs.realpathSync(entry) !== entry) process.exit(1);
  ' "$candidate/current-release.json" "$root" "$previous_version"; then
    if [ -z "$backup" ] || [ "$candidate" -nt "$backup" ]; then backup="$candidate"; fi
  fi
done
if [ -z "$backup" ]; then
  printf '%s\n' 'Could not find a verified original launcher backup. No service was stopped.' >&2
  exit 1
fi

for temporary_label in "$label.migrate.$release_tag" "$label.migrate.$release_tag.file" "$label.migrate.$release_tag.verified"; do
  if /bin/launchctl print "$domain/$temporary_label" >/dev/null 2>&1; then
    /bin/launchctl bootout "$domain/$temporary_label"
  fi
done
if /bin/launchctl print "$domain/$label" >/dev/null 2>&1; then
  /bin/launchctl bootout "$domain/$label"
fi

for file in rabi-agent-launcher.mjs hook-client.mjs current-release.json; do
  temporary=$(mktemp "$root/.$file.restore.XXXXXX")
  /usr/bin/install -m 600 "$backup/$file" "$temporary"
  cmp -s "$backup/$file" "$temporary"
  mv -f "$temporary" "$root/$file"
done
/bin/launchctl bootstrap "$domain" "$plist"
/bin/launchctl kickstart "$domain/$label"
printf '%s\n' 'The original LaunchAgent was started. Check its connection from Manager.'
