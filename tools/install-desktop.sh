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
  echo "Removed Moodix launcher, icon and AppImage. Your data in ~/.config/Moodix is untouched."
  exit 0
fi

appimage="$(ls -t "$here"/release/Moodix-*.AppImage 2>/dev/null | head -n1 || true)"
if [[ -z "$appimage" ]]; then
  echo "No AppImage found in release/. Build one first: npm run dist" >&2
  exit 1
fi

mkdir -p "$(dirname "$bin")" "$(dirname "$desktop")" "$(dirname "$icon")"
install -m 755 "$appimage" "$bin"
install -m 644 "$here/build/icon.png" "$icon"
cat > "$desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Moodix
Comment=Garmin health trends meet your trading journal
Exec=$bin %U
Icon=moodix
Terminal=false
Categories=Utility;Office;
StartupWMClass=moodix
EOF
update-desktop-database "$HOME/.local/share/applications" 2>/dev/null || true
echo "Installed: $bin"
echo "Moodix is now in your app launcher."
