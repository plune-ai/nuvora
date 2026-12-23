#!/usr/bin/env bash
# Install what `tauri build` has made, start it, remove it, and see that the mail is still there.
# It works with the real profile of the machine, so it runs only on a CI runner.
set -euo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] || { echo "only for a CI runner"; exit 1; }

cd "$(dirname "$0")/../rust/target/release/bundle"
id=$(sed -n 's/.*"identifier": "\(ai\.[^"]*\)".*/\1/p' ../../../desktop/tauri.conf.json)

# Start the app and wait until it has made its database. It must still be alive after that.
starts() {
  "$@" &
  local app=$!
  for _ in $(seq 60); do
    [ -s "$profile/mail.sqlite" ] && break
    sleep 1
  done
  sleep 5
  kill -0 "$app" || { echo "the app has stopped"; ls -lA "$profile" "$profile.rust-preview" || true; exit 1; }
  [ -s "$profile/mail.sqlite" ] || { echo "no database in $profile"; exit 1; }
  stop
  wait "$app" || true
}
stop() { pkill -x nuvora; }

# The mail of a preview version moves to where the app keeps it now.
takes_over() {
  # On Windows the web view lets go of its files a moment after the app.
  for _ in $(seq 20); do
    mv "$profile" "$profile.rust-preview" && break
    sleep 1
  done
  starts "$@"
  [ ! -e "$profile.rust-preview" ] || { echo "the preview profile is still there"; exit 1; }
}

case "$RUNNER_OS" in
  Windows)
    base=$(cygpath "$LOCALAPPDATA")
    profile="$base/$id"
    stop() { MSYS_NO_PATHCONV=1 taskkill /F /IM nuvora.exe; }
    MSYS_NO_PATHCONV=1 ./nsis/*-setup.exe /S
    starts "$base/Nuvora/nuvora.exe"
    takes_over "$base/Nuvora/nuvora.exe"
    MSYS_NO_PATHCONV=1 "$base/Nuvora/uninstall.exe" /S
    # The uninstaller goes on in a copy of itself.
    for _ in $(seq 30); do
      [ -e "$base/Nuvora/nuvora.exe" ] || break
      sleep 1
    done
    left="$base/Nuvora/nuvora.exe"
    ;;
  macOS)
    profile="$HOME/Library/Application Support/$id"
    left=/Applications/Nuvora.app
    disk=$(mktemp -d)
    hdiutil attach -nobrowse -mountpoint "$disk" dmg/*.dmg
    cp -R "$disk/Nuvora.app" /Applications/
    hdiutil detach "$disk"
    codesign --verify --deep --strict "$left"
    starts "$left/Contents/MacOS/nuvora"
    takes_over "$left/Contents/MacOS/nuvora"
    rm -r "$left"
    ;;
  Linux)
    profile="$HOME/.local/share/$id"
    left=/usr/bin/nuvora
    # The web view ends a moment after the app, and until then it can write into the profile again.
    stop() {
      pkill -x nuvora
      for _ in $(seq 30); do
        pgrep -f WebKit > /dev/null || return 0
        sleep 1
      done
      echo "the web view is still running"
      exit 1
    }
    sudo apt-get install -y ./deb/*.deb
    starts xvfb-run -a nuvora
    takes_over xvfb-run -a nuvora
    sudo apt-get remove -y nuvora
    ;;
esac

[ ! -e "$left" ] || { echo "$left is still there"; exit 1; }
[ -s "$profile/mail.sqlite" ] || { echo "the mail went with the app"; exit 1; }
if [ "$RUNNER_OS" = Linux ]; then
  mv "$profile" "$profile.old"
  starts xvfb-run -a env APPIMAGE_EXTRACT_AND_RUN=1 ./appimage/*.AppImage
fi
echo "installed, started and removed"
