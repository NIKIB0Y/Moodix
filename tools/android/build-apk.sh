#!/usr/bin/env bash
# Builds the Android app: the same UI and backend as the desktop app, plus the Android shell.
#
#   tools/android/build-apk.sh [debug|release]      (default: debug; ABIS="x86_64" for the emulator only)
#
# Needs, once: tools/android/build-node.sh (Node for Android) and tools/android/fetch-tor.sh (Tor).
# Release builds are signed with MOODIX_KEYSTORE (+ MOODIX_KEYSTORE_PASSWORD, MOODIX_KEY_ALIAS)
# when set, otherwise with the debug key.
# Output: android/app/build/outputs/apk/<type>/ — one APK per architecture and a universal one.
set -euo pipefail
TYPE="${1:-debug}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
A="$ROOT/android/app/src/main"
cd "$ROOT"

# ABIS="x86_64" builds for the emulator alone (e.g. before the arm64 Node is built).
for abi in ${ABIS:-arm64-v8a x86_64}; do
  [ -x "$A/jniLibs/$abi/libnode.so" ] || { echo "Missing $abi Node: run tools/android/build-node.sh" >&2; exit 1; }
  [ -x "$A/jniLibs/$abi/libtor.so" ] || { echo "Missing $abi Tor: run tools/android/fetch-tor.sh" >&2; exit 1; }
done

npm run build --silent             # type check, UI (dist/), desktop main
node tools/build-main.mjs --android # backend bundle → assets/backend/backend.cjs
rm -rf "$A/assets/www"
mkdir -p "$A/assets/www"
cp -r dist/. "$A/assets/www/"

export JAVA_HOME="${JAVA_HOME:-/usr/lib/jvm/java-21-openjdk}"
cd "$ROOT/android"
case "$TYPE" in
  debug) ./gradlew --quiet assembleDebug ;;
  release) ./gradlew --quiet assembleRelease ;;
  *) echo "debug or release" >&2; exit 1 ;;
esac
ls -la "app/build/outputs/apk/$TYPE/"
