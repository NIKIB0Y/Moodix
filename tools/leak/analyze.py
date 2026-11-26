"""Reads the sniffer and SOCKS logs and decides whether anything bypassed the proxy."""
import ipaddress, json, sys
from collections import defaultdict

d, socks_port, expect_leaks = sys.argv[1], int(sys.argv[2]), sys.argv[3] == "control"
split = sys.argv[3] == "split"
GARMIN = ("sso.garmin.com", "connectapi.garmin.com", "thegarth.s3.amazonaws.com")
split_ok = []
pkts = [json.loads(l) for l in open(f"{d}/packets.jsonl") if l.strip()]
socks = [json.loads(l) for l in open(f"{d}/socks.jsonl") if l.strip()]

def loop(ip): return ipaddress.ip_address(ip).is_loopback
leaks, local_other = [], []
for p in pkts:
    if p["proto"] == "tcp":
        if p["dst"] in ("127.0.0.1", "::1") and p["dport"] == socks_port: continue
        (leaks if not loop(p["dst"]) else local_other).append(p)
    else:
        if loop(p["src"]) and loop(p["dst"]) and p["dport"] not in (53,): local_other.append(p); continue
        if split and p.get("dport") == 53 and p.get("qname") in GARMIN: split_ok.append(p); continue
        leaks.append(p)

print(f"packets captured: {len(pkts)} · to the SOCKS port: {sum(1 for p in pkts if p['proto']=='tcp' and p.get('dport')==socks_port)}")
print(f"SOCKS CONNECTs: {len(socks)} · all by hostname (no local DNS): {all(s['atyp']==3 for s in socks)}")
by_user = defaultdict(set)
for s in socks: by_user[s["user"]].add(s["host"])
print("circuits (SOCKS credential → hosts):")
for u, hosts in sorted(by_user.items(), key=lambda x: str(x[0])):
    tag = (u or "none").split("-")[-1][:14] if u else "none"
    print(f"  {tag:<16} {', '.join(sorted(hosts))}")
print(f"other loopback traffic: {len(local_other)}")
if split: print(f"direct Garmin lookups (allowed by choice): {len(split_ok)} · names: {sorted(set(p['qname'] for p in split_ok))}")
if leaks:
    print(f"PACKETS THAT BYPASSED THE PROXY: {len(leaks)}")
    for p in leaks[:15]: print("  ", p)
else:
    print("PACKETS THAT BYPASSED THE PROXY: none")
vacuous = not expect_leaks and len(socks) == 0
if vacuous: print("NO REQUESTS REACHED THE PROXY: the run proves nothing")
ok = bool(leaks) if expect_leaks else (not leaks and not vacuous)
print("RESULT:", "PASS" if ok else "FAIL", "(control run: leaks expected and seen)" if expect_leaks else "")
sys.exit(0 if ok else 1)
