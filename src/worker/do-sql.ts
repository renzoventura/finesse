import type { SqlDriver, SqlValue } from "../db.js";

/** Adapts Durable Object SQLite storage to the better-sqlite3 subset Finesse uses. */
export function durableSqlDriver(storage: DurableObjectStorage): SqlDriver {
  const sql = storage.sql;
  return {
    prepare(query) {
      return {
        run: (...params: SqlValue[]) => {
          sql.exec(query, ...params).toArray();
          const row = sql.exec<{ n: number }>("SELECT changes() AS n").one();
          return { changes: Number(row.n) };
        },
        get: (...params: SqlValue[]) => sql.exec(query, ...params).toArray()[0],
        all: (...params: SqlValue[]) => sql.exec(query, ...params).toArray(),
      };
    },
    exec(script) {
      for (const statement of script.split(/;\s*(?:\n|$)/)) {
        if (statement.trim()) {
          sql.exec(statement);
        }
      }
    },
    transaction(fn) {
      return () => storage.transactionSync(fn);
    },
  };
}
