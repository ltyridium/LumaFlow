#!/usr/bin/env bash
# Run as a desktop user in a disposable X session, after apt has installed the deb.
set -euo pipefail
home=$(mktemp -d)
pid=
cleanup() {
  if [[ -n ${pid:-} ]]; then
    kill "$pid" 2>/dev/null || true
    wait "$pid" || true
  fi
  rm -rf -- "$home"
}
trap cleanup EXIT
export HOME="$home" XDG_CONFIG_HOME="$home/config" XDG_DATA_HOME="$home/data" XDG_CACHE_HOME="$home/cache"
demo=/usr/share/lumaflow-studio/examples/demo_multisong.luma
test -s /usr/share/lumaflow-studio/skills/lumaflow/SKILL.md
desktop-file-validate /usr/share/applications/lumaflow-studio.desktop
# With no desktop session xdg-mime can fall back to file(1) and report JSON.
gio info -a standard::content-type "$demo" | grep -F 'standard::content-type: application/x-lumaflow-project'
gio mime application/x-lumaflow-project | grep -F 'lumaflow-studio.desktop'
lumaflow eval "$demo" --time-ms 64000

# A project-specific window title proves the embedded frontend actually loaded.
project="$home/package test.luma"
lumaflow init "$project" --name 'Package check' --ch0
lumaflow-studio "$project" &
pid=$!
timeout 45 xdotool search --sync --onlyvisible --name 'LumaFlow Studio .*Package check' getwindowname
