import fs from "node:fs";
import path from "node:path";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import * as schema from "./schema.js";

const databasePath = process.env.DATABASE_PATH?.trim() || "./data/orbit-bot.db";

if (databasePath !== ":memory:") {
  fs.mkdirSync(path.dirname(path.resolve(databasePath)), { recursive: true });
}

export const sqlite = new Database(databasePath, { create: true });

sqlite.exec("PRAGMA journal_mode = WAL;");
sqlite.exec("PRAGMA foreign_keys = ON;");

export const db = drizzle(sqlite, { schema });

export function runMigrations(): void {
  const migrationsFolder = path.resolve(import.meta.dir, "../../drizzle");

  try {
    migrate(db, { migrationsFolder });
  } catch (error) {
    console.warn("[db] Drizzle migrations could not be applied, creating schema directly.", error);
    sqlite.exec(`
      CREATE TABLE IF NOT EXISTS workspace_links (
        guild_id TEXT PRIMARY KEY NOT NULL,
        workspace_id INTEGER NOT NULL,
        api_url TEXT NOT NULL,
        api_key TEXT,
        linked_by TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS session_announcement_settings (
        guild_id TEXT PRIMARY KEY NOT NULL,
        channel_id TEXT,
        role_id TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        reminder_minutes INTEGER NOT NULL DEFAULT 15,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS session_announcement_channels (
        guild_id TEXT NOT NULL,
        category TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (guild_id, category)
      );

      CREATE TABLE IF NOT EXISTS session_announcements (
        guild_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        status TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        reminded_at INTEGER,
        announced_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (guild_id, session_id)
      );

      CREATE INDEX IF NOT EXISTS session_announcements_guild_id_idx
        ON session_announcements (guild_id);
    `);
  }
}

runMigrations();

export { schema };
