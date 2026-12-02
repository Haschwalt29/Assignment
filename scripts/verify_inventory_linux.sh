#!/usr/bin/env bash
set -u

# Linux Troubleshooting Walkthrough for Inventory Manager
# Context: Stock thresholds & supplier replenishment service unable to bind to port 8085

WORK_DIR="/tmp/inventory-manager"
LOG_FILE="${WORK_DIR}/inventory.log"
CONFIG_FILE="${WORK_DIR}/thresholds.json"
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${INVENTORY_PORT:-8085}"

cleanup() {
  if [ -n "${CONFLICT_PID:-}" ] && kill -0 "$CONFLICT_PID" 2>/dev/null; then
    kill "$CONFLICT_PID" 2>/dev/null || true
  fi
  if [ -n "${SERVICE_PID:-}" ] && kill -0 "$SERVICE_PID" 2>/dev/null; then
    kill "$SERVICE_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT

rm -rf "$WORK_DIR"
mkdir -p "$WORK_DIR"
chmod 0750 "$WORK_DIR"

cat > "$CONFIG_FILE" <<'EOF'
[
  {
    "sku": "SKU-BRG-01",
    "name": "Industrial Roller Bearing",
    "currentStock": 4,
    "lowThreshold": 10,
    "reorderPoint": 25,
    "supplier": "Precision Parts Corp",
    "leadTimeDays": 4
  },
  {
    "sku": "SKU-FLT-09",
    "name": "Air Intake Pleated Filter",
    "currentStock": 14,
    "lowThreshold": 12,
    "reorderPoint": 30,
    "supplier": "Apex Clean Air Ltd",
    "leadTimeDays": 6
  }
]
EOF
chmod 0640 "$CONFIG_FILE"
touch "$LOG_FILE"
chmod 0640 "$LOG_FILE"

echo "=== STEP 1: Simulate stale supplier-sync poller holding port ${PORT} ==="
python3 -c "
import socket, time
s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
s.bind(('127.0.0.1', ${PORT}))
s.listen(5)
time.sleep(60)
" &
CONFLICT_PID=$!
sleep 0.5
echo "Started conflicting legacy supplier-sync process PID=${CONFLICT_PID} on 127.0.0.1:${PORT}"

echo ""
echo "=== STEP 2: Attempt to start Inventory Manager service on port ${PORT} (expected to fail) ==="
python3 "${REPO_DIR}/scripts/inventory_service.py" \
  --host 127.0.0.1 \
  --port "$PORT" \
  --log-file "$LOG_FILE" \
  --config "$CONFIG_FILE" || echo "Inventory service exited with status $?"

echo ""
echo "=== COMMAND 1 (Processes): ps aux | grep -E 'PID|python3|inventory' ==="
ps aux | grep -E 'PID|python3|inventory' | grep -v grep

echo ""
echo "=== COMMAND 2 (Disk): df -h / /tmp /mnt/d ==="
df -h / /tmp /mnt/d

echo ""
echo "=== COMMAND 3 (Ports): ss -tulpn | grep :${PORT} ==="
ss -tulpn | grep ":${PORT}"

echo ""
echo "=== COMMAND 4 (Permissions): ls -la ${WORK_DIR} ==="
ls -la "$WORK_DIR"

echo ""
echo "=== COMMAND 5 (Logs): tail -n 20 ${LOG_FILE} ==="
tail -n 20 "$LOG_FILE"

echo ""
echo "=== STEP 3: Remediate port conflict and restart Inventory Manager ==="
BLOCKING_PID="$(lsof -t -iTCP:${PORT} -sTCP:LISTEN | head -n 1)"
echo "Identified blocking PID via lsof: ${BLOCKING_PID}"
kill "$BLOCKING_PID"
wait "$BLOCKING_PID" 2>/dev/null || true
sleep 0.3

echo "Confirming port ${PORT} is now free:"
ss -tulpn | grep ":${PORT}" || echo "(no listener on port ${PORT})"

python3 "${REPO_DIR}/scripts/inventory_service.py" \
  --host 127.0.0.1 \
  --port "$PORT" \
  --log-file "$LOG_FILE" \
  --config "$CONFIG_FILE" &
SERVICE_PID=$!
sleep 0.6

echo ""
echo "=== STEP 4: Verify Inventory Manager listening and responding ==="
ss -tulpn | grep ":${PORT}"
curl -sS "http://127.0.0.1:${PORT}/health"
echo ""
curl -sS "http://127.0.0.1:${PORT}/api/inventory/thresholds"
echo ""
curl -sS -X POST "http://127.0.0.1:${PORT}/api/inventory/replenish" \
  -H "Content-Type: application/json" \
  -d '{"sku":"SKU-BRG-01","quantity":40}'
echo ""
echo ""
echo "=== Updated Logs after Remediation ==="
tail -n 10 "$LOG_FILE"
