#!/usr/bin/env bash
# Installs the Moodix AppImage for the current user: copies it to ~/.local/bin,
# adds a launcher entry and the icon. Remove with: tools/install-desktop.sh --uninstall
set -euo pipefail

here="$(cd "$(dirname "$0")/.." && pwd)"
bin="$HOME/.local/bin/Moodix.AppImage"
desktop="$HOME/.local/share/applications/moodix.desktop"
icon="$HOME/.local/share/icons/hicolor/512x512/apps/moodix.png"

if [[ "${1:-}" == "--uninstall" ]]; then
  rm -f "$bin" "$desktop" "$icon"
  update-desktop-database "$HOME/.local/share/applications" 2>/dev/null || true
  echo "Removed Moodix launcher, icon and AppImage. Your encrypted vault in ~/.config/Moodix is untouched."
  exit 0
fi

appimage="$(ls -t "$here"/release/Moodix-*.AppImage 2>/dev/null | head -n1 || true)"
if [[ -z "$appimage" ]]; then
  echo "No AppImage found in release/. Build one first: npm run dist" >&2
  exit 1
fi

mkdir -p "$(dirname "$bin")" "$(dirname "$desktop")" "$(dirname "$icon")"
# New file + rename, so a running Moodix keeps reading its old (still-mounted) AppImage.
install -m 755 "$appimage" "$bin.new"
mv -f "$bin.new" "$bin"
install -m 644 "$here/build/icon.png" "$icon"
cat > "$desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Moodix
GenericName=Health and trading readiness
Comment=Garmin health trends, wallet and DEX P&L, encrypted and over Tor
Exec=$bin
TryExec=$bin
Icon=moodix
Terminal=false
Categories=Utility;Finance;
Keywords=garmin;health;hrv;sleep;trading;wallet;crypto;hyperliquid;dydx;tor;
StartupWMClass=moodix
EOF
update-desktop-database "$HOME/.local/share/applications" 2>/dev/null || true
echo "Installed: $bin"
echo "Moodix is now in your app launcher (rofi: Super+A)."
