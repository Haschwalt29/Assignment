# Weather-Aware Gardening Tool: Safe File Upload & Storage

A secure file upload and storage flow (`src/gardenUploadApp.js`) for a **Weather-Aware Gardening Tool**, allowing gardeners to attach **soil and leaf diagnostic photos** to garden plots (`plot-tomato-north`) for forecast-based frost/blight recommendations.

---

## 1. Upload & Storage Flow Diagram

```mermaid
flowchart TD
    Client["Gardener App (POST /api/garden/plots/:plotId/photos)"] --> Auth["1. Access Check (x-gardener-id == plot.ownerId)"]
    Auth -->|Missing / Not Owner| Err401["401 Unauthorized / 403 Forbidden"]
    Auth -->|Authorized| Size["2. Size Limit (<= 2 MB)"]
    Size -->|> 2 MB| Err413["413 FILE_TOO_LARGE"]
    Size -->|OK| Magic["3. MIME + Magic-Byte Check (JPEG/PNG/WebP)"]
    Magic -->|Mismatch / SVG| Err415["415 INVALID_FILE_SIGNATURE"]
    Magic -->|Valid Image| Store["4. Write UUID Filename to Isolated Storage (storage/garden-uploads/)"]
    Store -->|Write Error| Cleanup["Cleanup Partial File -> 500 STORAGE_ERROR"]
    Store -->|Success| Ok201["201 Created (photoId + forecastContext)"]
```

---

## 2. Security Controls Applied

1. **Type & Size Validation**: Enforces `MAX_FILE_SIZE_BYTES = 2 MB` (`413`) and validates both `Content-Type` and **magic bytes** (`FF D8 FF` JPEG, `89 50 4E 47` PNG, `RIFF....WEBP` WebP) to block disguised SVG/HTML XSS payloads (`415`).
2. **Non-User-Controlled Filenames**: Ignores client-supplied filenames (such as `../../etc/passwd.png`) and generates `crypto.randomUUID() + ext`.
3. **Storage Separation**: Files are written to an isolated directory outside any `express.static` web root and served only through `GET /api/garden/plots/:plotId/photos/:photoId` with `Content-Disposition: attachment` and `X-Content-Type-Options: nosniff`.
4. **Access Checks**: Both upload and download require `x-gardener-id` matching `plot.ownerId` (`401` / `403`).
5. **Failure Handling**: Partial writes are unlinked on error and surfaced as structured JSON errors.

---

## 3. Verification (`npm run test:garden-upload`)

```powershell
npm run test:garden-upload
```

```text
> assignment-app@1.0.0 test:garden-upload
> node test/garden-upload.test.js

--- Weather-Aware Gardening Tool: Safe File Upload Test Suite ---

✔ Passed: Valid PNG stored with UUID filename outside web root
✔ Passed: Access check blocks non-owner (403) and serves owner with nosniff (200)
✔ Passed: Disguised SVG/HTML payload rejected by magic-byte check (415)
✔ Passed: Oversized file rejected with 413 FILE_TOO_LARGE

All 4 garden file upload tests passed successfully!
```
