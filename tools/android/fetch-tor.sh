#!/usr/bin/env bash
# Puts the Tor Project's own Android build of tor into the app, checked against the Tor Browser
# developers' signing key (pinned below), like Tor Browser for Android ships it.
#
# Output: android/app/src/main/jniLibs/<abi>/libtor.so (an executable, named like a library so
# Android installs it where an app may run binaries from) and android/app/src/main/assets/tor/
# (licences and version).
#
# Usage: tools/android/fetch-tor.sh [tor-browser-version]
set -euo pipefail
TBB="${1:-16.0.3}"
# Tor Browser Developers (signing key), https://support.torproject.org/tbb/how-to-verify-signature/
FPR=EF6E286DDA85EA2A4BA7DE684E2C6E8793298290
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
WORK="${MOODIX_BUILD_DIR:-$HOME/.cache/moodix-android}/tor-$TBB"
mkdir -p "$WORK"; cd "$WORK"

export GNUPGHOME="$WORK/gnupg"; mkdir -p "$GNUPGHOME"; chmod 700 "$GNUPGHOME"
if ! gpg --batch --list-keys "$FPR" >/dev/null 2>&1; then
  gpg --batch --auto-key-locate nodefault,wkd --locate-keys torbrowser@torproject.org >/dev/null
fi
gpg --batch --list-keys --with-colons "$FPR" | grep -q "^fpr:::::::::$FPR:" || { echo "signing key mismatch" >&2; exit 1; }
gpg --batch --export "$FPR" > tor-browser-devs.gpg

for pair in aarch64:arm64-v8a x86_64:x86_64; do
  ARCH="${pair%%:*}"; ABI="${pair##*:}"
  F="tor-expert-bundle-android-$ARCH-$TBB.tar.gz"
  [ -f "$F" ] || curl -sSfL -O "https://dist.torproject.org/torbrowser/$TBB/$F"
  [ -f "$F.asc" ] || curl -sSfL -O "https://dist.torproject.org/torbrowser/$TBB/$F.asc"
  gpgv --keyring ./tor-browser-devs.gpg "$F.asc" "$F"
  rm -rf "x-$ABI"; mkdir "x-$ABI"; tar xzf "$F" -C "x-$ABI"
  mkdir -p "$ROOT/android/app/src/main/jniLibs/$ABI"
  install -m 755 "x-$ABI/tor/libTor.so" "$ROOT/android/app/src/main/jniLibs/$ABI/libtor.so"
  echo "== $ABI: $(du -h "$ROOT/android/app/src/main/jniLibs/$ABI/libtor.so" | cut -f1)"
done

A="$ROOT/android/app/src/main/assets/tor"
rm -rf "$A"; mkdir -p "$A"
cp -r "x-x86_64/tor/docs" "$A/docs" 2>/dev/null || true
printf 'Tor from Tor Browser %s (tor-expert-bundle-android), verified with key %s\n' "$TBB" "$FPR" > "$A/VERSION"
