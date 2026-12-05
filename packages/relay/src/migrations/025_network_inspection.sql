ALTER TABLE team_settings ADD COLUMN network_inspection_enabled INTEGER NOT NULL DEFAULT 0
  CHECK (network_inspection_enabled IN (0, 1));
