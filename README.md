# Recipe Planning App: WebSockets & Realtime Grocery List Sync

A dependency-free **RFC 6455 WebSocket** realtime synchronization service (`src/recipeRealtime.js`) for the **Recipe Planning App**, enabling live collaboration on **ingredient substitutions** and **grocery lists** (`/ws/grocery-lists/:listId`).

---

## 1. Event Names & Payloads

| Event | Direction | Payload |
|---|---|---|
| `grocery.snapshot` | Server -> Client (on connect/reconnect) | `{ event, listId, version, items, missedEvents }` |
| `grocery.substitution_applied` | Client -> Server -> Room Broadcast | `{ event, eventId, listId?, baseVersion, originalIngredient, substituteIngredient, quantity, actorId?, timestamp? }` |
| `grocery.ack` | Server -> Sender | `{ event, eventId, listId, version, duplicate }` |
| `grocery.error` | Server -> Sender | `{ event, code, message, currentVersion? }` |

---

## 2. Authorization, Reconnect & Stale/Duplicate Handling

1. **Authorization (HTTP `Upgrade` Handshake)**:
   - Extracts JWT from `Authorization: Bearer <token>` (or `?token=<jwt>`).
   - Verifies signature and expiry via `verifyJwt()` (`401 Unauthorized` if missing/invalid/expired).
   - Enforces ownership or `chef` role (`user.id === list.ownerId || user.role === 'chef'`), rejecting cross-account subscribers with `403 Forbidden` before completing the `101 Switching Protocols` handshake.

2. **Reconnect Behavior**:
   - Clients reconnect with exponential backoff + jitter and pass `?lastVersion=<n>` on the WebSocket URL.
   - The server responds with `grocery.snapshot` containing the current `version`, `items`, and `missedEvents` (`eventLog.filter(e => e.version > lastVersion)`).

3. **Duplicate & Stale Event Handling**:
   - **Duplicate Events (`eventId` idempotency)**: Each list tracks `processedEventIds`. Re-sending an already-processed `eventId` after a brief disconnect does not duplicate the grocery item; the server replies with `grocery.ack` (`duplicate: true`).
   - **Stale Events (`baseVersion` optimistic concurrency)**: If a client submits `baseVersion !== list.version`, the server rejects the mutation with `grocery.error` (`code: "STALE_VERSION"`, `currentVersion`) so the client reconciles before retrying.

---

## 3. Compact Implementation Note & Edge Case

- **Implementation**: Built directly on Node.js `http` + `crypto` (`encodeWsFrame` / `decodeWsFrames` in [`src/recipeRealtime.js`](./src/recipeRealtime.js)) with zero external WebSocket dependencies.
- **Edge Cases Demonstrated**:
  1. **Duplicate `eventId` Retry**: Re-sending `evt-1001` returns `grocery.ack` with `duplicate: true` and keeps `version: 2`.
  2. **Stale `baseVersion` Conflict**: Sending `evt-1002` with `baseVersion: 1` when `list.version` is `2` returns `grocery.error` (`STALE_VERSION`, `currentVersion: 2`).

---

## 4. Verification (`npm run test:realtime`)

```powershell
npm run test:realtime
```

```text
> assignment-app@1.0.0 test:realtime
> node test/recipe-realtime.test.js

--- Recipe Planning App: WebSockets & Realtime Events Test Suite ---

✔ Passed: Unauthenticated WebSocket upgrade rejected (401)
✔ Passed: Non-owner WebSocket upgrade rejected (403 Forbidden)
✔ Passed: Authorized substitution broadcasts in real time to connected subscribers
✔ Passed (Edge Case): Duplicate eventId handled idempotently (duplicate: true)
✔ Passed (Edge Case): Stale baseVersion rejected with STALE_VERSION
✔ Passed: Reconnect with ?lastVersion=1 replays missed substitution events

All 6 WebSocket & realtime event tests passed successfully!
```
