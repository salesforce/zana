"""Run the native Herdr client on a PTY, or connect a Herdr pane to Zana's PTY."""
import codecs
import fcntl
import json
import os
import pty
import select
import signal
import shutil
import subprocess
import socket
import struct
import sys
import termios
import time
import tty


def frame(value):
    return (json.dumps(value, separators=(",", ":")) + "\n").encode()


def write_all(fd, data):
    while data:
        size = os.write(fd, data)
        data = data[size:]


def client(binary, cols, rows):
    # Set the grid before exec so the first Herdr frame matches the actual slot.
    pid, master = pty.fork()
    if pid == 0:
        fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
        os.execv(binary, [binary])
    pending = b""
    try:
        while True:
            ready, _, _ = select.select([0, master], [], [])
            if master in ready:
                try:
                    data = os.read(master, 32768)
                except OSError:
                    return
                if not data:
                    return
                write_all(1, data)
            if 0 in ready:
                data = os.read(0, 32768)
                if not data:
                    return
                pending += data
                while b"\n" in pending:
                    line, pending = pending.split(b"\n", 1)
                    message = json.loads(line)
                    if "input" in message:
                        write_all(master, message["input"].encode("utf-8"))
                    else:
                        w, h = message["size"]
                        fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack("HHHH", h, w, 0, 0))
                if len(pending) > 1024 * 1024:
                    return
    finally:
        os.close(master)
        try:
            os.kill(pid, signal.SIGHUP)
            os.waitpid(pid, 0)
        except ProcessLookupError:
            pass


def peer_pid(sock):
    if sys.platform == "darwin":
        # Darwin SOL_LOCAL=0, LOCAL_PEERPID=2. Linux exposes struct ucred.
        return sock.getsockopt(0, 2)
    return struct.unpack("3i", sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))[0]


def server(binary, directory):
    # The parent alone owns this input pipe. No bearer is written to disk or argv.
    proc = subprocess.Popen([binary, "server"], stdin=subprocess.DEVNULL)
    pending = b""
    grant = None
    try:
        while proc.poll() is None:
            readable, _, _ = select.select([0], [], [], .08 if grant else .50)
            if readable:
                data = os.read(0, 4096)
                if not data:
                    return
                pending += data
                while b"\n" in pending:
                    row, pending = pending.split(b"\n", 1)
                    grant = json.loads(row)
                    deadline = time.monotonic() + 4
            if grant:
                try:
                    with socket.socket(socket.AF_UNIX) as peer:
                        peer.settimeout(.5)
                        peer.connect(os.path.join(directory, "relay.sock"))
                        if peer_pid(peer) != grant["pid"]:
                            raise PermissionError("relay identity changed")
                        peer.sendall(frame({"attach": grant["attach"], "socket": grant["socket"]}))
                        if peer.recv(1) != b"1":
                            raise ConnectionError("relay did not attach")
                        write_all(1, frame({"nonce": grant["nonce"], "ok": True}))
                        grant = None
                except OSError as error:
                    if time.monotonic() >= deadline:
                        write_all(1, frame({"nonce": grant["nonce"], "ok": False, "reason": type(error).__name__}))
                        grant = None
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=1)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
        shutil.rmtree(directory, ignore_errors=True)


def relay(directory, supervisor_pid):
    tty.setraw(0)
    size_dirty = [True]

    def resized(_signum, _frame):
        size_dirty[0] = True

    signal.signal(signal.SIGWINCH, resized)
    decoder = codecs.getincrementaldecoder("utf-8")("replace")
    peer = None
    with socket.socket(socket.AF_UNIX) as control:
        path = os.path.join(directory, "relay.sock")
        control.bind(path)
        os.chmod(path, 0o600)
        control.listen(4)
        try:
            while True:
                readable, _, _ = select.select([0, control] + ([peer] if peer else []), [], [], .15)
                if control in readable:
                    sender, _ = control.accept()
                    with sender:
                        if peer_pid(sender) != supervisor_pid:
                            continue
                        sender.settimeout(1)
                        with sender.makefile("rb") as stream:
                            msg = json.loads(stream.readline(1024))
                        if peer:
                            peer.close()
                        peer = socket.socket(socket.AF_UNIX)
                        try:
                            peer.settimeout(2)
                            peer.connect(msg["socket"])
                            peer.sendall(frame({"attach": msg["attach"]}))
                            peer.settimeout(None)
                            sender.sendall(b"1")
                        except OSError:
                            peer.close()
                            peer = None
                        size_dirty[0] = True
                        decoder.reset()
                try:
                    if peer and size_dirty[0]:
                        size = os.get_terminal_size(0)
                        if size.columns and size.lines:
                            peer.sendall(frame({"size": [size.columns, size.lines]}))
                        size_dirty[0] = False
                    if peer and peer in readable:
                        data = peer.recv(32768)
                        if not data:
                            raise ConnectionError()
                        write_all(1, data)
                    if 0 in readable:
                        data = os.read(0, 8192)
                        if not data:
                            return
                        if peer:
                            value = decoder.decode(data)
                            if value:
                                peer.sendall(frame({"input": value}))
                except OSError:
                    if peer:
                        peer.close()
                        peer = None
        finally:
            if peer:
                peer.close()


if __name__ == "__main__":
    if sys.argv[1] == "client":
        client(sys.argv[2], int(sys.argv[3]), int(sys.argv[4]))
    elif sys.argv[1] == "server":
        server(sys.argv[2], sys.argv[3])
    else:
        relay(sys.argv[2], int(sys.argv[3]))
