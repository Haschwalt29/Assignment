import json
import os
import socket
import subprocess
import tempfile
import time
import unittest
import urllib.request


REPO_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
SERVICE_SCRIPT = os.path.join(REPO_DIR, "scripts", "inventory_service.py")


def get_free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class TestInventoryServiceLinuxTroubleshooting(unittest.TestCase):
    def test_port_bind_failure_then_recovery(self):
        port = get_free_port()
        with tempfile.TemporaryDirectory() as tmpdir:
            log_file = os.path.join(tmpdir, "inventory.log")

            # 1. Hold the target port with a simulated stale socket process
            blocker = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            blocker.bind(("127.0.0.1", port))
            blocker.listen(1)

            try:
                proc_fail = subprocess.run(
                    ["python3", SERVICE_SCRIPT, "--host", "127.0.0.1", "--port", str(port), "--log-file", log_file],
                    capture_output=True,
                    text=True,
                    timeout=5,
                )
                self.assertEqual(proc_fail.returncode, 1)
                with open(log_file, "r", encoding="utf-8") as fh:
                    logs = fh.read()
                self.assertIn("BIND_FAILED", logs)
                self.assertIn("Address already in use", logs)
            finally:
                blocker.close()

            # 2. After freeing the port, service starts and serves thresholds & replenishment
            with subprocess.Popen(
                ["python3", SERVICE_SCRIPT, "--host", "127.0.0.1", "--port", str(port), "--log-file", log_file],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            ) as proc_ok:
                try:
                    deadline = time.time() + 5
                    health = None
                    while time.time() < deadline:
                        try:
                            with urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=1) as resp:
                                health = json.loads(resp.read().decode("utf-8"))
                                break
                        except Exception:
                            time.sleep(0.1)

                    self.assertIsNotNone(health, "Inventory service failed to respond after port was freed")
                    self.assertEqual(health["status"], "healthy")

                    with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/inventory/thresholds", timeout=2) as resp:
                        thresholds = json.loads(resp.read().decode("utf-8"))
                    self.assertTrue(thresholds["success"])
                    self.assertEqual(thresholds["data"][0]["status"], "CRITICAL_LOW")

                    req = urllib.request.Request(
                        f"http://127.0.0.1:{port}/api/inventory/replenish",
                        data=json.dumps({"sku": "SKU-BRG-01", "quantity": 40}).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    )
                    with urllib.request.urlopen(req, timeout=2) as resp:
                        self.assertEqual(resp.status, 201)
                        order_res = json.loads(resp.read().decode("utf-8"))
                    self.assertEqual(order_res["data"]["supplier"], "Precision Parts Corp")
                finally:
                    proc_ok.terminate()
                    proc_ok.wait(timeout=5)


if __name__ == "__main__":
    unittest.main(verbosity=2)
