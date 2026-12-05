const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createFleetApp } = require('../src/fleetApp');

let server;
let baseUrl;
let tempDir;
let cache;
let sourceReads;
let getSourceReads;

function createMemoryCache() {
  const entries = new Map();
  const calls = { get: 0, set: 0, del: 0 };

  return {
    calls,
    entries,
    async get(key) {
      calls.get += 1;
      return entries.has(key) ? entries.get(key).value : null;
    },
    async set(key, value, options) {
      calls.set += 1;
      entries.set(key, { value, ttl: options.EX });
    },
    async del(key) {
      calls.del += 1;
      return entries.delete(key) ? 1 : 0;
    }
  };
}

async function postJson(url, body) {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
}

before(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-cache-test-'));
  cache = createMemoryCache();
  sourceReads = 0;
  getSourceReads = () => sourceReads;
  let fleet;

  fleet = createFleetApp({
    cache,
    dataDir: tempDir,
    mockDbHealthy: true,
    loadVehicles: () => {
      sourceReads += 1;
      return fleet.getState().vehicles;
    }
  });

  server = fleet.app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('caches the full vehicle list and applies status filters from the cached value', async () => {
  const firstResponse = await fetch(`${baseUrl}/api/fleet/vehicles`);
  const firstBody = await firstResponse.json();
  const filteredResponse = await fetch(`${baseUrl}/api/fleet/vehicles?status=critical_alert`);
  const filteredBody = await filteredResponse.json();
  assert.equal(firstResponse.status, 200);
  assert.equal(firstBody.count, 3);
  assert.equal(filteredBody.count, 1);
  assert.equal(filteredBody.data[0].id, 'veh-003');
  assert.equal(getSourceReads(), 1);
  assert.equal(cache.calls.get, 2);
  assert.equal(cache.calls.set, 1);
  assert.deepEqual(cache.entries.get('fleet:vehicles:v1').ttl, 60);
  console.log('  Calls over 2 reads: uncached source=2; cached source=1, Redis GET=2, SET=1.');
});

test('vehicle creation and service updates invalidate the shared vehicle-list key', async () => {
  const vehicleResponse = await postJson(`${baseUrl}/api/fleet/vehicles`, {
    id: 'veh-cache-new',
    vin: 'CACHE-VEHICLE-001',
    model: 'Cache Test Van',
    year: 2025,
    currentOdometerKm: 100,
    nextServiceDueDate: '2027-01-01'
  });
  assert.equal(vehicleResponse.status, 201);
  assert.equal(cache.entries.has('fleet:vehicles:v1'), false);

  const afterCreate = await fetch(`${baseUrl}/api/fleet/vehicles`);
  assert.equal((await afterCreate.json()).count, 4);
  assert.equal(getSourceReads(), 2);

  const recordResponse = await postJson(`${baseUrl}/api/fleet/records`, {
    vehicleId: 'veh-cache-new',
    serviceType: 'Scheduled inspection',
    technicianName: 'Test Technician',
    odometerKm: 120,
    serviceDate: '2026-12-05',
    newHealthStatus: 'SERVICE_DUE',
    nextServiceDueDate: '2027-06-01'
  });
  assert.equal(recordResponse.status, 201);
  assert.equal(cache.entries.has('fleet:vehicles:v1'), false);

  const afterService = await fetch(`${baseUrl}/api/fleet/vehicles?status=SERVICE_DUE`);
  const body = await afterService.json();
  assert.ok(body.data.some((vehicle) => vehicle.id === 'veh-cache-new'));
  assert.equal(getSourceReads(), 3);
  assert.equal(cache.calls.del, 2);
});

test('Redis read and write failures fall back to source data without failing the API', async () => {
  const errors = [];
  const failingCache = {
    async get() {
      throw new Error('Redis unavailable');
    },
    async set() {
      throw new Error('Redis unavailable');
    },
    async del() {
      throw new Error('Redis unavailable');
    }
  };
  const fallbackApp = createFleetApp({
    cache: failingCache,
    dataDir: path.join(tempDir, 'fallback'),
    mockDbHealthy: true,
    logger: { warn: (message) => errors.push(message) }
  });
  const fallbackServer = fallbackApp.app.listen(0, '127.0.0.1');
  await new Promise((resolve) => fallbackServer.once('listening', resolve));

  try {
    const response = await fetch(`http://127.0.0.1:${fallbackServer.address().port}/api/fleet/vehicles`);
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.count, 3);
    assert.equal(errors.length, 2);
    assert.match(errors[0], /Cache read failed/);
    assert.match(errors[1], /Cache write failed/);

    const updateResponse = await postJson(`http://127.0.0.1:${fallbackServer.address().port}/api/fleet/records`, {
      vehicleId: 'veh-001',
      serviceType: 'Redis outage verification',
      technicianName: 'Test Technician',
      odometerKm: 80000,
      serviceDate: '2026-12-05'
    });
    assert.equal(updateResponse.status, 201);
    assert.equal(errors.length, 3);
    assert.match(errors[2], /Invalidation failed/);
  } finally {
    await new Promise((resolve, reject) => {
      fallbackServer.close((error) => error ? reject(error) : resolve());
    });
  }
});
