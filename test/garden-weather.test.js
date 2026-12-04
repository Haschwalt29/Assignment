const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const { createGardenWeatherApp, recommendGardenTasks } = require('../src/gardenWeather');

const validForecast = {
  precipitationMmNext24h: 2,
  minTemperatureC: 8,
  maxTemperatureC: 24
};

test('rain at the 5 mm threshold suppresses unnecessary watering', () => {
  const result = recommendGardenTasks({
    ...validForecast,
    precipitationMmNext24h: 5
  });

  assert.equal(result.recommendations.find((item) => item.type === 'watering').action, 'skip');
});

test('a forecast low exactly at freezing triggers frost protection and a warning', () => {
  const result = recommendGardenTasks({
    ...validForecast,
    minTemperatureC: 0
  });

  assert.equal(
    result.recommendations.find((item) => item.type === 'frost').action,
    'protect-sensitive-plants'
  );
  assert.deepEqual(result.notifications.map((item) => item.type), ['frost']);
});

test('a forecast high exactly at 35 C triggers heat precautions and an alert', () => {
  const result = recommendGardenTasks({
    ...validForecast,
    maxTemperatureC: 35
  });

  assert.equal(
    result.recommendations.find((item) => item.type === 'heat').action,
    'water-early-and-provide-shade'
  );
  assert.deepEqual(result.notifications.map((item) => item.severity), ['alert']);
});

let server;
let baseUrl;

before(async () => {
  server = createGardenWeatherApp().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
});

test('POST /api/garden/recommendations returns forecast-based advice and notifications', async () => {
  const response = await fetch(`${baseUrl}/api/garden/recommendations`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      forecast: {
        precipitationMmNext24h: 7,
        minTemperatureC: -1,
        maxTemperatureC: 36
      }
    })
  });
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(
    body.data.recommendations.map((item) => item.type),
    ['watering', 'frost', 'heat']
  );
  assert.deepEqual(
    body.data.notifications.map((item) => item.type),
    ['frost', 'heat']
  );
});
