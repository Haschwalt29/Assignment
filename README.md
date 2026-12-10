# Fleet Maintenance Tracker: System Design Fundamentals

A component-level system design for the **Fleet Maintenance Tracker** (`src/fleetApp.js`, `docker-compose.yml`), covering **vehicle health** (`OPTIMAL`, `SERVICE_DUE`, `CRITICAL_ALERT`), **service due dates**, and **maintenance records**.

---

## 1. Component-Level Architecture

```mermaid
flowchart TD
    Client["Fleet Dispatcher / Mechanic UI"] --> LB["API Gateway / Load Balancer"]
    LB --> API["Fleet API Service (Stateless Node/Express)"]

    API -->|Read-through 30s TTL| Cache["Redis Cache (CRITICAL_ALERT Dashboard)"]
    API -->|ACID Writes & Queries| DBPrimary[("PostgreSQL Primary (vehicles, service_records)")]
    API -.->|Async Enqueue| Queue["Notification & Report Queue"]
    Queue --> Worker["Reminder Worker (Service Due Alerts)"]

    DBPrimary -->|Streaming Replication| DBReplica[("PostgreSQL Read Replica")]
    API -->|Heavy Read Offload| DBReplica
```

---

## 2. Component Choices & Justifications

- **API (`src/fleetApp.js`)**: Stateless Express REST API exposing `/api/fleet/vehicles`, `/api/fleet/records`, `/api/fleet/vehicles/:id/records`, and `/api/health`. Statelessness allows horizontal scaling behind a load balancer.
- **Database (PostgreSQL)**: Chosen for **ACID transactions**—logging a service record (`POST /api/fleet/records`) must atomically insert into `service_records` and update `vehicles.health_status` and `vehicles.next_service_due_date` so vehicle health never drifts from maintenance history.
- **Cache (Redis — Justified)**: Fleet dispatchers poll `GET /api/fleet/vehicles?status=CRITICAL_ALERT` frequently. Caching this filtered view with a 30s TTL (and invalidating on `POST /api/fleet/records`) cuts repetitive DB scans.
- **Queue (Async Worker — Justified)**: Sending batch overdue-service reminders (SMS/email) or generating compliance PDFs is slow and failure-prone; offloading to a queue keeps `POST /api/fleet/records` latency low.
- **Bottleneck**: Concurrent end-of-shift service check-ins (`POST /api/fleet/records`) contending on `vehicles` row locks and index updates, alongside high-frequency dashboard polling.
- **Failure Boundary**:
  - **Core vs. Non-Core**: If Redis or the notification queue is down, `POST /api/fleet/records` still commits to PostgreSQL (degrading gracefully without losing maintenance records).
  - **DB Boundary**: If PostgreSQL or the persistent volume is unreachable, `/api/health` returns `503 degraded`, signaling the load balancer to stop routing traffic to that instance.
- **One Scaling Option**: Add **stateless API replicas** behind the load balancer + a **PostgreSQL Read Replica** to serve `GET /api/fleet/vehicles` dashboard reads while reserving the primary for writes.

---

## 3. Assumptions

1. **Read-Heavy Workload**: Dispatcher dashboard reads (`GET /api/fleet/vehicles`) outnumber mechanic write operations (`POST /api/fleet/records`) by ~10:1, justifying caching and read replicas.
2. **Eventual Consistency Tolerance**: A 1–2 second replication lag or 30s cache TTL on dashboard lists is acceptable; individual vehicle record writes require strong consistency on the primary DB.
3. **Single-Region Fleet**: All depots operate within one primary region, avoiding multi-master write conflicts.

---

## 4. Failure Case & How It Was Tested

### Failure Case: Database Dependency Outage (`503 degraded`)
- **Scenario**: PostgreSQL becomes unreachable while `fleet-app` is running.
- **Behavior**: `GET /api/health` detects `dependencies.database.connected: false` and responds with HTTP `503` (`status: "degraded"`), isolating the failure at the health-check boundary so orchestrators/load balancers halt traffic routing.

### Verification (`npm run test:fleet`)
```powershell
npm run test:fleet
```

```text
> assignment-app@1.0.0 test:fleet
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
