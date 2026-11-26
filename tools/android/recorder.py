"""Stands in for the whole internet during the Android leak test, and records what reached it.

The phone's firewall sends here, instead of out:
  · every TCP connection the app's user id makes off the device  → :19999 (logs the TLS server
    name or HTTP host it was meant for, then hangs up)
  · every UDP packet the app's user id sends off the device       → :19998 (logs it; a DNS query
    gets its name logged and an NXDOMAIN answer)
  · every DNS query any other process on the phone makes         → :19953 (the same, logged apart:
    Android looks names up on an app's behalf, so a lookup can show up here)
Nothing is forwarded anywhere. Usage: recorder.py <out.jsonl>
"""
import json, socket, struct, sys, threading, time

out = open(sys.argv[1], "a", buffering=1)
lock = threading.Lock()

def log(rec):
    rec["t"] = round(time.time(), 3)
    with lock:
        out.write(json.dumps(rec) + "\n")

def dns_name(b):
    try:
        i, labels = 12, []
        while b[i]:
            n = b[i]; labels.append(b[i + 1:i + 1 + n].decode("ascii", "replace")); i += n + 1
        qtype = struct.unpack(">H", b[i + 1:i + 3])[0]
        return ".".join(labels).lower(), qtype, i + 5
    except Exception:
        return None, None, None

def nxdomain(q, end):
    flags = struct.pack(">H", 0x8183)  # response, recursion desired+available, NXDOMAIN
    return q[:2] + flags + q[4:6] + b"\x00\x00\x00\x00\x00\x00" + q[12:end]

def udp(port, kind):
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.bind(("127.0.0.1", port))
    while True:
        b, addr = s.recvfrom(65535)
        name, qtype, end = dns_name(b) if len(b) > 12 else (None, None, None)
        log({"kind": kind, "proto": "udp", "dns": name, "qtype": qtype, "bytes": len(b)})
        if name is not None:
            try: s.sendto(nxdomain(b, end), addr)
            except Exception: pass

def sni(b):
    # TLS ClientHello → server_name extension
    try:
        if b[0] != 0x16: return None
        i = 5 + 4 + 2 + 32
        i += 1 + b[i]                                   # session id
        i += 2 + struct.unpack(">H", b[i:i + 2])[0]     # cipher suites
        i += 1 + b[i]                                   # compression
        end = i + 2 + struct.unpack(">H", b[i:i + 2])[0]; i += 2
        while i + 4 <= end:
            et, el = struct.unpack(">HH", b[i:i + 4]); i += 4
            if et == 0:
                n = struct.unpack(">H", b[i + 3:i + 5])[0]
                return b[i + 5:i + 5 + n].decode("ascii", "replace")
            i += el
    except Exception:
        return None
    return None

def tcp_conn(c):
    c.settimeout(3)
    b = b""
    try:
        while len(b) < 4096:
            chunk = c.recv(4096)
            if not chunk: break
            b += chunk
            if b[:1] == b"\x16" and len(b) >= 5 and len(b) >= 5 + struct.unpack(">H", b[3:5])[0]: break
            if b"\r\n\r\n" in b: break
    except Exception:
        pass
    host = sni(b)
    if host is None and b[:4] in (b"GET ", b"POST", b"HEAD", b"CONN"):
        for line in b.split(b"\r\n"):
            if line.lower().startswith(b"host:"): host = line[5:].strip().decode("ascii", "replace")
    log({"kind": "app", "proto": "tcp", "host": host, "first": b[:16].hex(), "bytes": len(b)})
    c.close()

def tcp(port):
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.bind(("127.0.0.1", port)); s.listen(64)
    while True:
        c, _ = s.accept()
        threading.Thread(target=tcp_conn, args=(c,), daemon=True).start()

threading.Thread(target=udp, args=(19998, "app"), daemon=True).start()
threading.Thread(target=udp, args=(19953, "system-dns"), daemon=True).start()
tcp(19999)
