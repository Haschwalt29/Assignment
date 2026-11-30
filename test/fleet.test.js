const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');
const { createFleetApp } = require('../src/fleetApp');

process.env.NODE_ENV = 'test';

function makeRequest(server, options, body = null) {
  return new Promise((resolve, reject) => {
    const port = server.address().port;
    const reqOptions = {
      hostname: '127.0.0.1',
      port,
      path: options.path,
      method: options.method || 'GET',
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {})
      }
    };

    const req = http.request(reqOptions, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        let json;
        try {
          json = JSON.parse(data);
        } catch {
          json = data;
        }
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body: json
        });
      });
    });

    req.on('error', reject);
    if (body) {
      req.write(typeof body === 'string' ? body : JSON.stringify(body));
    }
    req.end();
  });
}

async function runFleetTests() {
  console.log('--- Fleet Maintenance Tracker: Startup, Health & Persistence Test Suite ---\n');
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-volume-test-'));
  let passed = 0;

  try {
    // 1. Startup & Healthy Check (App + DB connected + volume writable)
    const fleet = createFleetApp({ dataDir: tempDir, mockDbHealthy: true });
    const server = http.createServer(fleet.app);
    await new Promise((resolve) => server.listen(0, resolve));

    try {
      // Test 1: Healthcheck endpoint (200 OK when DB ready and volume writable)
      {
        const res = await makeRequest(server, { path: '/api/health', method: 'GET' });
        assert.strictEqual(res.statusCode, 200);
        assert.strictEqual(res.body.status, 'healthy');
        assert.strictEqual(res.body.dependencies.database.connected, true);
        assert.strictEqual(res.body.dependencies.storageVolume.writable, true);
        console.log('✔ Passed: Healthcheck reports healthy when DB and volume are ready (200 OK)');
        passed++;
      }

      // Test 2: Dependency Failure Case (DB down reports 503 degraded)
      {
        fleet.setDbHealthy(false);
        const res = await makeRequest(server, { path: '/api/health', method: 'GET' });
        assert.strictEqual(res.statusCode, 503);
        assert.strictEqual(res.body.status, 'degraded');
        assert.strictEqual(res.body.dependencies.database.connected, false);
        console.log('✔ Passed (Failure Case): Healthcheck returns 503 degraded when DB dependency fails');
        passed++;
        fleet.setDbHealthy(true); // Reset
      }

      // Test 3: Query Initial Fleet Vehicles & Due Dates
      {
        const res = await makeRequest(server, { path: '/api/fleet/vehicles', method: 'GET' });
        assert.strictEqual(res.statusCode, 200);
        assert.strictEqual(res.body.count, 3);
        const critical = res.body.data.find(v => v.id === 'veh-003');
        assert.strictEqual(critical.healthStatus, 'CRITICAL_ALERT');
        console.log('✔ Passed: Queries seeded vehicles and health statuses');
        passed++;
      }

      // Test 4: Write New Vehicle to Volume
      {
        const res = await makeRequest(server, { path: '/api/fleet/vehicles', method: 'POST' }, {
          id: 'veh-004',
          vin: '2T2HZ4AA4JC004004',
          model: 'Volvo VNL 860 Sleeper',
          year: 2024,
          currentOdometerKm: 25000,
          healthStatus: 'OPTIMAL',
          nextServiceDueDate: '2027-01-15'
        });
        assert.strictEqual(res.statusCode, 201);
        assert.strictEqual(res.body.data.id, 'veh-004');
        console.log('✔ Passed: Writes new vehicle record to volume storage');
        passed++;
      }

      // Test 5: Log Service Record & Update Vehicle Schedule
      {
        const res = await makeRequest(server, { path: '/api/fleet/records', method: 'POST' }, {
          vehicleId: 'veh-003',
          serviceType: 'Emergency Transmission Flush & Sensor Replacement',
          technicianName: 'Marcus Wright',
          odometerKm: 92150,
          serviceDate: '2026-11-29',
          newHealthStatus: 'OPTIMAL',
          nextServiceDueDate: '2027-05-15',
          notes: 'Replaced transmission solenoid. Cleared diagnostic codes.'
        });
        assert.strictEqual(res.statusCode, 201);
        assert.strictEqual(res.body.data.updatedVehicle.healthStatus, 'OPTIMAL');
        assert.strictEqual(res.body.data.updatedVehicle.nextServiceDueDate, '2027-05-15');
        console.log('✔ Passed: Service record logged, vehicle health restored to OPTIMAL');
        passed++;
      }
    } finally {
      await new Promise(resolve => server.close(resolve));
    }

    // Test 6: Persistence Verification across container restart / reboot simulation
    // Spin up an entirely NEW app instance pointing to the SAME volume directory
    {
      const restartedFleet = createFleetApp({ dataDir: tempDir, mockDbHealthy: true });
      const restartedServer = http.createServer(restartedFleet.app);
      await new Promise((resolve) => restartedServer.listen(0, resolve));

      try {
        const resVehicles = await makeRequest(restartedServer, { path: '/api/fleet/vehicles', method: 'GET' });
        assert.strictEqual(resVehicles.body.count, 4, 'Should contain 4 vehicles after simulated restart');
        const veh4 = resVehicles.body.data.find(v => v.id === 'veh-004');
        assert.ok(veh4, 'veh-004 must persist across process restart');

        const veh3 = resVehicles.body.data.find(v => v.id === 'veh-003');
        assert.strictEqual(veh3.healthStatus, 'OPTIMAL', 'Updated health status must persist');
        assert.strictEqual(veh3.nextServiceDueDate, '2027-05-15', 'Updated due date must persist');

        const resRecords = await makeRequest(restartedServer, { path: '/api/fleet/vehicles/veh-003/records', method: 'GET' });
        assert.strictEqual(resRecords.body.count, 1, 'Service history for veh-003 must persist');
        console.log('✔ Passed (Persistence): Volume data and maintenance updates survive restart');
        passed++;
      } finally {
        await new Promise(resolve => restartedServer.close(resolve));
      }
    }

    console.log(`\nAll ${passed} Fleet Maintenance test scenarios passed successfully!`);
  } finally {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {}
  }
}

runFleetTests().catch((err) => {
  console.error('Fleet test failed:', err);
  process.exit(1);
});
