const { createFleetApp } = require('./fleetApp');

const PORT = process.env.PORT || 3000;
const { app } = createFleetApp();

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Fleet Maintenance Tracker running on port ${PORT}`);
  console.log(`Health endpoint: http://localhost:${PORT}/api/health`);
  console.log(`Vehicles endpoint: http://localhost:${PORT}/api/fleet/vehicles`);
});
