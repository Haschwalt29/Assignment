import json
import os
import socket
import subprocess
import tempfile
import time
import unittest
import urllib.error
import urllib.request


REPO_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
SERVICE_SCRIPT = os.path.join(REPO_DIR, "scripts", "inventory_service.py")
TEST_TOKEN = "ephemeral-ci-test-token-do-not-commit"


def get_free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def post_json(url, payload, headers=None):
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json", **(headers or {})},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=2) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as err:
        return err.code, json.loads(err.read().decode("utf-8"))


class TestInventorySecurity(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.port = get_free_port()
        cls.tmpdir = tempfile.TemporaryDirectory()
        cls.log_file = os.path.join(cls.tmpdir.name, "inventory_sec.log")
        env = {**os.environ, "INVENTORY_API_TOKEN": TEST_TOKEN}
        cls.proc = subprocess.Popen(
            ["python3", SERVICE_SCRIPT, "--host", "127.0.0.1", "--port", str(cls.port), "--log-file", cls.log_file],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            env=env,
        )
        deadline = time.time() + 5
        while time.time() < deadline:
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{cls.port}/health", timeout=1) as resp:
                    if resp.status == 200:
                        return
            except Exception:
                time.sleep(0.1)
        raise RuntimeError("Inventory service failed to start for security tests")

    @classmethod
    def tearDownClass(cls):
        cls.proc.terminate()
        cls.proc.wait(timeout=5)
        cls.tmpdir.cleanup()

    def test_unauthenticated_replenish_blocked(self):
        status, body = post_json(
            f"http://127.0.0.1:{self.port}/api/inventory/replenish",
            {"sku": "SKU-BRG-01", "quantity": 40},
        )
        self.assertEqual(status, 401)
        self.assertFalse(body["success"])

    def test_invalid_token_blocked(self):
        status, body = post_json(
            f"http://127.0.0.1:{self.port}/api/inventory/replenish",
            {"sku": "SKU-BRG-01", "quantity": 40},
            headers={"Authorization": "Bearer wrong-token"},
        )
        self.assertEqual(status, 401)
        self.assertFalse(body["success"])

    def test_malformed_sku_and_boolean_quantity_rejected(self):
        status_sku, _ = post_json(
            f"http://127.0.0.1:{self.port}/api/inventory/replenish",
            {"sku": "SKU-BRG-01; DROP TABLE", "quantity": 10},
            headers={"Authorization": f"Bearer {TEST_TOKEN}"},
        )
        self.assertEqual(status_sku, 400)

        status_bool, _ = post_json(
            f"http://127.0.0.1:{self.port}/api/inventory/replenish",
            {"sku": "SKU-BRG-01", "quantity": True},
            headers={"Authorization": f"Bearer {TEST_TOKEN}"},
        )
        self.assertEqual(status_bool, 400)

    def test_authorized_replenish_succeeds(self):
        status, body = post_json(
            f"http://127.0.0.1:{self.port}/api/inventory/replenish",
            {"sku": "SKU-BRG-01", "quantity": 40},
            headers={"Authorization": f"Bearer {TEST_TOKEN}"},
        )
        self.assertEqual(status, 201)
        self.assertTrue(body["success"])
        self.assertEqual(body["data"]["supplier"], "Precision Parts Corp")


if __name__ == "__main__":
    unittest.main(verbosity=2)
