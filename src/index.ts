import { Events } from "discord.js";
import { createApp } from "./app.js";
import { createClient } from "./bot/client.js";
import { commands } from "./bot/commands.js";
import { createGatewayHandlers } from "./bot/gateway.js";
import { registerCommands } from "./bot/register.js";
import { loadConfig } from "./config-node.js";
import { startCron } from "./cron.js";
import { openDb } from "./db-node.js";
import { createDiscordRest } from "./discord/api.js";
import { startHttpServer } from "./http.js";
import { primeMissingMarkers, runTick } from "./jobs.js";
import { createLlmProvider } from "./llm/create.js";
import { createActivitySources } from "./sources/create.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const db = openDb(config.databasePath);
  const llm = createLlmProvider(config);
  const sources = createActivitySources(config);
  const discord = createDiscordRest(config.token);
  const isActive = () => db.isActive(config.host === "railway");
  const now = new Date();
  db.ensureWeek(now, config.tz);
  db.catchUp({ now, timeZone: config.tz, weeklyTarget: config.weeklyTarget });
  primeMissingMarkers(db, now, config.tz);

  const jobs = { db, config, llm, sources, discord };
  const client = createClient();
  const handlers = createGatewayHandlers(jobs, isActive);

  startHttpServer(
    createApp({
      db,
      config,
      sources,
      discord,
      isActive,
      tick: () => runTick(jobs),
    }),
    config.port,
  );

  client.once(Events.ClientReady, async (readyClient) => {
    console.log(`Logged in as ${readyClient.user.tag}`);
    await registerCommands(config, commands);
    console.log("Slash commands registered");
    startCron(jobs, isActive);
    console.log(
      `Cron started (${config.tz}) · ${isActive() ? "active" : "paused — another host is live"}`,
    );
    console.log(
      `LLM: ${llm?.id ?? "none"} · sources: ${Object.keys(sources).join(", ") || "manual only"} · intervals: ${sources.intervals?.auth ?? "off"}${config.intervalsWebhookSecret ? "+webhook" : ""}`,
    );
    if (!isActive()) {
      return;
    }
    try {
      console.log(`[startup] ${(await runTick(jobs)).join(" · ")}`);
    } catch (error) {
      console.error("[startup] tick", error);
    }
  });

  client.on(Events.InteractionCreate, (interaction) => {
    void handlers.onInteraction(interaction);
  });
  client.on(Events.MessageReactionAdd, (reaction, user) => {
    void handlers.onReaction(reaction, user);
  });

  const shutdown = async () => {
    db.close();
    client.destroy();
  };
  process.on("SIGINT", () => {
    void shutdown().then(() => process.exit(0));
  });
  process.on("SIGTERM", () => {
    void shutdown().then(() => process.exit(0));
  });

  await client.login(config.token);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
