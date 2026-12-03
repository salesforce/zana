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
import threading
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


# Bincode tags from Herdr's generation-1 endpoint protocol. The snapshot is a
# named JSON control; an endpoint request is two strings (boot ID and JSON).
SNAPSHOT_PREFIX = b"\x14\x11shell.snapshot.v1"
REQUEST_PREFIX = b"\x0f"
MAX_FRAME = 2 * 1024 * 1024
MAX_GRAPHICS_FRAME = 32 * 1024 * 1024


def string_bounds(payload, offset):
    marker = payload[offset]
    width = {251: 2, 252: 4, 253: 8}.get(marker, 0)
    start = offset + 1 + width
    size = int.from_bytes(payload[offset + 1:start], "little") if width else marker
    if marker > 253 or start + size > len(payload):
        raise ValueError("Invalid endpoint string")
    return start, start + size


def json_string(value):
    data = json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")
    size = len(data)
    if size < 251:
        return bytes([size]) + data
    if size <= 65535:
        return b"\xfb" + struct.pack("<H", size) + data
    return b"\xfc" + struct.pack("<I", size) + data


class DisplaySpaces:
    def __init__(self):
        self.order = None

    def snapshot(self, payload):
        """Keep native IDs and leave companion terminals in their own spaces."""
        try:
            start, end = string_bounds(payload, 0)
            if end != len(payload):
                return payload
            snapshot = json.loads(payload[start:end])
            spaces, agents = snapshot["workspaces"], snapshot["agents"]
            if not isinstance(spaces, list) or not isinstance(agents, list):
                return payload
            if any(not isinstance(row["workspace_id"], str) for rows in (spaces, agents) for row in rows):
                return payload
            occupied = {agent["workspace_id"] for agent in agents}
            visible = [space for space in spaces if space["workspace_id"] in occupied]
            if len(visible) == len(spaces):
                self.order = None
                return payload
            snapshot["workspaces"] = visible
            filtered = json_string(snapshot)
            if len(SNAPSHOT_PREFIX) + len(filtered) > MAX_FRAME:
                return payload
            self.order = (snapshot["boot_id"].encode(), tuple(space["workspace_id"] for space in visible))
            return filtered
        except (IndexError, KeyError, TypeError, ValueError, RecursionError, AttributeError):
            return payload

    def request(self, payload):
        # Dragging a space generates an index in the visible list. Anchor the
        # move to its destination ID so hidden spaces never offset a drop.
        order = self.order
        if order is None or b'"workspace.move"' not in payload:
            return payload
        try:
            start, boot_end = string_bounds(payload, 0)
            if payload[start:boot_end] != order[0]:
                return payload
            start, end = string_bounds(payload, boot_end)
            if end != len(payload):
                return payload
            request = json.loads(payload[start:end])
            if request["method"] != "workspace.move":
                return payload
            params = request["params"]
            if set(params) != {"workspace_id", "insert_index"}:
                return payload
            visible = order[1]
            source, index = params["workspace_id"], params["insert_index"]
            if source not in visible or type(index) is not int or not 0 <= index <= len(visible):
                return payload
            before = visible[index] if index < len(visible) else None
            request["method"] = "workspace.move_block"
            request["params"] = {"workspace_ids": [source], "before_workspace_id": before}
            moved = payload[:boot_end] + json_string(request)
            return moved if len(REQUEST_PREFIX) + len(moved) <= MAX_FRAME else payload
        except (IndexError, KeyError, TypeError, ValueError, RecursionError):
            return payload


def relay_frames(source, target, prefix, transform):
    while True:
        header = source.read(4)
        if len(header) != 4:
            return
        size, = struct.unpack("<I", header)
        if size > MAX_GRAPHICS_FRAME:
            return
        lead = source.read(min(size, len(prefix)))
        remaining = size - len(lead)
        if lead == prefix:
            if size > MAX_FRAME:
                return
            payload = source.read(remaining)
            if len(payload) != remaining:
                return
            filtered = transform(payload)
            target.sendall(struct.pack("<I", len(lead) + len(filtered)) + lead + filtered)
        else:
            target.sendall(header + lead)
            while remaining:
                chunk = source.read(min(remaining, 65536))
                if not chunk:
                    return
                target.sendall(chunk)
                remaining -= len(chunk)


def end_connection(sock):
    try:
        sock.shutdown(socket.SHUT_RDWR)
    except OSError:
        pass


def serve_display(client, native_socket, slots):
    try:
        with client, socket.socket(socket.AF_UNIX) as native:
            native.connect(native_socket)
            spaces = DisplaySpaces()

            def forward_input():
                try:
                    with client.makefile("rb") as source:
                        relay_frames(source, native, REQUEST_PREFIX, spaces.request)
                except OSError:
                    pass
                finally:
                    end_connection(native)

            # Block per connection so slow terminals never stall the PTY supervisor.
            inputs = threading.Thread(target=forward_input, daemon=True)
            inputs.start()
            try:
                with native.makefile("rb") as source:
                    relay_frames(source, client, SNAPSHOT_PREFIX, spaces.snapshot)
            finally:
                end_connection(client)
                end_connection(native)
                inputs.join()
    except OSError:
        pass
    finally:
        slots.release()


def supervise(binary, path):
    # Keep source bytes in inherited pipes and private sockets. The parent
    # associates OS-authenticated peer PIDs with pane.process_info from Herdr.
    directory = os.path.dirname(path)
    # HERDR_SOCKET_PATH determines both sockets. The display client uses this
    # alias for the ordinary API, and its derived socket for sidebar snapshots.
    os.symlink("herdr.sock", os.path.join(directory, "display.sock"))
    display_path = os.path.join(directory, "display-client.sock")
    native_socket = os.path.join(directory, "herdr-client.sock")
    display_slots = threading.BoundedSemaphore(4)
    with socket.socket(socket.AF_UNIX) as listener, socket.socket(socket.AF_UNIX) as displays:
        displays.bind(display_path)
        os.chmod(display_path, 0o600)
        displays.listen(4)
        listener.bind(path)
        os.chmod(path, 0o600)
        listener.listen(64)
        proc = subprocess.Popen([binary, "server"], stdin=subprocess.DEVNULL)
        clients, peer_ids, buffers, pending = {}, {}, {}, b""
        try:
            while proc.poll() is None:
                ready, _, _ = select.select([0, listener, displays, *clients.values()], [], [], .5)
                for fd in ready:
                    if fd == displays:
                        peer, _ = displays.accept()
                        if display_slots.acquire(blocking=False):
                            threading.Thread(target=serve_display, args=(peer, native_socket, display_slots), daemon=True).start()
                        else:
                            peer.close()
                    elif fd == listener:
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
            if os.path.basename(directory).startswith("zcc-herdr-fleet-") and os.path.basename(path) == "transport.sock":
                shutil.rmtree(directory, ignore_errors=True)


if __name__ == "__main__":
    if sys.argv[1] == "server":
        supervise(sys.argv[2], sys.argv[3])
    else:
        pane(sys.argv[2], int(sys.argv[3]))
