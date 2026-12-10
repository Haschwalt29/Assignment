#!/usr/bin/env python3
"""
Inventory Manager Service (Stock Thresholds & Supplier Replenishment)
Designed for Linux/WSL execution and port-binding troubleshooting demos.
"""

import argparse
import hmac
import json
import logging
import os
import re
import signal
import sys
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer


DEFAULT_THRESHOLDS = [
    {
        "sku": "SKU-BRG-01",
        "name": "Industrial Roller Bearing",
        "currentStock": 4,
        "lowThreshold": 10,
        "reorderPoint": 25,
        "supplier": "Precision Parts Corp",
        "leadTimeDays": 4,
    },
    {
        "sku": "SKU-FLT-09",
        "name": "Air Intake Pleated Filter",
        "currentStock": 14,
        "lowThreshold": 12,
        "reorderPoint": 30,
        "supplier": "Apex Clean Air Ltd",
        "leadTimeDays": 6,
    },
    {
        "sku": "SKU-SNS-44",
        "name": "Thermal Probe Sensor 100K",
        "currentStock": 68,
        "lowThreshold": 15,
        "reorderPoint": 35,
        "supplier": "Sens-Tech Global",
        "leadTimeDays": 3,
    },
]


class StrictHTTPServer(HTTPServer):
    # Disable SO_REUSEADDR to ensure strict port conflict detection during bind
    allow_reuse_address = False


def load_thresholds(config_path):
    if config_path and os.path.exists(config_path):
        with open(config_path, "r", encoding="utf-8") as fh:
            return json.load(fh)
    return [dict(item) for item in DEFAULT_THRESHOLDS]


def make_handler(state, logger):
    class InventoryHandler(BaseHTTPRequestHandler):
        def _send_json(self, status_code, payload):
            body = json.dumps(payload).encode("utf-8")
            self.send_response(status_code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, fmt, *args):
            logger.info("HTTP %s - %s", self.address_string(), fmt % args)

        def do_GET(self):
            if self.path == "/health":
                self._send_json(
                    200,
                    {
                        "status": "healthy",
                        "service": "inventory-manager",
                        "pid": os.getpid(),
                        "timestamp": datetime.now(timezone.utc).isoformat(),
                    },
                )
                return

            if self.path == "/api/inventory/thresholds":
                alerts = []
                for item in state["items"]:
                    if item["currentStock"] <= item["lowThreshold"]:
                        severity = "CRITICAL_LOW"
                    elif item["currentStock"] <= item["reorderPoint"]:
                        severity = "REORDER_NEEDED"
                    else:
                        severity = "HEALTHY"
                    alerts.append({**item, "status": severity})

                self._send_json(
                    200,
                    {
                        "success": True,
                        "itemCount": len(alerts),
                        "replenishmentQueueCount": len(state["orders"]),
                        "data": alerts,
                    },
                )
                return

            self._send_json(404, {"success": False, "error": "Route not found"})

        def do_POST(self):
            if self.path != "/api/inventory/replenish":
                self._send_json(404, {"success": False, "error": "Route not found"})
                return

            # Enforce Bearer token authentication from environment (never hardcoded)
            expected_token = os.environ.get("INVENTORY_API_TOKEN", "")
            auth_header = self.headers.get("Authorization", "")
            if not expected_token or not auth_header.startswith("Bearer "):
                self._send_json(401, {"success": False, "error": "Unauthorized: Bearer token required"})
                return
            provided_token = auth_header[len("Bearer "):].strip()
            if not hmac.compare_digest(provided_token, expected_token):
                self._send_json(401, {"success": False, "error": "Unauthorized: Invalid API token"})
                return

            content_len = int(self.headers.get("Content-Length", "0"))
            raw_body = self.rfile.read(content_len) if content_len > 0 else b"{}"
            try:
                body = json.loads(raw_body.decode("utf-8"))
            except json.JSONDecodeError:
                self._send_json(400, {"success": False, "error": "Invalid JSON body"})
                return

            sku = body.get("sku")
            quantity = body.get("quantity")
            if not isinstance(sku, str) or not re.fullmatch(r"[A-Z0-9-]{3,24}", sku):
                self._send_json(400, {"success": False, "error": "Invalid SKU format"})
                return
            item = next((i for i in state["items"] if i["sku"] == sku), None)
            if not item:
                self._send_json(404, {"success": False, "error": f"Unknown SKU: {sku}"})
                return
            if isinstance(quantity, bool) or not isinstance(quantity, int) or quantity < 1 or quantity > 10000:
                self._send_json(400, {"success": False, "error": "quantity must be an integer between 1 and 10000"})
                return

            order = {
                "orderId": f"PO-{len(state['orders']) + 1001}",
                "sku": sku,
                "supplier": item["supplier"],
                "quantity": quantity,
                "leadTimeDays": item["leadTimeDays"],
                "createdAt": datetime.now(timezone.utc).isoformat(),
            }
            state["orders"].append(order)
            logger.info(
                "REPLENISHMENT_PO_CREATED orderId=%s sku=%s qty=%d supplier=%s",
                order["orderId"],
                sku,
                quantity,
                item["supplier"],
            )
            self._send_json(201, {"success": True, "data": order})

    return InventoryHandler


def setup_logger(log_file):
    logger = logging.getLogger("inventory_manager")
    logger.setLevel(logging.INFO)
    logger.handlers.clear()

    formatter = logging.Formatter("%(asctime)s [%(levelname)s] %(message)s")

    stream_handler = logging.StreamHandler(sys.stdout)
    stream_handler.setFormatter(formatter)
    logger.addHandler(stream_handler)

    if log_file:
        os.makedirs(os.path.dirname(log_file), exist_ok=True)
        file_handler = logging.FileHandler(log_file, encoding="utf-8")
        file_handler.setFormatter(formatter)
        logger.addHandler(file_handler)

    return logger


def main():
    parser = argparse.ArgumentParser(description="Inventory Manager HTTP Service")
    parser.add_argument("--host", default=os.environ.get("INVENTORY_HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.environ.get("INVENTORY_PORT", "8085")))
    parser.add_argument("--log-file", default=os.environ.get("INVENTORY_LOG_FILE", ""))
    parser.add_argument("--config", default=os.environ.get("INVENTORY_CONFIG", ""))
    args = parser.parse_args()

    logger = setup_logger(args.log_file)
    items = load_thresholds(args.config)
    state = {"items": items, "orders": []}

    for item in items:
        if item["currentStock"] <= item["lowThreshold"]:
            logger.warning(
                "STOCK_THRESHOLD_BREACH sku=%s stock=%d lowThreshold=%d supplier=%s",
                item["sku"],
                item["currentStock"],
                item["lowThreshold"],
                item["supplier"],
            )

    try:
        server = StrictHTTPServer((args.host, args.port), make_handler(state, logger))
    except OSError as exc:
        logger.error(
            "BIND_FAILED host=%s port=%d errno=%s message=%s",
            args.host,
            args.port,
            exc.errno,
            exc.strerror or str(exc),
        )
        sys.exit(1)

    def handle_sigterm(_signum, _frame):
        logger.info("SHUTDOWN signal received, closing inventory service on port %d", args.port)
        sys.exit(0)

    signal.signal(signal.SIGTERM, handle_sigterm)
    logger.info("INVENTORY_SERVICE_STARTED pid=%d listening=%s:%d", os.getpid(), args.host, args.port)

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
