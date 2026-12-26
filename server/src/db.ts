import { DatabaseSync } from 'node:sqlite';
import { DB_PATH, ensureDataDirs } from './config.js';

ensureDataDirs();

export const db = new DatabaseSync(DB_PATH);

export function initSchema(): void {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workflows (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      file_path TEXT NOT NULL,
      file_name TEXT NOT NULL,
      managed INTEGER NOT NULL DEFAULT 0,
      format TEXT NOT NULL DEFAULT 'api',
      node_count INTEGER NOT NULL DEFAULT 0,
      prompt_node_id TEXT NOT NULL,
      prompt_input TEXT NOT NULL DEFAULT 'text',
      prompt_class_type TEXT NOT NULL DEFAULT '',
      negative_node_id TEXT,
      negative_input TEXT,
      is_default INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS communities (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      screen_name TEXT NOT NULL DEFAULT '',
      vk_group_id INTEGER NOT NULL UNIQUE,
      owner_id INTEGER NOT NULL,
      avatar_url TEXT,
      color TEXT NOT NULL DEFAULT '#5B7CFA',
      is_demo INTEGER NOT NULL DEFAULT 0,
      token_encrypted TEXT NOT NULL,
      token_hint TEXT,
      default_workflow_id TEXT REFERENCES workflows(id) ON DELETE SET NULL,
      system_prompt TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS posts (
      id TEXT PRIMARY KEY,
      community_id TEXT NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
      topic TEXT NOT NULL,
      format TEXT NOT NULL DEFAULT '',
      tone TEXT NOT NULL DEFAULT '',
      length TEXT NOT NULL DEFAULT 'medium',
      use_system_prompt INTEGER NOT NULL DEFAULT 1,
      model TEXT NOT NULL DEFAULT '',
      post_text TEXT NOT NULL DEFAULT '',
      image_prompt TEXT NOT NULL DEFAULT '',
      negative_prompt TEXT NOT NULL DEFAULT '',
      workflow_id TEXT REFERENCES workflows(id) ON DELETE SET NULL,
      workflow_name TEXT,
      images TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'draft',
      vk_post_id INTEGER,
      vk_post_url TEXT,
      published_at TEXT,
      publish_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY,
      post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      community_id TEXT NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
      type TEXT NOT NULL DEFAULT 'image',
      status TEXT NOT NULL DEFAULT 'queued',
      progress INTEGER NOT NULL DEFAULT 0,
      stage TEXT NOT NULL DEFAULT '',
      message TEXT NOT NULL DEFAULT '',
      error TEXT,
      result TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_posts_community ON posts(community_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_jobs_post ON jobs(post_id, created_at);
  `);

  // Мягкие миграции для баз, созданных предыдущими версиями панели.
  ensureColumn('posts', 'use_system_prompt', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn('communities', 'default_workflow_id', 'TEXT REFERENCES workflows(id) ON DELETE SET NULL');
  ensureColumn('communities', 'system_prompt', 'TEXT');
  ensureColumn('communities', 'vk_expires_at', 'INTEGER');
  ensureColumn('communities', 'vk_refresh', 'TEXT');
  // Переносим прежнюю настройку один раз, чтобы сброс промпта переживал перезапуск.
  db.exec(`
    BEGIN IMMEDIATE;
    UPDATE communities SET system_prompt = (SELECT value FROM settings WHERE key = 'system_prompt')
    WHERE system_prompt IS NULL AND EXISTS (SELECT 1 FROM settings WHERE key = 'system_prompt');
    DELETE FROM settings WHERE key = 'system_prompt';
    COMMIT;
  `);
}

function ensureColumn(table: string, column: string, definition: string): void {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (columns.some((item) => item.name === column)) return;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}
