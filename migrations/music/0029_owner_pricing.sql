CREATE TABLE IF NOT EXISTS owner_pricing (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  version INTEGER NOT NULL CHECK (version >= 1),
  record_json TEXT NOT NULL CHECK (json_valid(record_json)),
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS owner_market_refresh_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  asked_at TEXT,
  last_run_json TEXT CHECK (last_run_json IS NULL OR json_valid(last_run_json))
);

CREATE TABLE IF NOT EXISTS owner_market_proposals (
  id TEXT PRIMARY KEY,
  proposal_json TEXT NOT NULL CHECK (json_valid(proposal_json)),
  created_at TEXT NOT NULL
);
