-- Reference only: these tables are created automatically by the backend on first use.
CREATE TABLE IF NOT EXISTS products (id INTEGER PRIMARY KEY AUTOINCREMENT, sku TEXT NOT NULL UNIQUE, name TEXT NOT NULL, points INTEGER NOT NULL CHECK (points > 0), active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS coupons (id INTEGER PRIMARY KEY AUTOINCREMENT, code_hash TEXT NOT NULL UNIQUE, code_hint TEXT NOT NULL, product_id INTEGER NOT NULL, points INTEGER NOT NULL, batch TEXT, status TEXT NOT NULL DEFAULT 'unused' CHECK (status IN ('unused','used','void')), used_by TEXT, used_at INTEGER, claim_id TEXT, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_coupons_claim ON coupons(claim_id);
CREATE TABLE IF NOT EXISTS points_ledger (id INTEGER PRIMARY KEY AUTOINCREMENT, dealer_id TEXT NOT NULL, points INTEGER NOT NULL, type TEXT NOT NULL CHECK (type IN ('scan','redeem','refund','adjust')), ref TEXT, note TEXT, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_ledger_dealer ON points_ledger(dealer_id, created_at);
CREATE TABLE IF NOT EXISTS redemptions (id TEXT PRIMARY KEY, dealer_id TEXT NOT NULL, type TEXT NOT NULL CHECK (type IN ('cash','bill_adjustment','gift_card')), points INTEGER NOT NULL, amount_inr REAL NOT NULL, note TEXT, status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')), admin_note TEXT, created_at INTEGER NOT NULL, processed_at INTEGER);
CREATE TABLE IF NOT EXISTS milestones (id INTEGER PRIMARY KEY AUTOINCREMENT, points INTEGER NOT NULL UNIQUE, title TEXT NOT NULL, description TEXT);
CREATE TABLE IF NOT EXISTS achievements (dealer_id TEXT NOT NULL, milestone_id INTEGER NOT NULL, unlocked_at INTEGER NOT NULL, PRIMARY KEY (dealer_id, milestone_id));
CREATE TABLE IF NOT EXISTS scan_limits (dealer_id TEXT PRIMARY KEY, fails INTEGER NOT NULL, window_start INTEGER NOT NULL, locked_until INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS app_meta (k TEXT PRIMARY KEY, v TEXT);
