#!/usr/bin/env bash
# Runs inside: unshare --user --map-root-user --net --mount
set -euo pipefail
OUT="$1"; MODE="$2"; ROOT="$3"
# No route out: every IPv4/IPv6 address is treated as local, so every packet lands on lo where it's captured.
ip link set lo up
ip route add local 0.0.0.0/0 dev lo table local
ip -6 route add local ::/0 dev lo table local 2>/dev/null || true
# Make name lookups visible: hide systemd-resolved's socket and point DNS at a fake server.
mount -t tmpfs tmpfs /run/systemd/resolve 2>/dev/null || true
mount -t tmpfs tmpfs /run/nscd 2>/dev/null || true
printf 'nameserver 10.53.53.53\noptions attempts:1 timeout:1\n' > "$OUT/resolv.conf"
mount --bind "$OUT/resolv.conf" /etc/resolv.conf
python3 -I "$ROOT/tools/leak/sniffer.py" "$OUT/packets.jsonl" & SNIFF=$!
python3 -I "$ROOT/tools/leak/socks_logger.py" 19050 "$OUT/socks.jsonl" & SOCKS=$!
# wait until the stand-in Tor answers (slow starts made a run prove nothing)
for _ in $(seq 1 50); do python3 -c 'import socket; socket.create_connection(("127.0.0.1", 19050), 0.2).close()' 2>/dev/null && break; sleep 0.2; done
sleep 0.5
cd "$ROOT"
JS="window.__LEAK_TOR__ = '$MODE'; $(cat tools/leak/scenario.js)"
# A Windows build under Wine needs Windows paths (Electron rejects "/tmp/…" there).
P() { case "${MOODIX_LEAK_APP:-}" in wine\ *) winepath -w "$1" 2>/dev/null ;; *) echo "$1" ;; esac; }
MOODIX_PROFILE="$(P "$OUT/profile")" MOODIX_SCREENSHOT="$(P "$OUT/screen.png")" MOODIX_SHOT_DUMP="$(P "$OUT/dump.json")" MOODIX_SHOT_SETTLE=1500 MOODIX_SHOT_JS="$JS" \
  timeout 420 ${MOODIX_LEAK_APP:-./node_modules/.bin/electron .} --no-sandbox > "$OUT/electron.log" 2>&1 || true
sleep 1
kill $SNIFF $SOCKS 2>/dev/null || true
