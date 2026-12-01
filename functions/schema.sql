-- Run once:  wrangler d1 execute confixed-dealers --remote --file=schema.sql
CREATE TABLE IF NOT EXISTS dealers (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  dealer_id       TEXT NOT NULL UNIQUE,
  name            TEXT NOT NULL,
  phone           TEXT NOT NULL UNIQUE,
  shop_name       TEXT NOT NULL,
  address         TEXT NOT NULL,
  password_hash   TEXT NOT NULL,
  password_salt   TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending','active','rejected','suspended')),
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until    INTEGER NOT NULL DEFAULT 0,
  registration_ip TEXT,
  created_at      INTEGER NOT NULL,
  approved_at     INTEGER
);
CREATE INDEX IF NOT EXISTS idx_dealers_status ON dealers(status);
CREATE INDEX IF NOT EXISTS idx_dealers_ip ON dealers(registration_ip, created_at);

CREATE TABLE IF NOT EXISTS otps (
  challenge_id TEXT PRIMARY KEY,
  dealer_id    TEXT NOT NULL,
  otp_hash     TEXT NOT NULL,
  expires_at   INTEGER NOT NULL,
  attempts     INTEGER NOT NULL DEFAULT 0,
  used         INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_otps_dealer ON otps(dealer_id);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  dealer_id  TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
