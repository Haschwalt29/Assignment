-- Fleet Maintenance Database Schema Initialization
CREATE TABLE IF NOT EXISTS vehicles (
    id VARCHAR(50) PRIMARY KEY,
    vin VARCHAR(50) UNIQUE NOT NULL,
    model VARCHAR(100) NOT NULL,
    year INT NOT NULL,
    current_odometer_km INT NOT NULL,
    health_status VARCHAR(20) NOT NULL CHECK (health_status IN ('OPTIMAL', 'SERVICE_DUE', 'CRITICAL_ALERT')),
    next_service_due_date DATE NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS service_records (
    id VARCHAR(50) PRIMARY KEY,
    vehicle_id VARCHAR(50) REFERENCES vehicles(id) ON DELETE CASCADE,
    service_type VARCHAR(100) NOT NULL,
    technician_name VARCHAR(100) NOT NULL,
    odometer_km INT NOT NULL,
    service_date DATE NOT NULL,
    notes TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Seed Initial Fleet Data
INSERT INTO vehicles (id, vin, model, year, current_odometer_km, health_status, next_service_due_date)
VALUES 
    ('veh-001', '1HGCR2F83HA001001', 'Freightliner Cascadia Heavy Truck', 2023, 78400, 'OPTIMAL', '2026-12-15'),
    ('veh-002', '1FTFW1ED4NFC002002', 'Ford F-150 Service Van', 2022, 54200, 'SERVICE_DUE', '2026-11-25'),
    ('veh-003', '3C6UR5DL7MG003003', 'Ram 3500 Flatbed', 2021, 92100, 'CRITICAL_ALERT', '2026-11-10')
ON CONFLICT (id) DO NOTHING;

INSERT INTO service_records (id, vehicle_id, service_type, technician_name, odometer_km, service_date, notes)
VALUES
    ('rec-101', 'veh-001', 'Engine Oil & Fuel Filter Replacement', 'Alex Vance', 65000, '2026-08-10', 'Synthetic 15W-40 oil applied. Filters clear.'),
    ('rec-102', 'veh-002', 'Brake Pad & Rotor Inspection', 'Dana Scully', 48000, '2026-06-20', 'Front pads at 6mm, rear pads at 7mm.')
ON CONFLICT (id) DO NOTHING;
