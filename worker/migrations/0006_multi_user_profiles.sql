PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS app_users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','LOCKED'))
);

CREATE TABLE IF NOT EXISTS app_user_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_app_user_sessions_user ON app_user_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_app_user_sessions_expiry ON app_user_sessions(expires_at);

CREATE TABLE IF NOT EXISTS app_user_preferences (
  user_id TEXT PRIMARY KEY REFERENCES app_users(id) ON DELETE CASCADE,
  risk_per_trade_pct REAL NOT NULL DEFAULT 0.5 CHECK (risk_per_trade_pct >= 0.1 AND risk_per_trade_pct <= 2.0),
  daily_drawdown_limit_pct REAL NOT NULL DEFAULT 3.0 CHECK (daily_drawdown_limit_pct >= 0.5 AND daily_drawdown_limit_pct <= 5.0),
  total_drawdown_limit_pct REAL NOT NULL DEFAULT 8.0 CHECK (total_drawdown_limit_pct >= 1.0 AND total_drawdown_limit_pct <= 10.0),
  trading_pairs_json TEXT NOT NULL DEFAULT '["XAUUSD","EURUSD","GBPUSD","USDJPY"]',
  trading_sessions_json TEXT NOT NULL DEFAULT '["LONDON","NEW_YORK"]',
  automation_mode TEXT NOT NULL DEFAULT 'MANUAL' CHECK (automation_mode IN ('MANUAL','CONFIRM','AUTO')),
  break_even_enabled INTEGER NOT NULL DEFAULT 1,
  trailing_stop_enabled INTEGER NOT NULL DEFAULT 0,
  partial_close_enabled INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS app_user_broker_accounts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  broker_name TEXT NOT NULL,
  mt5_account_login TEXT,
  server_name TEXT,
  metaapi_account_id TEXT,
  connection_status TEXT NOT NULL DEFAULT 'NOT_CONNECTED' CHECK (connection_status IN ('NOT_CONNECTED','PENDING_AUTH','CONNECTED','SYNCED','ERROR','REVOKED')),
  execution_enabled INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(user_id, provider, mt5_account_login, server_name)
);
CREATE INDEX IF NOT EXISTS idx_user_broker_accounts_user ON app_user_broker_accounts(user_id);
