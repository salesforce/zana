"""Regression checks for the native Agents sidebar protocol."""
import io
import json
import runpy
import struct
import unittest
from pathlib import Path


host = runpy.run_path(str(Path(__file__).resolve().parents[1] / "fleet-host.py"))


def wire_string(value):
    encoded = value if isinstance(value, bytes) else json.dumps(value).encode()
    if len(encoded) <= 250:
        return bytes([len(encoded)]) + encoded
    return b"\xfb" + struct.pack("<H", len(encoded)) + encoded


class FleetDisplayTests(unittest.TestCase):
    def test_filtered_drag_anchors_both_ends_without_changing_hidden_shells(self):
        display = host["DisplaySpaces"]()
        boot = wire_string(b"test-boot-id")
        snapshot = {
            "boot_id": "test-boot-id",
            "workspaces": [{"workspace_id": name} for name in ["shell", "a", "b"]],
            "agents": [{"workspace_id": "a"}, {"workspace_id": "b"}],
            "extra": "é" * 300,
        }
        result = display.snapshot(wire_string(snapshot))
        self.assertEqual(struct.unpack("<H", result[1:3])[0], len(result) - 3)
        self.assertEqual(json.loads(result[3:]), dict(snapshot, workspaces=snapshot["workspaces"][1:]))
        for source, index, before in [("a", 2, None), ("b", 0, "a")]:
            request = {"id": "drag", "method": "workspace.move", "params": {"workspace_id": source, "insert_index": index}}
            moved = display.request(boot + wire_string(request))
            expected = dict(request, method="workspace.move_block", params={"workspace_ids": [source], "before_workspace_id": before})
            self.assertEqual(moved[:len(boot)], boot)
            self.assertEqual(json.loads(moved[len(boot) + 1:]), expected)
        snapshot["agents"].append({"workspace_id": "shell"})
        complete = wire_string(snapshot)
        self.assertEqual(display.snapshot(complete), complete)
        self.assertEqual(display.request(boot + wire_string(request)), boot + wire_string(request))

    def test_last_agent_leaves_a_shell_backed_empty_rail(self):
        snapshot = {
            "boot_id": "boot",
            "workspaces": [{"workspace_id": "w1"}],
            "agents": [],
            "panes": [{"workspace_id": "w1", "pane_id": "w1:p1"}],
        }
        filtered = host["DisplaySpaces"]().snapshot(wire_string(snapshot))
        self.assertEqual(json.loads(filtered[1:]), dict(snapshot, workspaces=[]))

    def test_unknown_and_graphics_frames_pass_through(self):
        class Target(io.BytesIO):
            sendall = io.BytesIO.write

        unknown = b"\x14\x11shell.snapshot.v2future"
        graphics = b"\x1f" + b"x" * (3 * 1024 * 1024)
        framed = b"".join(struct.pack("<I", len(part)) + part for part in (unknown, graphics))
        output = Target()
        host["relay_frames"](io.BytesIO(framed), output, host["SNAPSHOT_PREFIX"], self.fail)
        self.assertEqual(output.getvalue(), framed)


if __name__ == "__main__":
    unittest.main()
