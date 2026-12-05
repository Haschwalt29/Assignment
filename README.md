# Recipe Planning App: Networking & HTTP Debugging

An end-to-end networking and HTTP debugging investigation for the **Recipe Planning App** (`src/recipeApp.js`), tracing browser-to-server traffic for **ingredient substitutions** (`GET /api/substitutions`, `POST /api/grocery-lists/:listId/substitute`) and **grocery list reads** (`GET /api/grocery-lists/:listId`).

---

## 1. Request Path: Browser to Server

When a user on the recipe planner frontend (`http://localhost:5173` or `https://planner.homecook.local`) replaces `"heavy cream"` with `"coconut cream"` in grocery list `list-101` (`POST /api/grocery-lists/list-101/substitute`):

1. **DNS Resolution**:
   - The browser checks its internal DNS cache, OS resolver cache (`/etc/hosts` / Windows DNS client), and recursive DNS servers for the API hostname (`A` IPv4 / `AAAA` IPv6 records).
   - Locally, `dns.promises.lookup('localhost')` resolved to `::1` (IPv6) in `7.58ms`.
2. **TCP & TLS Handshake**:
   - **TCP**: Browser opens a TCP connection to `<resolved-ip>:<port>` via the 3-way handshake (`SYN` -> `SYN-ACK` -> `ACK`). If no process is listening, the kernel immediately replies `RST` (`ECONNREFUSED`).
   - **TLS (Production HTTPS)**: Over port `443`, the client sends `ClientHello` (SNI hostname + TLS 1.3 cipher suites), verifies the server certificate chain against the OS/browser CA trust store (SAN match + validity window), and completes ECDHE key exchange before any HTTP bytes or JWT `Authorization` headers traverse the wire.
3. **CORS Preflight (`OPTIONS`)**:
   - Because the request sends `Authorization: Bearer <jwt>` and `Content-Type: application/json` from a different origin (`http://localhost:5173` -> API port), it is **not** a CORS simple request.
   - The browser first sends `OPTIONS /api/grocery-lists/list-101/substitute` with `Origin`, `Access-Control-Request-Method: POST`, and `Access-Control-Request-Headers: authorization, content-type`.
4. **HTTP Request, Routing & Status Codes**:
   - Once preflight succeeds (`204 No Content`), the browser sends the `POST` payload.
   - Express routes the request through CORS middleware -> `express.json()` -> `authenticateToken` -> `requireListOwnershipOrChef` -> handler, returning:
     - `204 No Content`: Valid CORS preflight approved
     - `200 OK`: Successful login or grocery list / substitution catalog lookup
     - `201 Created`: Ingredient substitution persisted to the grocery list
     - `400 Bad Request`: Missing `originalIngredient` or `substituteIngredient`
     - `401 Unauthorized`: Missing, malformed, or expired Bearer JWT
     - `403 Forbidden`: Cross-user grocery list access (IDOR) or disallowed CORS origin/header
     - `404 Not Found`: Unknown `listId`
     - `500 Internal Server Error`: Unhandled exception caught by centralized error middleware

---

## 2. Reproduced Network / API Failure & Diagnosis

### Failure Case: Missing CORS Middleware on Express 5 (`OPTIONS 200` without CORS Headers)
- **Symptom in Browser**: Clicking *"Substitute Ingredient"* on the frontend fails in the browser network tab (`CORS error`) even though server access logs show HTTP `200` for `OPTIONS /api/grocery-lists/list-101/substitute`.
- **Reproduced Output** (`npm run debug:recipe` with `corsEnabled: false`):
  ```text
  [3. API/CORS Failure Reproduction] Sending preflight OPTIONS on 127.0.0.1:53884 (CORS disabled)...
    HTTP Status: 200 (6.89ms), Allow: POST
    Access-Control-Allow-Origin: <MISSING>
    Access-Control-Allow-Headers: <MISSING>
    Diagnosis: Express auto-responded 200 (Allow: POST) without CORS headers; browser aborts subsequent POST with CORS error.
  ```
- **Root-Cause Diagnosis**: Because a `POST` route exists at `/api/grocery-lists/:listId/substitute`, Express 5's router automatically handles `OPTIONS` with `200 OK` and `Allow: POST`. Without explicit CORS middleware, `Access-Control-Allow-Origin` and `Access-Control-Allow-Headers` (`Authorization`, `Content-Type`) are omitted, so the browser blocks the actual `POST` before sending the JWT.
- **Secondary Transport Failure Tested**: Connecting to an unbound port reproduces kernel-level TCP `ECONNREFUSED` (`SYN` -> `RST`), verified in both `recipe_http_debug.js` and `recipe-networking.test.js`.

---

## 3. Compact Implementation Note & Edge Case

### Implementation (`src/recipeApp.js`)
- Added allowlist-based CORS middleware in `createRecipeApp()` permitting `http://localhost:5173` and `https://planner.homecook.local` with methods `GET, POST, OPTIONS` and headers `Content-Type, Authorization, X-Request-Id`.
- Always emits `Vary: Origin` so intermediate caches/CDNs never serve one origin's `Access-Control-Allow-Origin` header to another origin.
- Added `GET /api/substitutions` (supporting `?ingredient=` filtering) for frontend substitution lookup.

### Edge Case Demonstrated: Untrusted Origin & Disallowed Preflight Header
- **Untrusted Origin (`Origin: https://evil-scraper.example`)**:
  - Preflight `OPTIONS` returns `403 CORS_ORIGIN_NOT_ALLOWED` with no `Access-Control-Allow-Origin` header.
  - `GET /api/substitutions` omits `Access-Control-Allow-Origin` and sets `Vary: Origin`, preventing browser scripts on untrusted sites from reading substitution data.
- **Disallowed Custom Header (`Access-Control-Request-Headers: authorization, x-debug-bypass`)**:
  - Even from an allowlisted origin, requesting an unapproved header returns `403 CORS_HEADER_NOT_ALLOWED`.

---

## 4. Verification & Test Commands

```powershell
# Run Recipe Auth tests (11 assertions)
npm run test:recipe

# Run Networking & HTTP Debugging tests (7 assertions)
npm run test:networking

# Run live DNS / TCP / CORS debugging trace
npm run debug:recipe
```

### Observed Output (`npm run test:networking`)
```text
> assignment-app@1.0.0 test:networking
> node test/recipe-networking.test.js

--- Recipe Planning App: Networking & HTTP Debugging Test Suite ---

✔ Passed: DNS lookup resolves localhost -> ::1
✔ Passed (Failure Reproduction): Closed port triggers ECONNREFUSED during TCP handshake
✔ Passed (Failure Reproduction): Missing CORS middleware returns 200 Allow: POST without Access-Control-Allow-Origin (browser blocks POST)
✔ Passed: Preflight OPTIONS returns 204 with Access-Control-Allow-Origin and Vary: Origin
✔ Passed: End-to-end authenticated substitution and catalog filter succeed with CORS headers
✔ Passed (Edge Case): Untrusted origin blocked on preflight (403) and omitted from Allow-Origin
✔ Passed (Edge Case): Disallowed custom preflight header rejected with 403 CORS_HEADER_NOT_ALLOWED

All 7 networking & HTTP debugging tests passed successfully!
```

## Fleet Redis Vehicle Cache

The Fleet vehicle-list cache key, 60-second TTL, write invalidation, Redis
failure behavior, and measured call-count comparison are documented in
[FLEET_REDIS_CACHE.md](./FLEET_REDIS_CACHE.md). Run cache coverage with
`npm run test:fleet-cache`.
