# Inventory Manager: Security Review & Threat Model

A focused security review, threat model, and hardening implementation for the **Inventory Manager** (`scripts/inventory_service.py`), which manages **stock thresholds** and **supplier replenishment purchase orders**.

---

## 1. Threat Model (5 Assets, 3 Threats & Mitigations)

### 5 Assets
1. **Supplier Replenishment Order Queue (`POST /api/inventory/replenish`)**: Financial commitment to external suppliers (`Precision Parts Corp`, `Apex Clean Air Ltd`).
2. **Stock Thresholds & Inventory Counts (`thresholds.json` / `GET /api/inventory/thresholds`)**: Triggers `CRITICAL_LOW` and `REORDER_NEEDED` alerts.
3. **Supplier Metadata (Names, Lead Times, Unit Costs)**: Commercial vendor relationships and supply-chain timing.
4. **Service Authentication Secret (`INVENTORY_API_TOKEN`)**: Grants authority to dispatch replenishment purchase orders.
5. **Operational & Audit Logs (`inventory.log`)**: Records threshold breaches, bind failures, and PO creation (`PO-1001`).

### 3 Threats & Mitigations
| Threat | Impact | Mitigation |
|---|---|---|
| **1. Broken Access Control (Unauthorized PO Dispatch)** | Any unauthenticated caller can trigger `POST /api/inventory/replenish`, creating fraudulent supplier orders or exhausting budget. | Require `Authorization: Bearer <token>` on `POST /api/inventory/replenish`, verified via `hmac.compare_digest` against `os.environ["INVENTORY_API_TOKEN"]` (`401` if missing/invalid). |
| **2. Injection & Unbounded Input Abuse** | Malformed `sku` strings or boolean/oversized `quantity` values (`True`, `-5`, `999999`) corrupt logs, bypass type checks (`isinstance(True, int)` is `True` in Python), or cause inflated POs. | Enforce strict regex `^[A-Z0-9-]{3,24}$` on `sku`, explicitly reject `bool`, and bound `quantity` to `1..10000` (`400 Bad Request`). |
| **3. Secrets & Sensitive-Data Exposure** | Hardcoding API tokens in source control or leaking stack traces/tokens in logs compromises supplier ordering. | Read `INVENTORY_API_TOKEN` exclusively from environment variables (never committed); return sanitized JSON errors without stack traces. |

---

## 2. Security Review Findings & Fix Implemented

- **Injection**: `sku` is now validated against `[A-Z0-9-]{3,24}` and `quantity` rejects booleans and out-of-range integers (`1..10000`).
- **Broken Access Control (Fixed)**: `POST /api/inventory/replenish` previously had no authentication. Added constant-time Bearer token verification (`hmac.compare_digest`) in [`scripts/inventory_service.py`](./scripts/inventory_service.py).
- **Sensitive-Data Exposure**: Error responses return generic messages (`Unauthorized`, `Invalid SKU format`) without internal paths or stack traces.
- **Secrets Handling**: `INVENTORY_API_TOKEN` is injected via environment variables; no secrets are committed.

---

## 3. Verification & Test Output

Run in WSL2 Ubuntu:
```bash
python3 test/test_inventory_security.py
```

### Observed Output
```text
test_authorized_replenish_succeeds (__main__.TestInventorySecurity.test_authorized_replenish_succeeds) ... ok
test_invalid_token_blocked (__main__.TestInventorySecurity.test_invalid_token_blocked) ... ok
test_malformed_sku_and_boolean_quantity_rejected (__main__.TestInventorySecurity.test_malformed_sku_and_boolean_quantity_rejected) ... ok
test_unauthenticated_replenish_blocked (__main__.TestInventorySecurity.test_unauthenticated_replenish_blocked) ... ok

----------------------------------------------------------------------
Ran 4 tests in 0.247s

OK
```

---

## 4. Trade-off Note

- **Shared Environment Bearer Token (`INVENTORY_API_TOKEN`) vs. Per-User JWT/RBAC**:
  - **Choice Made**: Used a constant-time shared Bearer token from `INVENTORY_API_TOKEN` for machine-to-machine replenishment calls.
  - **Trade-off**: Zero external dependencies and simple rotation via environment/secret manager, but lacks per-operator audit attribution (`who` triggered the PO) and granular roles (`viewer` vs. `purchasing_manager`), which would require JWTs or mTLS in a multi-user warehouse deployment.
