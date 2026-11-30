# Fleet Maintenance Tracker: Docker Compose & Dependency Readiness

A multi-container Docker Compose architecture tailored for a **Fleet Maintenance Tracking System** monitoring vehicle health (`OPTIMAL`, `SERVICE_DUE`, `CRITICAL_ALERT`), upcoming service due dates, and persistent service history records.

---

## 1. Architecture & Service Topology

```mermaid
graph TD
    subgraph Host ["Docker Engine Host"]
        User["Client / Maintenance Operator"] -->|HTTP :3000| AppService["fleet-app (Node.js 22 Alpine API)"]
        
        subgraph InternalNetwork ["fleet_internal_net (Bridge)"]
            AppService -->|PostgreSQL :5432| DBService["fleet-db (PostgreSQL 16 Alpine)"]
        end

        subgraph NamedVolumes ["Docker Named Volumes"]
            fleet_db_data[("fleet_db_data (/var/lib/postgresql/data)")]
            fleet_app_records[("fleet_app_records (/data/fleet)")]
        end

        DBService --- fleet_db_data
        AppService --- fleet_app_records
    end
```

---

## 2. Docker Compose Configuration Highlights

The orchestration is defined in [`docker-compose.yml`](./docker-compose.yml):

1. **Environment Variables**:
   - Centralized configuration via [`.env`](./.env) and [`.env.example`](./.env.example).
   - Configures ports, database credentials (`POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`), app environment (`NODE_ENV`), and data directory paths.
   - Compose uses parameter interpolation with fallbacks (e.g. `${DATABASE_PORT:-5432}`).

2. **Named Volumes (Data Persistence)**:
   - `fleet_db_data`: Mounted to `/var/lib/postgresql/data` ensuring SQL tables, indexes, and vehicle catalogs survive container teardown (`docker compose down`) and restarts.
   - `fleet_app_records`: Mounted to `/data/fleet` ensuring application maintenance logs, JSON snapshots, and audit files persist independently of container lifecycles.

3. **Health Checks**:
   - **Database (`db`)**: Uses `pg_isready -U ${DATABASE_USER} -d ${DATABASE_NAME}` every 5 seconds.
   - **Application (`app`)**: Uses `wget -qO- http://localhost:3000/api/health || exit 1` every 10 seconds.

4. **Dependency Readiness (`depends_on.condition`)**:
   - Rather than starting blindly when the `db` container starts, `app` specifies:
     ```yaml
     depends_on:
       db:
         condition: service_healthy
     ```
   - Prevents connection drops, initial race conditions, or unhandled socket errors during database schema provisioning.

5. **Isolated Bridge Network**:
   - `fleet_internal_net` isolates database traffic from external interfaces.

---

## 3. Endpoints & Fleet Context

| Method | Endpoint | Description | Health / Persistence Role |
|---|---|---|---|
| `GET` | `/api/health` | Container & dependency readiness probe | Validates DB connection and storage volume writability. Returns 200 (healthy) or 503 (degraded). |
| `GET` | `/api/fleet/vehicles` | Lists fleet vehicles, odometer readings, and service due dates | Supports status filtering (e.g. `?status=CRITICAL_ALERT`). |
| `POST` | `/api/fleet/vehicles` | Registers a new vehicle into the fleet | Persisted directly to the named volume. |
| `POST` | `/api/fleet/records` | Logs service records and updates vehicle health/schedule | Recovers vehicle status from `CRITICAL_ALERT` to `OPTIMAL`. |
| `GET` | `/api/fleet/vehicles/:id/records` | Retrieves service history for a specific vehicle | Audits all past maintenance performed. |

---

## 4. Documented Assumptions

1. **Database Readiness**: We assume PostgreSQL takes between 2 to 8 seconds to initialize its default tables from `/docker-entrypoint-initdb.d/01-init.sql`. The `condition: service_healthy` readiness condition guarantees the app does not attempt queries before the database engine is ready to accept connections.
2. **Persistence Guarantee**: We assume Docker named volumes (`fleet_db_data`, `fleet_app_records`) are managed by the local Docker host driver. Data persists across `docker compose restart`, `docker compose down`, and image rebuilds, unless explicitly removed via `docker compose down -v`.
3. **Internal vs. External Access**: The database port 5432 is exposed for debugging/monitoring, but within the Compose mesh, the app communicates with `db:5432` over the private bridge network `fleet_internal_net`.

---

## 5. One Failure Case (Database Dependency Outage)

### Scenario: Database Service Outage / Startup Delay
- **Failure Condition**: If PostgreSQL fails to start (e.g., corrupted data volume, incorrect password credentials, or network interruption), the database health check fails.
- **Dependency Readiness Behavior**:
  - Docker Compose detects `db` is `unhealthy` or `starting` and blocks the `app` container from starting, preventing cascading crashes.
- **Degraded Probe Response (`503 Service Unavailable`)**:
  - If the database drops while the application is already running, the `/api/health` probe detects the severed connection and returns `503 Degraded`:
    ```json
    {
      "status": "degraded",
      "timestamp": "2026-11-30T06:00:00.000Z",
      "dependencies": {
        "database": {
          "host": "db",
          "port": "5432",
          "name": "fleet_maintenance",
          "connected": false
        },
        "storageVolume": {
          "path": "/data/fleet",
          "writable": true
        }
      }
    }
    ```
- **How Tested**: Verified in test case #2 (`fleet.test.js`), asserting that severed database connectivity transitions the status from 200 OK to 503 Service Unavailable.

---

## 6. How We Tested the Result

### A. Docker Compose Configuration Validation
Validated syntax, variable interpolation, health check schemas, and volume bindings using:
```powershell
docker-compose config
```
*Result: Validated valid Compose V2 configuration without errors.*

### B. Automated Startup, Health, and Persistence Test Suite
Run the automated test suite with:
```powershell
npm test
```

### Verified Test Output
```text
> assignment-app@1.0.0 test
> node test/fleet.test.js

--- Fleet Maintenance Tracker: Startup, Health & Persistence Test Suite ---

✔ Passed: Healthcheck reports healthy when DB and volume are ready (200 OK)
✔ Passed (Failure Case): Healthcheck returns 503 degraded when DB dependency fails
✔ Passed: Queries seeded vehicles and health statuses
✔ Passed: Writes new vehicle record to volume storage
✔ Passed: Service record logged, vehicle health restored to OPTIMAL
✔ Passed (Persistence): Volume data and maintenance updates survive restart

All 6 Fleet Maintenance test scenarios passed successfully!
```

---

## 7. Setup & Running with Docker

### Step 1: Copy environment file
```powershell
cp .env.example .env
```

### Step 2: Build and start the multi-container stack
```powershell
docker-compose up --build -d
```

### Step 3: Check container status and health
```powershell
docker-compose ps
```

### Step 4: Verify persistence across container teardown
```powershell
# Stop and remove containers (preserving volumes)
docker-compose down

# Restart the stack
docker-compose up -d

# Verify registered vehicles and service records survived restart
curl http://localhost:3000/api/fleet/vehicles
```
