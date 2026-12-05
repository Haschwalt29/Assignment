const { createFleetApp } = require('./fleetApp');
const { createClient } = require('redis');

const PORT = process.env.PORT || 3000;
const redisClient = createClient({
  url: process.env.REDIS_URL || 'redis://redis:6379',
  disableOfflineQueue: true
});

redisClient.on('error', (error) => {
  console.error(`[redis] Client error; vehicle reads will fall back to source data: ${error.message}`);
});
redisClient.connect().catch((error) => {
  console.error(`[redis] Initial connection failed; vehicle reads will fall back to source data: ${error.message}`);
});

const cache = {
  get(key) {
    if (!redisClient.isReady) throw new Error('Redis is not ready');
    return redisClient.get(key);
  },
  set(key, value, options) {
    if (!redisClient.isReady) throw new Error('Redis is not ready');
    return redisClient.set(key, value, options);
  },
  del(key) {
    if (!redisClient.isReady) throw new Error('Redis is not ready');
    return redisClient.del(key);
  }
};

const { app } = createFleetApp({ cache });

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Fleet Maintenance Tracker running on port ${PORT}`);
  console.log(`Health endpoint: http://localhost:${PORT}/api/health`);
  console.log(`Vehicles endpoint: http://localhost:${PORT}/api/fleet/vehicles`);
});
