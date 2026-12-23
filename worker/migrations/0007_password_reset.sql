PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS app_user_password_reset_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email_hash TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_password_reset_requests_email_time
  ON app_user_password_reset_requests(email_hash, created_at);
CREATE INDEX IF NOT EXISTS idx_password_reset_requests_ip_time
  ON app_user_password_reset_requests(ip_hash, created_at);

CREATE TABLE IF NOT EXISTS app_user_password_reset_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  consumed_nonce TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_user
  ON app_user_password_reset_tokens(user_id);
CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_expiry
  ON app_user_password_reset_tokens(expires_at);
