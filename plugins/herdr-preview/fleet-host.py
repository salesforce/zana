"""Transport for the disposable native Herdr Agents view (Unix only)."""
import codecs
import json
import os
import select
import shutil
import signal
import socket
import struct
import subprocess
import sys
import tty


def identity(peer):
    if sys.platform == "darwin":
        return peer.getsockopt(0, 2)  # SOL_LOCAL, LOCAL_PEERPID
    return struct.unpack("3i", peer.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))[0]


def frame(value):
    return (json.dumps(value, separators=(",", ":")) + "\n").encode()


def write_all(fd, data):
    while data:
        data = data[os.write(fd, data):]


def pane(path, host_pid):
    """Only the supervisor which created the workspace can send pane output."""
    tty.setraw(0)
    with socket.socket(socket.AF_UNIX) as peer:
        peer.connect(path)
        if identity(peer) != host_pid:
            return
        dirty = [True]
        def resized(_sig, _frame):
            dirty[0] = True
        signal.signal(signal.SIGWINCH, resized)
        decoder = codecs.getincrementaldecoder("utf-8")("replace")
        while True:
            if dirty[0]:
                dirty[0] = False
                size = os.get_terminal_size(0)
                peer.sendall(frame({"size": [size.columns, size.lines]}))
            ready, _, _ = select.select([0, peer], [], [], .2)
            if peer in ready:
                data = peer.recv(32768)
                if not data:
                    return
                write_all(1, data)
            if 0 in ready:
                data = os.read(0, 8192)
                if not data:
                    return
                value = decoder.decode(data)
                if value:
                    peer.sendall(frame({"input": value}))


def supervise(binary, path):
    # Keep source bytes in inherited pipes and private sockets. The parent
    # associates OS-authenticated peer PIDs with pane.process_info from Herdr.
    with socket.socket(socket.AF_UNIX) as listener:
        listener.bind(path)
        os.chmod(path, 0o600)
        listener.listen(64)
        proc = subprocess.Popen([binary, "server"], stdin=subprocess.DEVNULL)
        clients, peer_ids, buffers, pending = {}, {}, {}, b""
        try:
            while proc.poll() is None:
                ready, _, _ = select.select([0, listener, *clients.values()], [], [], .5)
                for fd in ready:
                    if fd == listener:
                        peer, _ = listener.accept()
                        try:
                            pid = identity(peer)
                        except OSError:
                            peer.close()
                            continue
                        if pid in clients or len(clients) >= 512:
                            peer.close()
                        else:
                            clients[pid], peer_ids[peer], buffers[pid] = peer, pid, b""
                    elif fd == 0:
                        data = os.read(0, 65536)
                        if not data:
                            return
                        pending += data
                        while b"\n" in pending:
                            line, pending = pending.split(b"\n", 1)
                            msg = json.loads(line)
                            peer = clients.get(msg["pid"])
                            if peer and isinstance(msg.get("output"), str):
                                try:
                                    peer.settimeout(.25)
                                    peer.sendall(msg["output"].encode("utf-8"))
                                except OSError:
                                    peer.close()
                                    del clients[msg["pid"]], buffers[msg["pid"]], peer_ids[peer]
                                    write_all(1, frame({"pid": msg["pid"], "event": {"closed": True}}))
                                finally:
                                    if peer.fileno() >= 0:
                                        peer.settimeout(None)
                        if len(pending) > 512 * 1024:
                            return
                    elif fd.fileno() >= 0:
                        pid = peer_ids[fd]
                        try:
                            data = fd.recv(32768)
                        except OSError:
                            data = b""
                        if not data:
                            fd.close()
                            del clients[pid], buffers[pid], peer_ids[fd]
                            write_all(1, frame({"pid": pid, "event": {"closed": True}}))
                            continue
                        buf = buffers[pid] + data
                        while b"\n" in buf:
                            line, buf = buf.split(b"\n", 1)
                            try:
                                msg = json.loads(line)
                                if isinstance(msg, dict) and len(msg) == 1 and ("size" in msg or "input" in msg):
                                    write_all(1, frame({"pid": pid, "event": msg}))
                            except (ValueError, UnicodeError):
                                pass
                        if len(buf) > 128 * 1024:
                            fd.close()
                            del clients[pid], buffers[pid], peer_ids[fd]
                            write_all(1, frame({"pid": pid, "event": {"closed": True}}))
                        else:
                            buffers[pid] = buf
        finally:
            for peer in clients.values():
                peer.close()
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()
            directory = os.path.dirname(path)
            if os.path.basename(directory).startswith("zcc-herdr-fleet-") and os.path.basename(path) == "transport.sock":
                shutil.rmtree(directory, ignore_errors=True)


if __name__ == "__main__":
    if sys.argv[1] == "server":
        supervise(sys.argv[2], sys.argv[3])
    else:
        pane(sys.argv[2], int(sys.argv[3]))
