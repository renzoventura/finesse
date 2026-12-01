import type { Config } from "../config.js";
import { createDiscordRest } from "../discord/api.js";
import type { commands } from "./commands.js";

export async function registerCommands(
  config: Config,
  body: typeof commands,
): Promise<void> {
  await createDiscordRest(config.token).request(
    "PUT",
    `/applications/${config.clientId}/guilds/${config.guildId}/commands`,
    [...body],
  );
}
