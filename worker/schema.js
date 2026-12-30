// D1 schema is applied lazily on first use so that a fresh deployment works
// without a separate migration step.
export const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS admins (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    username TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    salt TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    admin_id INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    user_agent TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at)`,
  `CREATE TABLE IF NOT EXISTS accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account TEXT NOT NULL,
    account_norm TEXT NOT NULL UNIQUE,
    password_enc TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    schedule_type TEXT NOT NULL CHECK (schedule_type IN ('cron', 'interval')),
    cron_expression TEXT,
    timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
    interval_value INTEGER,
    interval_unit TEXT CHECK (interval_unit IN ('minutes', 'hours', 'days')),
    next_run_at INTEGER,
    last_run_at INTEGER,
    last_status TEXT,
    last_message TEXT,
    last_duration_ms INTEGER,
    last_redeemable_score REAL,
    last_balance_credits REAL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_accounts_due ON accounts(enabled, next_run_at)`,
  `CREATE TABLE IF NOT EXISTS login_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id INTEGER,
    account TEXT NOT NULL,
    trigger_type TEXT NOT NULL CHECK (trigger_type IN ('scheduled', 'manual')),
    status TEXT NOT NULL CHECK (status IN ('success', 'failed')),
    message TEXT NOT NULL,
    error_code TEXT,
    http_status INTEGER,
    duration_ms INTEGER NOT NULL,
    started_at INTEGER NOT NULL,
    finished_at INTEGER NOT NULL,
    target_user TEXT,
    redeemable_score REAL,
    balance_credits REAL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_logs_started ON login_logs(started_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_logs_account ON login_logs(account_id, started_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_logs_status ON login_logs(status, started_at DESC)`,
  `CREATE TABLE IF NOT EXISTS scheduler_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    last_tick_at INTEGER,
    last_due_count INTEGER NOT NULL DEFAULT 0,
    last_run_count INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    updated_at INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS scheduler_locks (
    name TEXT PRIMARY KEY,
    owner TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS auth_attempts (
    key TEXT PRIMARY KEY,
    failures INTEGER NOT NULL,
    first_at INTEGER NOT NULL,
    locked_until INTEGER
  )`,
];

const ready = new WeakMap();

// Columns added after the first release. Existing databases are upgraded in
// place on the first request after deployment; fresh databases already have
// them from CREATE TABLE and the ALTER is skipped.
const COLUMN_MIGRATIONS = {
  accounts: [
    ['last_redeemable_score', 'REAL'],
    ['last_balance_credits', 'REAL'],
  ],
  login_logs: [
    ['redeemable_score', 'REAL'],
    ['balance_credits', 'REAL'],
  ],
};

async function ensureColumns(env) {
  for (const [table, columns] of Object.entries(COLUMN_MIGRATIONS)) {
    const { results } = await env.DB.prepare(`PRAGMA table_info(${table})`).all();
    const existing = new Set((results || []).map((row) => row.name));
    for (const [column, type] of columns) {
      if (existing.has(column)) continue;
      try {
        await env.DB.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`).run();
      } catch (err) {
        // Another isolate may have added the column concurrently.
        if (!/duplicate column/i.test(String(err?.message || ''))) throw err;
      }
    }
  }
}

export async function ensureSchema(env) {
  if (!env.DB) throw new Error('D1 binding "DB" is not configured');
  let pending = ready.get(env.DB);
  if (!pending) {
    pending = (async () => {
      await env.DB.batch(SCHEMA_STATEMENTS.map((sql) => env.DB.prepare(sql)));
      await ensureColumns(env);
      // The target login is email-based and case-sensitive: it stores the
      // account in lowercase, so normalize existing rows once on startup.
      await env.DB.prepare(
        'UPDATE accounts SET account = lower(account) WHERE account != lower(account)',
      ).run();
    })().catch((err) => {
      ready.delete(env.DB);
      throw err;
    });
    ready.set(env.DB, pending);
  }
  await pending;
}
