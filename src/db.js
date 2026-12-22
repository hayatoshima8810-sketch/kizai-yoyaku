// データベースの初期化（初回アクセス時に自動で実行されるので、手作業のSQL実行は不要）
export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS reservations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    equipment TEXT NOT NULL,
    date TEXT NOT NULL,
    start_min INTEGER NOT NULL,
    end_min INTEGER NOT NULL,
    user_id TEXT NOT NULL,
    user_name TEXT NOT NULL,
    is_pilot INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'active',
    actual_min INTEGER,
    source TEXT NOT NULL DEFAULT 'web',
    bumped_by TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  "CREATE INDEX IF NOT EXISTS idx_res_slot ON reservations (equipment, date, status)",
  "CREATE INDEX IF NOT EXISTS idx_res_user ON reservations (user_id, status, date)",
  "CREATE INDEX IF NOT EXISTS idx_res_date ON reservations (date, status)",
  `CREATE TABLE IF NOT EXISTS equipment (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    sort INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)",
];

// INITIAL_EQUIPMENT（カンマ区切り）があれば、最初の1回だけ機材として登録する
export async function ensureSchema(env) {
  const db = env.DB;
  const stmts = SCHEMA.map((s) => db.prepare(s));
  const names = String(env.INITIAL_EQUIPMENT ?? "")
    .split(/[,、，]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 20);
  names.forEach((name, i) => {
    stmts.push(
      db
        .prepare("INSERT OR IGNORE INTO equipment (id, name, sort) SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM meta WHERE key = 'seeded')")
        .bind(`e${i + 1}`, name.slice(0, 20), i + 1)
    );
  });
  stmts.push(db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('seeded', '1')"));
  await db.batch(stmts);
}

export const isMissingTable = (e) => /no such table/i.test(String(e?.message ?? e));

// テーブルが無いエラーのときだけ初期化してやり直す
export async function withSchema(env, fn) {
  try {
    return await fn();
  } catch (e) {
    if (!isMissingTable(e)) throw e;
    await ensureSchema(env);
    return await fn();
  }
}

export async function setMeta(db, key, value) {
  await db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(key, value).run();
}
