"""Records every TCP connection attempt (SYN) and every UDP packet seen on lo. Inside the leak-test namespace all traffic goes to lo."""
import json, socket, struct, sys, time

out = open(sys.argv[1], "a", buffering=1)
s = socket.socket(socket.AF_PACKET, socket.SOCK_RAW, socket.ntohs(0x0003))
s.bind(("lo", 0))
while True:
    pkt, addr = s.recvfrom(65535)
    if addr[2] == socket.PACKET_OUTGOING:  # lo delivers each packet twice; keep one copy
        continue
    eth_type = struct.unpack("!H", pkt[12:14])[0]
    if eth_type == 0x0800:
        ihl = (pkt[14] & 0x0F) * 4
        proto = pkt[23]
        src, dst = socket.inet_ntop(socket.AF_INET, pkt[26:30]), socket.inet_ntop(socket.AF_INET, pkt[30:34])
        l4 = 14 + ihl
    elif eth_type == 0x86DD:
        proto = pkt[20]
        src, dst = socket.inet_ntop(socket.AF_INET6, pkt[22:38]), socket.inet_ntop(socket.AF_INET6, pkt[38:54])
        l4 = 54
    else:
        continue
    if proto == 6:
        sport, dport = struct.unpack("!HH", pkt[l4:l4 + 4])
        flags = pkt[l4 + 13]
        if flags & 0x02 and not flags & 0x10:  # SYN without ACK: a new connection attempt
            out.write(json.dumps({"t": time.time(), "proto": "tcp", "src": src, "dst": dst, "dport": dport}) + "\n")
    elif proto == 17:
        sport, dport = struct.unpack("!HH", pkt[l4:l4 + 4])
        rec = {"t": time.time(), "proto": "udp", "src": src, "dst": dst, "sport": sport, "dport": dport}
        if dport == 53:  # decode the DNS question name
            try:
                i, labels = l4 + 8 + 12, []
                while pkt[i]:
                    labels.append(pkt[i + 1:i + 1 + pkt[i]].decode()); i += 1 + pkt[i]
                rec["qname"] = ".".join(labels).lower()
            except Exception:
                pass
        out.write(json.dumps(rec) + "\n")
