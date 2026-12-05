# Redis Cache for Fleet Vehicle Health

## Design and assumptions

`GET /api/fleet/vehicles` is read-heavy and returns the vehicle health status,
odometer, and next service date used by fleet operators. The current Fleet
example keeps the source records in process memory and persists mutations to a
JSON file; the cache wraps that source read. It does not imply that the
PostgreSQL container is currently the route's data source.

- **Cache key:** `fleet:vehicles:v1`, containing the complete vehicle array.
  Status filtering stays in the API, so every query shares the same entry.
  Increment the key version when the serialized vehicle shape changes.
- **TTL:** 60 seconds. Redis is configured as a bounded, evictable cache
  (`64mb`, `allkeys-lru`), not durable application storage.
- **Invalidation:** Successful vehicle registration and service-record updates
  delete the shared vehicle-list key after persisting the changed state. The
  next read repopulates it. If invalidation fails, the warning is logged and
  the old value can remain until its 60-second expiration.
- **Cache miss:** Read the current source, return the result, and attempt to
  populate Redis with the TTL. Filtering is performed after this step.
- **Redis failure:** Reads and writes are best effort. The API logs cache
  errors and serves the source data; Redis is deliberately not a Compose
  startup dependency. If the cache is unavailable during an update, the
  mutation still succeeds and any previously cached value expires within the
  TTL.

## Call-count comparison

The test uses a memory-backed Redis substitute and counts source reads to make
the behavior repeatable without a Redis daemon. Across two list requests:

| Strategy | Source reads | Cache operations |
| --- | ---: | --- |
| No cache | 2 | 0 |
| Redis read-through | 1 | 2 GET + 1 SET |

This cuts source reads by 50% for the two-request sample. For 100 reads to an
unchanged list in one TTL window, it is approximately 100 source reads without
cache versus 1 source read and 100 Redis GETs with cache (about 99% fewer source
reads). This is an operation-count estimate, not a latency benchmark; Redis
adds a network round trip to each cache hit.

## Failure case and testing

The integration test simulates Redis being unavailable for both `GET` and
`SET`. It verifies that `GET /api/fleet/vehicles` still returns HTTP 200 with
the source vehicle list and that cache errors are logged. Other tests verify
the 60-second TTL, filtered responses using the shared key, and invalidation
after both supported vehicle mutations.

Run:

```powershell
npm run test:fleet-cache
npm test
```

In Docker Compose, the API points at `redis://redis:6379`; Redis is isolated on
the Fleet network and is not published to the host.
