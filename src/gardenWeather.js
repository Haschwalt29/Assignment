const express = require('express');

const RAIN_SKIP_WATERING_MM = 5;
const FROST_THRESHOLD_C = 0;
const HEAT_STRESS_THRESHOLD_C = 35;

function recommendGardenTasks(forecast) {
  const recommendations = [];
  const notifications = [];

  if (forecast.precipitationMmNext24h >= RAIN_SKIP_WATERING_MM) {
    recommendations.push({
      type: 'watering',
      action: 'skip',
      reason: 'At least 5 mm of rain is forecast within 24 hours.'
    });
  } else {
    recommendations.push({
      type: 'watering',
      action: 'check-soil',
      reason: 'Less than 5 mm of rain is forecast; water only if the soil is dry.'
    });
  }

  if (forecast.minTemperatureC <= FROST_THRESHOLD_C) {
    recommendations.push({
      type: 'frost',
      action: 'protect-sensitive-plants',
      reason: 'The overnight low is at or below 0°C.'
    });
    notifications.push({
      type: 'frost',
      severity: 'warning',
      message: 'Protect frost-sensitive plants before the temperature drops to 0°C.'
    });
  }

  if (forecast.maxTemperatureC >= HEAT_STRESS_THRESHOLD_C) {
    recommendations.push({
      type: 'heat',
      action: 'water-early-and-provide-shade',
      reason: 'The daytime high is at or above 35°C.'
    });
    notifications.push({
      type: 'heat',
      severity: 'alert',
      message: 'Heat stress is likely; water early and provide shade.'
    });
  }

  return { recommendations, notifications };
}

function isValidForecast(forecast) {
  return forecast !== null &&
    typeof forecast === 'object' &&
    !Array.isArray(forecast) &&
    Number.isFinite(forecast.precipitationMmNext24h) &&
    forecast.precipitationMmNext24h >= 0 &&
    Number.isFinite(forecast.minTemperatureC) &&
    Number.isFinite(forecast.maxTemperatureC);
}

function createGardenWeatherApp() {
  const app = express();
  app.use(express.json());

  app.post('/api/garden/recommendations', (req, res) => {
    const forecast = req.body && req.body.forecast;
    if (!isValidForecast(forecast)) {
      return res.status(400).json({
        error: {
          code: 'INVALID_FORECAST',
          message: 'forecast must include finite minTemperatureC, maxTemperatureC, and non-negative precipitationMmNext24h values.'
        }
      });
    }

    res.json({ data: recommendGardenTasks(forecast) });
  });

  return app;
}

module.exports = { createGardenWeatherApp, recommendGardenTasks };
