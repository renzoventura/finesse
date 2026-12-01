import { DEFAULT_TZ, DEFAULT_WEEKLY_TARGET } from "./streaks.js";

export type HostName = "railway" | "cloudflare";

export type Config = {
  host: HostName;
  token: string;
  clientId: string;
  guildId: string;
  channelId: string;
  discordPublicKey: string | null;
  tz: string;
  databasePath: string;
  weeklyTarget: number;
  port: number;
  publicUrl: string | null;
  llmProvider: string;
  geminiApiKey: string | null;
  geminiModel: string;
  lookbackHours: number;
  intervalsClientId: string | null;
  intervalsClientSecret: string | null;
  intervalsWebhookSecret: string | null;
};

export type Env = Record<string, string | undefined>;

export function configFromEnv(env: Env): Config {
  const read = (name: string) => env[name]?.trim() || null;
  const required = (name: string) => {
    const value = read(name);
    if (!value) {
      throw new Error(
        `Missing required env ${name}. Copy .env.example to .env.`,
      );
    }
    return value;
  };
  const weeklyTarget = Number(env.WEEKLY_TARGET ?? DEFAULT_WEEKLY_TARGET);
  if (!Number.isInteger(weeklyTarget) || weeklyTarget < 1) {
    throw new Error("WEEKLY_TARGET must be a positive integer");
  }
  const port = Number(env.PORT ?? "3000");
  const lookback = Number(env.LOOKBACK_HOURS ?? "36");
  const geminiApiKey = read("GEMINI_API_KEY");
  return {
    host: read("FINESSE_HOST") === "cloudflare" ? "cloudflare" : "railway",
    token: required("DISCORD_TOKEN"),
    clientId: required("DISCORD_CLIENT_ID"),
    guildId: required("DISCORD_GUILD_ID"),
    channelId: required("CHANNEL_ID"),
    discordPublicKey: read("DISCORD_PUBLIC_KEY"),
    tz: read("TZ") ?? DEFAULT_TZ,
    databasePath: read("DATABASE_PATH") ?? "./data/finesse.sqlite",
    weeklyTarget,
    port: Number.isInteger(port) && port > 0 ? port : 3000,
    publicUrl: read("PUBLIC_URL")?.replace(/\/$/, "") ?? null,
    llmProvider: read("LLM_PROVIDER") ?? (geminiApiKey ? "gemini" : "none"),
    geminiApiKey,
    geminiModel: read("GEMINI_MODEL") ?? "gemini-2.5-flash-lite",
    lookbackHours: Number.isInteger(lookback) && lookback >= 24 ? lookback : 36,
    intervalsClientId: read("INTERVALS_CLIENT_ID"),
    intervalsClientSecret: read("INTERVALS_CLIENT_SECRET"),
    intervalsWebhookSecret: read("INTERVALS_WEBHOOK_SECRET"),
  };
}
