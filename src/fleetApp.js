const express = require('express');
const fs = require('fs');
const path = require('path');

const VEHICLES_CACHE_KEY = 'fleet:vehicles:v1';
const VEHICLES_CACHE_TTL_SECONDS = 60;

function createFleetApp(options = {}) {
  const app = express();
  app.use(express.json());
  const cache = options.cache;
  const logger = options.logger || console;

  // Configuration from Environment Variables with fallbacks
  const config = {
    env: process.env.NODE_ENV || 'development',
    port: process.env.PORT || 3000,
    dbHost: process.env.DATABASE_HOST || 'localhost',
    dbPort: process.env.DATABASE_PORT || 5432,
    dbName: process.env.DATABASE_NAME || 'fleet_maintenance',
    dbUser: process.env.DATABASE_USER || 'fleet_admin',
    dataDir: options.dataDir || process.env.DATABASE_DATA_DIR || path.join(__dirname, '..', 'data')
  };

  // Ensure persistent data directory exists for records volume
  if (!fs.existsSync(config.dataDir)) {
    fs.mkdirSync(config.dataDir, { recursive: true });
  }

  const recordsFilePath = path.join(config.dataDir, 'fleet_records.json');

  // Load initial persistent records or bootstrap with default dataset
  function loadPersistedRecords() {
    if (fs.existsSync(recordsFilePath)) {
      try {
        const raw = fs.readFileSync(recordsFilePath, 'utf8');
        return JSON.parse(raw);
      } catch {
        // Fallback on parse failure
      }
    }

    const defaultRecords = {
      vehicles: [
        {
          id: 'veh-001',
          vin: '1HGCR2F83HA001001',
          model: 'Freightliner Cascadia Heavy Truck',
          year: 2023,
          currentOdometerKm: 78400,
          healthStatus: 'OPTIMAL',
          nextServiceDueDate: '2026-12-15'
        },
        {
          id: 'veh-002',
          vin: '1FTFW1ED4NFC002002',
          model: 'Ford F-150 Service Van',
          year: 2022,
          currentOdometerKm: 54200,
          healthStatus: 'SERVICE_DUE',
          nextServiceDueDate: '2026-11-25'
        },
        {
          id: 'veh-003',
          vin: '3C6UR5DL7MG003003',
          model: 'Ram 3500 Flatbed',
          year: 2021,
          currentOdometerKm: 92100,
          healthStatus: 'CRITICAL_ALERT',
          nextServiceDueDate: '2026-11-10'
        }
      ],
      serviceHistory: [
        {
          id: 'rec-101',
          vehicleId: 'veh-001',
          serviceType: 'Engine Oil & Fuel Filter Replacement',
          technicianName: 'Alex Vance',
          odometerKm: 65000,
          serviceDate: '2026-08-10',
          notes: 'Synthetic 15W-40 oil applied. Filters clear.'
        }
      ]
    };

    savePersistedRecords(defaultRecords);
    return defaultRecords;
  }

  function savePersistedRecords(data) {
    fs.writeFileSync(recordsFilePath, JSON.stringify(data, null, 2), 'utf8');
  }

  // Active state
  let state = loadPersistedRecords();
  const loadVehicles = options.loadVehicles || (() => state.vehicles);

  async function getVehicles() {
    if (!cache) return await loadVehicles();

    try {
      const cachedVehicles = await cache.get(VEHICLES_CACHE_KEY);
      if (cachedVehicles !== null) {
        const parsedVehicles = JSON.parse(cachedVehicles);
        if (Array.isArray(parsedVehicles)) return parsedVehicles;
        logger.warn('[fleet-cache] Ignoring invalid cached vehicle payload.');
      }
    } catch (error) {
      logger.warn(`[fleet-cache] Cache read failed; using source data: ${error.message}`);
    }

    const vehicles = await loadVehicles();
    try {
      await cache.set(VEHICLES_CACHE_KEY, JSON.stringify(vehicles), {
        EX: VEHICLES_CACHE_TTL_SECONDS
      });
    } catch (error) {
      logger.warn(`[fleet-cache] Cache write failed; serving source data: ${error.message}`);
    }
    return vehicles;
  }

  async function invalidateVehiclesCache() {
    if (!cache) return;
    try {
      await cache.del(VEHICLES_CACHE_KEY);
    } catch (error) {
      logger.warn(`[fleet-cache] Invalidation failed; entry expires in ${VEHICLES_CACHE_TTL_SECONDS}s: ${error.message}`);
    }
  }

  // Allow test mocking of database connectivity
  let dbHealthy = options.mockDbHealthy !== undefined ? options.mockDbHealthy : true;

  // 1. Healthcheck Route (Used by Docker Compose Healthcheck)
  app.get('/api/health', (req, res) => {
    const isDbConnected = typeof options.checkDbReady === 'function'
      ? options.checkDbReady()
      : dbHealthy;

    const isVolumeWritable = (() => {
      try {
        const testFile = path.join(config.dataDir, '.healthcheck_test');
        fs.writeFileSync(testFile, 'ok');
        fs.unlinkSync(testFile);
        return true;
      } catch {
        return false;
      }
    })();

    const isHealthy = isDbConnected && isVolumeWritable;
    const statusCode = isHealthy ? 200 : 503;

    return res.status(statusCode).json({
      status: isHealthy ? 'healthy' : 'degraded',
      timestamp: new Date().toISOString(),
      dependencies: {
        database: {
          host: config.dbHost,
          port: config.dbPort,
          name: config.dbName,
          connected: isDbConnected
        },
        storageVolume: {
          path: config.dataDir,
          writable: isVolumeWritable
        }
      }
    });
  });

  // 2. Query Fleet Vehicle Health & Service Due Dates
  app.get('/api/fleet/vehicles', async (req, res, next) => {
    try {
      const { status } = req.query;
      const vehicles = await getVehicles();
      const list = status
        ? vehicles.filter((v) => v.healthStatus.toUpperCase() === status.toUpperCase())
        : vehicles;

      res.json({
        success: true,
        count: list.length,
        data: list
      });
    } catch (error) {
      next(error);
    }
  });

  // 3. Register New Vehicle to Fleet
  app.post('/api/fleet/vehicles', async (req, res) => {
    const { id, vin, model, year, currentOdometerKm, healthStatus, nextServiceDueDate } = req.body || {};

    if (!id || !vin || !model || !year || !nextServiceDueDate) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Missing required vehicle fields: id, vin, model, year, nextServiceDueDate' }
      });
    }

    const exists = state.vehicles.some((v) => v.id === id || v.vin === vin);
    if (exists) {
      return res.status(409).json({
        success: false,
        error: { code: 'DUPLICATE_VEHICLE', message: 'Vehicle with given ID or VIN already exists.' }
      });
    }

    const newVehicle = {
      id,
      vin,
      model,
      year: Number(year),
      currentOdometerKm: Number(currentOdometerKm || 0),
      healthStatus: healthStatus || 'OPTIMAL',
      nextServiceDueDate
    };

    state.vehicles.push(newVehicle);
    savePersistedRecords(state);
    await invalidateVehiclesCache();

    res.status(201).json({
      success: true,
      message: 'Vehicle registered and persisted to storage volume.',
      data: newVehicle
    });
  });

  // 4. Log Service Maintenance Record (Updates Vehicle Health & Due Date)
  app.post('/api/fleet/records', async (req, res) => {
    const { vehicleId, serviceType, technicianName, odometerKm, serviceDate, notes, nextServiceDueDate, newHealthStatus } = req.body || {};

    if (!vehicleId || !serviceType || !technicianName || !odometerKm || !serviceDate) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Missing required service record fields: vehicleId, serviceType, technicianName, odometerKm, serviceDate' }
      });
    }

    const vehicle = state.vehicles.find((v) => v.id === vehicleId);
    if (!vehicle) {
      return res.status(404).json({
        success: false,
        error: { code: 'VEHICLE_NOT_FOUND', message: `Vehicle '${vehicleId}' not registered in fleet.` }
      });
    }

    const newRecord = {
      id: `rec-${Date.now()}`,
      vehicleId,
      serviceType,
      technicianName,
      odometerKm: Number(odometerKm),
      serviceDate,
      notes: notes || 'Routine maintenance performed.',
      createdAt: new Date().toISOString()
    };

    // Update vehicle metrics
    vehicle.currentOdometerKm = Math.max(vehicle.currentOdometerKm, Number(odometerKm));
    if (newHealthStatus) vehicle.healthStatus = newHealthStatus;
    if (nextServiceDueDate) vehicle.nextServiceDueDate = nextServiceDueDate;

    state.serviceHistory.push(newRecord);
    savePersistedRecords(state);
    await invalidateVehiclesCache();

    res.status(201).json({
      success: true,
      message: 'Service record logged and vehicle schedule updated.',
      data: {
        record: newRecord,
        updatedVehicle: vehicle
      }
    });
  });

  // Query Specific Vehicle History
  app.get('/api/fleet/vehicles/:id/records', (req, res) => {
    const { id } = req.params;
    const records = state.serviceHistory.filter((r) => r.vehicleId === id);

    res.json({
      success: true,
      vehicleId: id,
      count: records.length,
      data: records
    });
  });

  return {
    app,
    config,
    getState: () => state,
    reloadState: () => { state = loadPersistedRecords(); return state; },
    setDbHealthy: (h) => { dbHealthy = h; }
  };
}

module.exports = { createFleetApp };
