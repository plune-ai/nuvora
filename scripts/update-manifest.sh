#!/usr/bin/env bash
# Write latest.json, which tells an installed Nuvora about this version. The files and their
# signatures are in the folder $1, and the text about the version, if any, in the file $2.
set -euo pipefail
cd "$(dirname "$0")/.."
version=$(jq -r .version rust/desktop/tauri.conf.json)
from="https://github.com/plune-ai/nuvora/releases/download/v$version"
notes=$([ -z "${2:-}" ] || cat "$2")

platform() {
  jq -n --arg name "$1" --arg url "$from/$2" --rawfile signature "$folder/$2.sig" \
    '{($name): {url: $url, signature: ($signature | rtrimstr("\n"))}}'
}
folder=$1
{
  platform windows-x86_64 "Nuvora_${version}_x64-setup.exe"
  platform darwin-aarch64 "Nuvora_${version}_aarch64.app.tar.gz"
  platform linux-x86_64 "Nuvora_${version}_amd64.AppImage"
} | jq -s --arg version "$version" --arg notes "$notes" --arg date "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  '{version: $version, notes: $notes, pub_date: $date, platforms: add}' > "$folder/latest.json"
cat "$folder/latest.json"
