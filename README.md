# Inventory Manager: Linux Troubleshooting (WSL2 Ubuntu)

A Linux/WSL2 operational troubleshooting workflow for an **Inventory Manager** service (`scripts/inventory_service.py`) that monitors **stock thresholds** (`CRITICAL_LOW`, `REORDER_NEEDED`, `HEALTHY`) and dispatches **supplier replenishment orders**, diagnosing and resolving a simulated port-binding failure (`Errno 98: Address already in use`) on port `8085`.

---

## 1. The 5 Linux Inspection Commands Used

Executed inside **WSL2 Ubuntu** (`Linux 6.6.87.2-microsoft-standard-WSL2`):

| Area | Command Used | Purpose in Inventory Manager Context |
|---|---|---|
| **1. Processes** | `ps aux \| grep -E 'PID\|python3\|inventory'` | Inspect active Python processes, PIDs, user ownership (`user1`), and command lines to locate stale supplier-sync or inventory workers. |
| **2. Disk** | `df -h / /tmp /mnt/d` | Confirm root (`/`), `/tmp` log storage (`2%` used, `941G` free), and workspace mount (`/mnt/d`) are not exhausted (`ENOSPC`), ruling out disk-full startup or log-write failures. |
| **3. Ports** | `ss -tulpn \| grep :8085` | Identify the exact TCP listener socket and owning PID (`users:(("python3",pid=394,fd=3))`) occupying `127.0.0.1:8085`. |
| **4. Permissions** | `ls -la /tmp/inventory-manager` | Verify POSIX permissions on `/tmp/inventory-manager` (`drwxr-x---` / `0750`), `thresholds.json` (`-rw-r-----` / `0640`), and `inventory.log` (`-rw-r-----` / `0640`) so the service user can read threshold configs and append logs without world-writable exposure. |
| **5. Logs** | `tail -n 20 /tmp/inventory-manager/inventory.log` | Inspect startup alerts (`STOCK_THRESHOLD_BREACH`) and the exact socket bind error (`BIND_FAILED host=127.0.0.1 port=8085 errno=98 message=Address already in use`), then verify healthy recovery after remediation. |

---

## 2. Port-Binding Troubleshooting Walkthrough

1. **Incident Simulation**:
   - A stale legacy supplier-sync poller process (`PID 394`) holds TCP `127.0.0.1:8085`.
   - Starting `scripts/inventory_service.py` on port `8085` (with `allow_reuse_address = False`) logs the stock threshold breach for `SKU-BRG-01`, fails to bind, logs `BIND_FAILED ... errno=98 message=Address already in use`, and exits with code `1`.
2. **Diagnosis via Linux Shell**:
   - `ps aux` shows the rogue `python3` socket process (`PID 394`).
   - `df -h` confirms ample disk space (`941G` free on `/tmp`).
   - `ls -la /tmp/inventory-manager` confirms `user1` owns `thresholds.json` and `inventory.log` with `0640` permissions (ruling out `EACCES`).
   - `ss -tulpn | grep :8085` and `tail -n 20 /tmp/inventory-manager/inventory.log` pinpoint port `8085` contention by `PID 394`.
3. **Remediation & Verification**:
   - Terminate the blocking process (`kill 394`), verify port `8085` is clear with `ss -tulpn`, restart `scripts/inventory_service.py` (`PID 416`), and confirm `/health`, `/api/inventory/thresholds`, and `POST /api/inventory/replenish` (`PO-1001` for 40 units from `Precision Parts Corp`) return `200`/`201`.

---

## 3. Observed Test & Script Outputs (WSL2 Ubuntu)

### A. Full Linux Troubleshooting Script (`bash scripts/verify_inventory_linux.sh`)

```text
=== STEP 1: Simulate stale supplier-sync poller holding port 8085 ===
Started conflicting legacy supplier-sync process PID=394 on 127.0.0.1:8085

=== STEP 2: Attempt to start Inventory Manager service on port 8085 (expected to fail) ===
2026-12-02 05:19:13,882 [WARNING] STOCK_THRESHOLD_BREACH sku=SKU-BRG-01 stock=4 lowThreshold=10 supplier=Precision Parts Corp
2026-12-02 05:19:13,882 [ERROR] BIND_FAILED host=127.0.0.1 port=8085 errno=98 message=Address already in use
Inventory service exited with status 1

=== COMMAND 1 (Processes): ps aux | grep -E 'PID|python3|inventory' ===
USER         PID %CPU %MEM    VSZ   RSS TTY      STAT START   TIME COMMAND
root         189  3.5  0.2 107024 22144 ?        Ssl  05:19   0:00 /usr/bin/python3 /usr/share/unattended-upgrades/unattended-upgrade-shutdown --wait-for-signal
user1        291  0.6  0.0   4752  3328 pts/0    Ss+  05:19   0:00 bash scripts/verify_inventory_linux.sh
user1        394  1.6  0.1  15540 10880 pts/0    S+   05:19   0:00 python3 -c  import socket, time s = socket.socket(socket.AF_INET, socket.SOCK_STREAM) s.bind(('127.0.0.1', 8085)) s.listen(5) time.sleep(60) 

=== COMMAND 2 (Disk): df -h / /tmp /mnt/d ===
Filesystem      Size  Used Avail Use% Mounted on
/dev/sdd       1007G   15G  941G   2% /
/dev/sdd       1007G   15G  941G   2% /
D:\             455G  386G   70G  85% /mnt/d

=== COMMAND 3 (Ports): ss -tulpn | grep :8085 ===
tcp   LISTEN 0      5           127.0.0.1:8085      0.0.0.0:*    users:(("python3",pid=394,fd=3))

=== COMMAND 4 (Permissions): ls -la /tmp/inventory-manager ===
total 16
drwxr-x---  2 user1 user1 4096 Dec  2 05:19 .
drwxrwxrwt 10 root  root  4096 Dec  2 05:19 ..
-rw-r-----  1 user1 user1  235 Dec  2 05:19 inventory.log
-rw-r-----  1 user1 user1  418 Dec  2 05:19 thresholds.json

=== COMMAND 5 (Logs): tail -n 20 /tmp/inventory-manager/inventory.log ===
2026-12-02 05:19:13,882 [WARNING] STOCK_THRESHOLD_BREACH sku=SKU-BRG-01 stock=4 lowThreshold=10 supplier=Precision Parts Corp
2026-12-02 05:19:13,882 [ERROR] BIND_FAILED host=127.0.0.1 port=8085 errno=98 message=Address already in use

=== STEP 3: Remediate port conflict and restart Inventory Manager ===
Identified blocking PID via lsof: 394
Confirming port 8085 is now free:
(no listener on port 8085)
2026-12-02 05:19:14,342 [WARNING] STOCK_THRESHOLD_BREACH sku=SKU-BRG-01 stock=4 lowThreshold=10 supplier=Precision Parts Corp
2026-12-02 05:19:14,345 [INFO] INVENTORY_SERVICE_STARTED pid=416 listening=127.0.0.1:8085

=== STEP 4: Verify Inventory Manager listening and responding ===
tcp   LISTEN 0      5           127.0.0.1:8085      0.0.0.0:*    users:(("python3",pid=416,fd=4))
{"status": "healthy", "service": "inventory-manager", "pid": 416, "timestamp": "2026-12-02T05:19:14.869519+00:00"}
{"success": true, "itemCount": 2, "replenishmentQueueCount": 0, "data": [...]}
{"success": true, "data": {"orderId": "PO-1001", "sku": "SKU-BRG-01", "supplier": "Precision Parts Corp", "quantity": 40, "leadTimeDays": 4, "createdAt": "2026-12-02T05:19:14.880640+00:00"}}
```

### B. Automated Unit Test (`python3 test/test_inventory_service.py`)

```text
test_port_bind_failure_then_recovery (__main__.TestInventoryServiceLinuxTroubleshooting.test_port_bind_failure_then_recovery) ... ok

----------------------------------------------------------------------
Ran 1 test in 0.384s

OK
```

---

## 4. Trade-off Note

- **Strict Port Binding (`allow_reuse_address = False`) & Terminating Conflicting PID vs. Ephemeral Port Fallback**:
  - **Choice Made**: Configured `StrictHTTPServer` with `allow_reuse_address = False` on the fixed port `8085` and remediated by identifying and terminating the stale blocking process (`kill <PID>`).
  - **Trade-off**: Failing fast on `EADDRINUSE` guarantees downstream supplier-replenishment cron jobs and health probes always reach the expected port (`8085`) and never silently talk to a stale process or orphan port. The trade-off is that rapid restarts during `TIME_WAIT` or an unmanaged conflict cause brief downtime until the stale PID is cleared or `SO_REUSEADDR` is enabled; in production, managing the service under `systemd` (`Restart=on-failure`) or changing `INVENTORY_PORT` via environment config avoids manual intervention.
