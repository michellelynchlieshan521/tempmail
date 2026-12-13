const baseSchema = [
  `CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    domain TEXT NOT NULL DEFAULT '',
    address TEXT NOT NULL,
    from_address TEXT NOT NULL,
    from_name TEXT NOT NULL,
    subject TEXT NOT NULL,
    code TEXT NOT NULL,
    text TEXT NOT NULL,
    html TEXT NOT NULL,
    preview TEXT NOT NULL,
    status TEXT NOT NULL,
    omitted_images INTEGER NOT NULL DEFAULT 0,
    received_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    storage_bytes INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS images (
    id TEXT PRIMARY KEY,
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    content_id TEXT NOT NULL,
    content_type TEXT NOT NULL,
    data BLOB NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS nodes (
    id TEXT PRIMARY KEY,
    url TEXT NOT NULL UNIQUE,
    api_key TEXT NOT NULL,
    domains TEXT NOT NULL DEFAULT '[]',
    last_seen_at INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL DEFAULT 0
  )`,
  // 移除旧版写入放大较高的触发器与冗余索引，改为定时清理与超量淘汰。
  "DROP TRIGGER IF EXISTS messages_capacity",
  "DROP TRIGGER IF EXISTS messages_added",
  "DROP TRIGGER IF EXISTS messages_removed",
  "DROP INDEX IF EXISTS messages_expiry",
  "DROP TABLE IF EXISTS mailbox_usage",
];

const indexSchema = [
  "CREATE INDEX IF NOT EXISTS messages_recent ON messages (received_at DESC, id DESC)",
  "CREATE INDEX IF NOT EXISTS messages_address_recent ON messages (address, received_at DESC, id DESC)",
  "CREATE INDEX IF NOT EXISTS messages_domain_recent ON messages (domain, received_at DESC, id DESC)",
  "CREATE INDEX IF NOT EXISTS images_message ON images (message_id)",
];

const initialized = new WeakMap();

async function migrate(db) {
  await db.batch(baseSchema.map((sql) => db.prepare(sql)));

  // 兼容 v1 老库：补全 messages.domain 并回填已有邮件
  const msgInfo = await db.prepare("PRAGMA table_info(messages)").all();
  if (!(msgInfo.results || []).some((col) => col.name === "domain")) {
    await db
      .prepare("ALTER TABLE messages ADD COLUMN domain TEXT NOT NULL DEFAULT ''")
      .run();
    await db
      .prepare(
        "UPDATE messages SET domain = lower(substr(address, instr(address, '@') + 1)) WHERE domain = '' AND instr(address, '@') > 0",
      )
      .run();
  }

  // 兼容旧版 nodes 表：确保 last_seen_at 字段存在
  const nodeInfo = await db.prepare("PRAGMA table_info(nodes)").all();
  if (!(nodeInfo.results || []).some((col) => col.name === "last_seen_at")) {
    await db
      .prepare("ALTER TABLE nodes ADD COLUMN last_seen_at INTEGER NOT NULL DEFAULT 0")
      .run();
    await db
      .prepare("UPDATE nodes SET last_seen_at = updated_at WHERE last_seen_at = 0")
      .run();
  }

  await db.batch(indexSchema.map((sql) => db.prepare(sql)));
}

export function ensureDatabase(db) {
  if (!db) throw new Error("DATABASE_NOT_BOUND");
  let ready = initialized.get(db);
  if (!ready) {
    ready = migrate(db).catch((error) => {
      initialized.delete(db);
      throw error;
    });
    initialized.set(db, ready);
  }
  return ready;
}
