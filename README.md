# Library Lending System: CI Pipeline (GitHub Actions)

A Continuous Integration (CI) pipeline for the **Library Lending System** Express API (`src/app.js`, `src/server.js`), covering **book availability checks**, **hold reservations**, and **overdue reminder batches**.

---

## 1. Workflow Overview

Defined in [`.github/workflows/library-lending-ci.yml`](./.github/workflows/library-lending-ci.yml):

- **Triggers**:
  - `push` to `main` and `feature/library-lending-*` branches
  - `pull_request` targeting `main`
  - `workflow_dispatch` with an optional `simulate_failing_test` boolean input to trigger the intentional failing-test regression demo on demand
- **Pipeline Steps (`lint-and-test` job on `ubuntu-latest`)**:
  1. `actions/checkout@v4` — checks out repository code
  2. `actions/setup-node@v4` — provisions Node.js 22 with `npm` dependency caching
  3. `npm ci` — performs a clean, deterministic install from `package-lock.json`
  4. `npm run lint` — runs ESLint (`eslint.config.mjs`) across library source, test, and demo files
  5. `npm run test:library` — executes all 12 Library Lending integration assertions (`test/test.js`)
  6. `npm run demo:library` — exercises valid and invalid availability, hold, and overdue reminder requests (`test/demo.js`)
  7. `npm run test:library:fail` *(only when `simulate_failing_test == true`)* — runs the regression scenario (`test/library-failing-scenario.js`) to demonstrate CI failure blocking

---

## 2. Setup & Local Commands

Requirements: Node.js `18+` (CI uses Node.js `22`).

```powershell
# Clean install matching CI
npm ci

# Run ESLint code quality and syntax checks
npm run lint

# Run Library Lending integration tests (12 assertions)
npm run test:library

# Run valid & invalid request demonstration
npm run demo:library

# Run the intentional failing-test scenario (exits with code 1)
npm run test:library:fail
```

---

## 3. Design Decisions

1. **Deterministic Installs with `npm ci`**:
   - Uses `npm ci` instead of `npm install` so CI strictly honors `package-lock.json` and fails if lockfile and `package.json` drift out of sync.
2. **Scoped ESLint Flat Config (`eslint.config.mjs`)**:
   - Enforces `no-unused-vars` (allowing Express 4-argument error middleware `next`), `no-undef`, `no-var`, `prefer-const`, `eqeqeq`, `semi`, `no-unreachable`, and `no-constant-condition` on the Library Lending modules (`src/app.js`, `src/server.js`, `test/*.js`).
3. **Fail-Fast Ordering (`lint` before `test`)**:
   - Linting runs before integration tests so syntax mistakes, undefined references, or style violations fail in seconds without spinning up test HTTP servers.
4. **Non-Destructive Regression Demonstration (`workflow_dispatch` + `test:library:fail`)**:
   - Keeps the default branch build green while providing an executable regression script (`test/library-failing-scenario.js`) that can be run locally or triggered manually in GitHub Actions to prove failure blocking.

---

## 4. Failing-Test Scenario & How the Pipeline Blocks Bad Changes

### Scenario: Duplicate Hold Regression (`POST /holds`)
In the Library Lending System, a patron is only allowed one active hold per book; duplicate attempts must return `409 HOLD_ALREADY_EXISTS`.

In [`test/library-failing-scenario.js`](./test/library-failing-scenario.js), `createRegressedLibraryApp()` simulates a developer accidentally removing the duplicate-hold check so `POST /holds` returns `201 Created` instead of `409 Conflict`:

```text
> npm run test:library:fail

--- CI Failing-Test Scenario: Library Lending Regression Check ---

Checking duplicate hold conflict enforcement on POST /holds...

✖ CI TEST FAILURE DETECTED (Pipeline Blocked):
  Expected HTTP 409 HOLD_ALREADY_EXISTS when patron-777 places a duplicate hold on book-102, but received HTTP 201

201 !== 409
```

### How CI Blocks Bad Changes
1. **Non-Zero Exit Code**: When `npm run lint` finds a lint violation or `npm run test:library` fails an assertion (e.g., broken availability calculation, missing `409` duplicate-hold guard, or bypassed `daysOverdueMin` validation), the process exits with code `1`.
2. **Failed GitHub Check Status**: GitHub Actions immediately halts subsequent steps in the `lint-and-test` job and marks the commit / Pull Request check status as **Failed (`✖`)**.
3. **Branch Protection Gate**: With a GitHub branch protection rule on `main` requiring the `Install, Lint & Test Library Lending API` status check to pass before merging, GitHub disables the **Merge pull request** button until the regression is fixed and a passing commit is pushed.
