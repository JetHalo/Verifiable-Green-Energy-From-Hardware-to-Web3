-- ===== PostgreSQL schema for the green-energy demo =====
-- The backend (server.js) creates these tables automatically on boot, so you do
-- NOT have to run this file by hand. It is provided as documentation, and so you
-- can set the database up manually if you prefer:
--     createdb solar_zk
--     psql solar_zk -f schema.sql

-- 1) Every reading uploaded by the ESP32 (one row per POST /upload).
--    Fields map to the inverter registers; `signature` is the ATECC608 P-256 signature.
CREATE TABLE IF NOT EXISTS readings (
  id          SERIAL PRIMARY KEY,
  time        TIMESTAMPTZ DEFAULT now(),
  device_id   TEXT,
  pv_voltage  REAL,        -- PV voltage   (register 0x3103 x0.1)
  pv_current  REAL,        -- PV current   (0x3104 x0.1)
  pv_power    INTEGER,     -- PV power      (0x3105)
  day_kwh     REAL,        -- today's kWh   (0x310C x0.1)
  total_kwh   REAL,        -- total kWh     (0x310D)  <- NFT amount is based on this
  signature   TEXT,        -- ATECC608 signature (hex, 64 bytes r||s)
  verified    BOOLEAN,     -- server-side signature check result
  raw         JSONB        -- full original payload (all other registers kept here)
);

-- 2) One row per mint (a batch from the last minted total to the current total).
CREATE TABLE IF NOT EXISTS nft_mints (
  id               SERIAL PRIMARY KEY,
  device_id        TEXT,
  from_kwh         INTEGER,                 -- minted from this cumulative kWh
  to_kwh           INTEGER,                 -- up to this cumulative kWh
  amount           INTEGER,                 -- kWh minted this time = to - from
  proof            JSONB,                   -- ZK proof / aggregation details
  zkverify_status  TEXT DEFAULT 'pending',
  zkverify_receipt TEXT,
  base_tx_hash     TEXT,                    -- Base transaction hash
  nft_token_id     TEXT,
  status           TEXT DEFAULT 'pending',  -- pending / minted
  created_at       TIMESTAMPTZ DEFAULT now()
);
