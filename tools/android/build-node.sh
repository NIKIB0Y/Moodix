#!/usr/bin/env bash
# Builds Node.js for Android from the official, signature-checked source, so the phone runs the
# same backend code on the same Node version as the PC app (Electron 45 ships Node 24.22.3).
#
# Output: android/app/src/main/jniLibs/<abi>/libnode.so — an executable, named like a library so
# Android installs it into the app's native library folder, the one place an app may run binaries
# from. Moodix starts it as a child process and talks to it over stdin/stdout.
#
# Usage: tools/android/build-node.sh [x86_64] [arm64]     (default: both)
# Needs: the Android NDK (r28+, for 16 KB page alignment), python3, make, a host C++ compiler, gpgv.
set -euo pipefail
NODE_VERSION=24.22.3
API=26
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
NDK="${ANDROID_NDK_HOME:-${ANDROID_HOME:-$HOME/Android/Sdk}/ndk/28.2.13676358}"
WORK="${MOODIX_BUILD_DIR:-$HOME/.cache/moodix-android}"
JOBS="${JOBS:-$(( $(nproc) > 6 ? $(nproc) - 4 : 2 ))}"
TARBALL="node-v$NODE_VERSION.tar.xz"
TOOLS="$NDK/toolchains/llvm/prebuilt/linux-x86_64/bin"
[ -x "$TOOLS/clang" ] || { echo "No Android NDK at $NDK (set ANDROID_NDK_HOME)" >&2; exit 1; }

mkdir -p "$WORK/src"
cd "$WORK/src"
if [ ! -f "$TARBALL.verified" ]; then
  curl -sSfL -O "https://nodejs.org/dist/v$NODE_VERSION/$TARBALL"
  curl -sSfL -O "https://nodejs.org/dist/v$NODE_VERSION/SHASUMS256.txt"
  curl -sSfL -O "https://nodejs.org/dist/v$NODE_VERSION/SHASUMS256.txt.sig"
  # Node's release keys, as published by the Node.js project.
  curl -sSfL -o node-release-keys.kbx https://raw.githubusercontent.com/nodejs/release-keys/HEAD/gpg/pubring.kbx
  gpgv --keyring ./node-release-keys.kbx SHASUMS256.txt.sig SHASUMS256.txt
  grep " $TARBALL\$" SHASUMS256.txt | sha256sum -c -
  touch "$TARBALL.verified"
fi

for ARCH in "${@:-x86_64 arm64}"; do
  case "$ARCH" in
    arm64|aarch64) DEST=arm64; GYP=arm64; PREFIX=aarch64-linux-android; ABI=arm64-v8a ;;
    x86_64|x64)    DEST=x64;   GYP=x64;   PREFIX=x86_64-linux-android;  ABI=x86_64 ;;
    *) echo "unknown arch $ARCH" >&2; exit 1 ;;
  esac
  B="$WORK/build/$ABI"
  echo "== Node $NODE_VERSION for $ABI (API $API) in $B"
  # RESUME=1 continues an interrupted build in place instead of starting over.
  if [ "${RESUME:-}" = 1 ] && [ -f "$B/out/Makefile" ]; then
    cd "$B"
  else
    rm -rf "$B"; mkdir -p "$B"
    tar xf "$WORK/src/$TARBALL" -C "$B" --strip-components=1
    cd "$B"
  fi
  python3 -I "$ROOT/tools/android/patch-node.py"
  export PATH="$TOOLS:$PATH"
  export CC="$TOOLS/$PREFIX$API-clang" CXX="$TOOLS/$PREFIX$API-clang++"
  export CC_host="${CC_HOST:-gcc}" CXX_host="${CXX_HOST:-g++}"
  export GYP_DEFINES="target_arch=$GYP v8_target_arch=$GYP android_target_arch=$GYP host_os=linux OS=android android_ndk_path=$NDK"
  # Self-contained: no libc++_shared.so to ship alongside it.
  export LDFLAGS="-static-libstdc++"
  if [ "${RESUME:-}" != 1 ] || [ ! -f out/Makefile ]; then
    ./configure --dest-cpu=$DEST --dest-os=android --cross-compiling --openssl-no-asm \
      --with-intl=small-icu --without-npm --without-corepack --without-amaro --without-inspector --without-sqlite
  fi
  nice -n 10 make -j"$JOBS"
  mkdir -p "$ROOT/android/app/src/main/jniLibs/$ABI"
  "$TOOLS/llvm-strip" -o "$ROOT/android/app/src/main/jniLibs/$ABI/libnode.so" out/Release/node
  echo "== built $ABI: $(du -h "$ROOT/android/app/src/main/jniLibs/$ABI/libnode.so" | cut -f1)"
  cd "$WORK"
done
