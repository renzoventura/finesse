import type { Config } from "../config.js";
import { loadConfig } from "../config-node.js";
import type { FinesseDb } from "../db.js";
import { openDb } from "../db-node.js";
import { createDiscordRest, type DiscordOut } from "../discord/api.js";

export function isDryRun(argv = process.argv): boolean {
  return argv.includes("--dry");
}

export function flagValue(
  flag: string,
  argv = process.argv,
): string | undefined {
  const index = argv.indexOf(flag);
  if (index === -1) {
    return undefined;
  }
  return argv[index + 1];
}

export function bootDb(): { config: Config; db: FinesseDb } {
  const config = loadConfig();
  const db = openDb(config.databasePath);
  db.ensureWeek(new Date(), config.tz);
  return { config, db };
}

export async function bootBot(): Promise<{
  discord: DiscordOut;
  db: FinesseDb;
  config: Config;
  shutdown: () => Promise<void>;
}> {
  const { config, db } = bootDb();
  return {
    discord: createDiscordRest(config.token),
    db,
    config,
    shutdown: async () => {
      db.close();
    },
  };
}
