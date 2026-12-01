import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import type SqliteNS from "better-sqlite3";
import { createDb, type FinesseDb, type SqlDriver } from "./db.js";

const require = createRequire(import.meta.url);
const Database = require("better-sqlite3") as new (
  filename: string,
) => SqliteNS.Database;

export function openDb(path: string): FinesseDb {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  return createDb(db as unknown as SqlDriver);
}
