import { REST, Routes } from "discord.js";
import { runOutageCatchUp } from "../sources/catch-up.js";
import { bootDb, isDryRun } from "./boot.js";

async function main(): Promise<void> {
  const { config, db } = bootDb();
  const result = await runOutageCatchUp(db, config);
  console.log(
    `${result.claimed} workout(s), ${result.created} new day(s) from ${result.users} account(s)`,
  );
  for (const message of result.recap) {
    console.log("---");
    console.log(message);
  }
  if (isDryRun()) {
    db.close();
    return;
  }
  const rest = new REST({ version: "10" }).setToken(config.token);
  for (const content of result.recap) {
    await rest.post(Routes.channelMessages(config.channelId), {
      body: { content },
    });
  }
  console.log(`Posted ${result.recap.length} message(s)`);
  db.close();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
