const http = require('http');
const assert = require('assert');
const express = require('express');

process.env.NODE_ENV = 'test';

/**
 * Failing-Test Scenario for Library Lending System CI Demonstration.
 *
 * Simulates a regression in POST /holds where a developer accidentally
 * removed the duplicate-hold conflict check (returning 201 Created instead
 * of 409 HOLD_ALREADY_EXISTS) and bypassed daysOverdueMin validation in
 * POST /reminders/overdue.
 *
 * Running this script exits with code 1, demonstrating how the CI pipeline
 * catches business-rule regressions and blocks a bad PR from merging.
 */
function createRegressedLibraryApp() {
  const app = express();
  app.use(express.json());

  const holds = [
    { id: 'hold-1', bookId: 'book-102', patronId: 'patron-777', priority: 1, pickupLocation: 'Main Desk' }
  ];

  // BUG INTRODUCED: Duplicate hold check removed; allows same patron to reserve the same book twice
  app.post('/holds', (req, res) => {
    const { bookId, patronId, pickupLocation } = req.body || {};
    const newHold = {
      id: `hold-${holds.length + 1}`,
      bookId,
      patronId,
      priority: holds.length + 1,
      pickupLocation
    };
    holds.push(newHold);
    res.status(201).json({ success: true, data: newHold });
  });

  // BUG INTRODUCED: Missing validation on daysOverdueMin (accepts negative values)
  app.post('/reminders/overdue', (req, res) => {
    res.status(200).json({ success: true, data: { dispatchedCount: 0 } });
  });

  return app;
}

function makeRequest(server, path, method, body) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: server.address().port,
        path,
        method,
        headers: { 'Content-Type': 'application/json' }
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => { data += chunk; });
        res.on('end', () => {
          resolve({ statusCode: res.statusCode, body: JSON.parse(data) });
        });
      }
    );
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

async function runFailingScenario() {
  const app = createRegressedLibraryApp();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));

  console.log('--- CI Failing-Test Scenario: Library Lending Regression Check ---\n');

  try {
    console.log('Checking duplicate hold conflict enforcement on POST /holds...');
    const res = await makeRequest(server, '/holds', 'POST', {
      bookId: 'book-102',
      patronId: 'patron-777',
      pickupLocation: 'Main Desk'
    });

    // This assertion MUST fail against the regressed app (201 !== 409), exiting with code 1
    assert.strictEqual(
      res.statusCode,
      409,
      `Expected HTTP 409 HOLD_ALREADY_EXISTS when patron-777 places a duplicate hold on book-102, but received HTTP ${res.statusCode}`
    );
  } finally {
    server.close();
  }
}

runFailingScenario().catch((err) => {
  console.error('\n✖ CI TEST FAILURE DETECTED (Pipeline Blocked):');
  console.error(`  ${err.message}`);
  process.exit(1);
});
