"""A SOCKS5 server that records every CONNECT (hostname, port, credentials) and then refuses it. Stands in for Tor."""
import json, socket, sys, threading

port, logfile = int(sys.argv[1]), sys.argv[2]
out = open(logfile, "a", buffering=1)
srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
srv.bind(("127.0.0.1", port))
srv.listen(64)

def recvn(c, n):
    b = b""
    while len(b) < n:
        chunk = c.recv(n - len(b))
        if not chunk:
            raise EOFError
        b += chunk
    return b

def handle(c):
    try:
        ver, n = recvn(c, 2)
        methods = recvn(c, n)
        user = None
        if 2 in methods:
            c.sendall(b"\x05\x02")
            _, ul = recvn(c, 2); user = recvn(c, ul).decode()
            pl = recvn(c, 1)[0]; recvn(c, pl)
            c.sendall(b"\x01\x00")
        else:
            c.sendall(b"\x05\x00")
        _, cmd, _, atyp = recvn(c, 4)
        if atyp == 3:
            host = recvn(c, recvn(c, 1)[0]).decode()
        elif atyp == 1:
            host = socket.inet_ntoa(recvn(c, 4))
        else:
            host = socket.inet_ntop(socket.AF_INET6, recvn(c, 16))
        dport = int.from_bytes(recvn(c, 2), "big")
        out.write(json.dumps({"host": host, "port": dport, "atyp": atyp, "user": user}) + "\n")
        c.sendall(b"\x05\x04\x00\x01\x00\x00\x00\x00\x00\x00")  # host unreachable
    except Exception:
        pass
    finally:
        c.close()

while True:
    conn, _ = srv.accept()
    threading.Thread(target=handle, args=(conn,), daemon=True).start()
