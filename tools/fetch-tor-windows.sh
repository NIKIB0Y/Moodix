#!/usr/bin/env bash
# Puts the Tor Project's own Windows build of tor into vendor/tor/win32-x64/ (the Windows app ships
# it as resources/tor/win32-x64/tor.exe), checked against the Tor Browser developers' signing key.
#
# Usage: tools/fetch-tor-windows.sh [tor-browser-version]
set -euo pipefail
TBB="${1:-16.0.3}"
# Tor Browser Developers (signing key), https://support.torproject.org/tbb/how-to-verify-signature/
FPR=EF6E286DDA85EA2A4BA7DE684E2C6E8793298290
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORK="${MOODIX_BUILD_DIR:-$HOME/.cache/moodix-android}/tor-$TBB"
mkdir -p "$WORK"; cd "$WORK"

export GNUPGHOME="$WORK/gnupg"; mkdir -p "$GNUPGHOME"; chmod 700 "$GNUPGHOME"
if ! gpg --batch --list-keys "$FPR" >/dev/null 2>&1; then
  gpg --batch --auto-key-locate nodefault,wkd --locate-keys torbrowser@torproject.org >/dev/null
fi
gpg --batch --list-keys --with-colons "$FPR" | grep -q "^fpr:::::::::$FPR:" || { echo "signing key mismatch" >&2; exit 1; }
gpg --batch --export "$FPR" > tor-browser-devs.gpg

F="tor-expert-bundle-windows-x86_64-$TBB.tar.gz"
[ -f "$F" ] || curl -sSfL -O "https://dist.torproject.org/torbrowser/$TBB/$F"
[ -f "$F.asc" ] || curl -sSfL -O "https://dist.torproject.org/torbrowser/$TBB/$F.asc"
gpgv --keyring ./tor-browser-devs.gpg "$F.asc" "$F"
rm -rf x-win; mkdir x-win; tar xzf "$F" -C x-win

OUT="$ROOT/vendor/tor/win32-x64"
rm -rf "$OUT"; mkdir -p "$OUT/licenses"
install -m 755 x-win/tor/tor.exe "$OUT/tor.exe"
cp x-win/docs/*.txt "$OUT/licenses/"
printf 'Tor from Tor Browser %s (tor-expert-bundle-windows-x86_64), verified with key %s\n' "$TBB" "$FPR" > "$OUT/VERSION"
echo "== $OUT/tor.exe: $(du -h "$OUT/tor.exe" | cut -f1)"
