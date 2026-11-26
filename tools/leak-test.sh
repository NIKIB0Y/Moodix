#!/usr/bin/env bash
# Leak test: runs the real Moodix app in a network namespace where every packet it
# sends is captured, and checks that in Tor mode nothing goes anywhere except the
# Tor SOCKS port. The "split" run lets Garmin connect directly (an opt-in) and
# allows only DNS for Garmin's own hostnames outside the proxy. The run with Tor
# off is the control (it must show leaks, proving the capture works).
# Usage: tools/leak-test.sh [outdir]
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${1:-$(mktemp -d)}"
for MODE in tor split off; do
  D="$OUT/$MODE"; rm -rf "$D"; mkdir -p "$D"; : > "$D/packets.jsonl"; : > "$D/socks.jsonl"
  echo "== run: Tor $MODE =="
  unshare --user --map-root-user --net --mount bash "$ROOT/tools/leak/inner.sh" "$D" "$MODE" "$ROOT"
  KIND=strict; [ "$MODE" = off ] && KIND=control; [ "$MODE" = split ] && KIND=split
  python3 -I "$ROOT/tools/leak/analyze.py" "$D" 19050 "$KIND" || STATUS=1
  echo
done
exit "${STATUS:-0}"
