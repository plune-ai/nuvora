#!/usr/bin/env bash
# Install an old version, let it replace itself with the one that `tauri build` has made, and see
# that the new one runs with the same mail. It works with the real profile of the machine, so it
# runs only on a CI runner, after `check-installer.sh`.
set -euo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] || { echo "only for a CI runner"; exit 1; }

cd "$(dirname "$0")/../rust"
conf=desktop/tauri.conf.json
id=$(jq -r .identifier $conf)
version=$(jq -r .version $conf)
new=$(mktemp -d)
port=8737

case "$RUNNER_OS" in
  Windows) bundles=nsis platform=windows-x86_64 made=nsis/*-setup.exe ;;
  macOS) bundles=app platform=darwin-aarch64 made=macos/*.app.tar.gz ;;
  Linux) bundles=appimage platform=linux-x86_64 made=appimage/*.AppImage ;;
esac
cp target/release/bundle/$made target/release/bundle/$made.sig "$new/"
file=$(basename "$new"/*.sig .sig)
jq -n --arg version "$version" --arg platform $platform \
  --arg url "http://127.0.0.1:$port/$file" --rawfile signature "$new/$file.sig" \
  '{version: $version, platforms: {($platform): {url: $url, signature: ($signature | rtrimstr("\n"))}}}' \
  > "$new/latest.json"

# The old version asks this machine instead of GitHub, and does not wait for a click.
old=$(jq -nc --arg key "$UPDATE_PUBKEY" --arg from "http://127.0.0.1:$port/latest.json" \
  '{version: "0.0.1", plugins: {updater: {pubkey: $key, endpoints: [$from], dangerousInsecureTransportProtocol: true}}}')
rm -r target/release/bundle
(cd desktop && npx --yes @tauri-apps/cli@2.13.1 build --bundles $bundles --features update-now --config "$old" -- --locked)

python=$(command -v python3 || command -v python)
(cd "$new" && exec "$python" -m http.server $port --bind 127.0.0.1) &
trap 'kill $(jobs -p) || true' EXIT
curl -sSf --retry 30 --retry-delay 1 --retry-connrefused -o /dev/null "http://127.0.0.1:$port/latest.json"

case "$RUNNER_OS" in
  Windows)
    base=$(cygpath "$LOCALAPPDATA")
    profile="$base/$id"
    app="$base/Nuvora/nuvora.exe"
    MSYS_NO_PATHCONV=1 target/release/bundle/nsis/*-setup.exe /S
    installed() {
      powershell -NoProfile -Command "(Get-Item '$(cygpath -w "$app")').VersionInfo.ProductVersion" | tr -d '\r'
    }
    alive() { MSYS_NO_PATHCONV=1 tasklist /FI "IMAGENAME eq nuvora.exe" | grep -q nuvora.exe; }
    ;;
  macOS)
    profile="$HOME/Library/Application Support/$id"
    cp -R target/release/bundle/macos/Nuvora.app /Applications/
    app=/Applications/Nuvora.app/Contents/MacOS/nuvora
    installed() { defaults read /Applications/Nuvora.app/Contents/Info CFBundleShortVersionString; }
    alive() { pgrep -x nuvora > /dev/null; }
    ;;
  Linux)
    profile="$HOME/.local/share/$id"
    app="$(mktemp -d)/Nuvora.AppImage"
    cp target/release/bundle/appimage/*.AppImage "$app"
    # The file itself is what gets replaced.
    installed() { cmp -s "$app" "$new/$file" && echo "$version" || echo old; }
    alive() { pgrep -x nuvora > /dev/null; }
    ;;
esac

# A copy of the mail of the checks before this one shows that an update keeps it.
[ -s "$profile/mail.sqlite" ] || { echo "no mail to keep in $profile"; exit 1; }
echo kept > "$profile/kept.txt"
before=$(installed)
[ "$before" != "$version" ] || { echo "the old version says it is $before"; exit 1; }
if [ "$RUNNER_OS" = Linux ]; then
  # The screen has to outlive the old version, and the file has to run as a person runs it.
  sudo apt-get install -y libfuse2
  Xvfb :98 &
  export DISPLAY=:98
fi
"$app" &

for _ in $(seq 120); do
  [ "$(installed || true)" = "$version" ] && break
  sleep 1
done
[ "$(installed)" = "$version" ] || { echo "still $(installed)"; exit 1; }
# The new one starts by itself, and it stays.
for _ in $(seq 60); do
  alive && break
  sleep 1
done
sleep 10
alive || { echo "the new version does not run"; exit 1; }
[ "$(cat "$profile/kept.txt")" = kept ] && [ -s "$profile/mail.sqlite" ] || { echo "the mail is gone"; exit 1; }
if [ "$RUNNER_OS" = Windows ]; then MSYS_NO_PATHCONV=1 taskkill /F /IM nuvora.exe; else pkill -x nuvora; fi
echo "$before became $version, and it runs"
