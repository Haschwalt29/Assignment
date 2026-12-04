# Weather-Aware Gardening: Test Strategy

The weather rules are isolated in `src/gardenWeather.js`; the API accepts a
forecast snapshot so tests do not depend on a live forecast provider, clock, or
notification service.

## Test setup

- Runtime: Node.js built-in `node:test` and `node:assert/strict`.
- API: Express, started on an ephemeral localhost port in the integration test.
- Run with `npm run test:garden-weather` (or `node --test test/garden-weather.test.js`).
- No additional packages, external network calls, or persistent test data are needed.

## Business-rule unit tests

Each unit test invokes the pure `recommendGardenTasks` function with a forecast
that lands exactly on a policy boundary:

| Forecast edge case | Assertion | Bug prevented |
| --- | --- | --- |
| 5 mm rain in the next 24 hours | Watering action is `skip`. | An exclusive comparison (`> 5`) could recommend watering at the threshold and waste water. |
| Overnight low is exactly 0°C | Frost protection is recommended and a frost warning is produced. | A strict `< 0` check could miss a freezing forecast and leave sensitive plants exposed. |
| Daytime high is exactly 35°C | Early watering/shade is recommended and an alert is produced. | A strict `> 35` check could miss the heat-stress threshold and omit a timely alert. |

## API integration test

The integration test sends a real HTTP `POST` to the Express route using a
forecast with rain, frost, and heat conditions. It asserts the `200` response,
all three recommendation categories, and both actionable notifications. This
catches broken JSON parsing, route wiring, and mismatches between rule output
and the API response shape.

```text
Forecast JSON -> POST /api/garden/recommendations
                        |
                        v
             Rain / frost / heat rules
                  |             |
                  v             v
          Recommendations   Notifications
```

Example request:

```http
POST /api/garden/recommendations
Content-Type: application/json

{
  "forecast": {
    "precipitationMmNext24h": 7,
    "minTemperatureC": -1,
    "maxTemperatureC": 36
  }
}
```

The response contains a `data.recommendations` array (watering, frost, and
heat) and a `data.notifications` array (frost warning and heat alert). Invalid
or incomplete forecast snapshots return `400 INVALID_FORECAST`.

## Verification

The test command and observed result are recorded in the task completion
summary; the test process binds only to `127.0.0.1` on an OS-assigned port.
