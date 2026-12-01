import type { Config } from "./config.js";
import type { FinesseDb } from "./db.js";
import type { DiscordOut } from "./discord/api.js";
import type { LlmProvider } from "./llm/types.js";
import {
  postChannelMessages,
  postConnectReminders,
  postDailyUpdate,
  postSundaySummary,
} from "./posts.js";
import { ingestAllSources } from "./sources/ingest.js";
import type { ActivitySource } from "./sources/types.js";
import { toLocalDate } from "./streaks.js";

export type JobDeps = {
  db: FinesseDb;
  config: Config;
  llm: LlmProvider | null;
  sources: Record<string, ActivitySource>;
  discord: DiscordOut;
};

/** Posts that go out once per local day, inside an hour window, on a 15-minute tick. */
export const DAILY_POSTS = [
  { name: "daily-board", days: [1, 2, 3, 4, 5, 6], fromHour: 19, toHour: 23 },
  { name: "sunday-recap", days: [0], fromHour: 19, toHour: 23 },
  {
    name: "connect-nudge",
    days: [0, 1, 2, 3, 4, 5, 6],
    fromHour: 10,
    toHour: 21,
  },
] as const;

export type DailyPost = (typeof DAILY_POSTS)[number]["name"];

export function localClock(
  now: Date,
  timeZone: string,
): { date: string; hour: number; weekday: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "numeric",
    hourCycle: "h23",
    weekday: "short",
  }).formatToParts(now);
  const hour = Number(parts.find((part) => part.type === "hour")?.value);
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(
    parts.find((part) => part.type === "weekday")?.value ?? "",
  );
  return { date: toLocalDate(now, timeZone), hour, weekday };
}

export function duePosts(
  now: Date,
  timeZone: string,
  lastRun: (name: DailyPost) => string | null,
): DailyPost[] {
  const clock = localClock(now, timeZone);
  return DAILY_POSTS.filter(
    (post) =>
      (post.days as readonly number[]).includes(clock.weekday) &&
      clock.hour >= post.fromHour &&
      clock.hour <= post.toHour &&
      lastRun(post.name) !== clock.date,
  ).map((post) => post.name);
}

const markerKey = (name: DailyPost) => `job:${name}`;

/**
 * Builds before host switching posted on fixed cron times without markers.
 * Treat a window that already opened today as done so an upgrade does not repost.
 */
export function primeMissingMarkers(
  db: FinesseDb,
  now: Date,
  timeZone: string,
) {
  const clock = localClock(now, timeZone);
  for (const post of DAILY_POSTS) {
    if (db.getHostValue(markerKey(post.name)) !== null) {
      continue;
    }
    const opened =
      (post.days as readonly number[]).includes(clock.weekday) &&
      clock.hour >= post.fromHour;
    db.setHostValue(markerKey(post.name), opened ? clock.date : "");
  }
}

/** One scheduler pass: roll weeks, pull workouts, then send any post that is due today. */
export async function runTick(
  deps: JobDeps,
  now = new Date(),
): Promise<string[]> {
  const { db, config } = deps;
  const log: string[] = [];
  db.catchUp({ now, timeZone: config.tz, weeklyTarget: config.weeklyTarget });

  try {
    const result = await ingestAllSources(db, deps.sources, {
      now,
      timeZone: config.tz,
      lookbackHours: config.lookbackHours,
      weeklyTarget: config.weeklyTarget,
    });
    await postChannelMessages(deps.discord, config.channelId, result.notices);
    log.push(`ingest: ${result.notices.length} new workout(s)`);
  } catch (error) {
    console.error("[tick] ingest", error);
    log.push("ingest: failed");
  }

  const today = toLocalDate(now, config.tz);
  for (const name of duePosts(now, config.tz, (job) =>
    db.getHostValue(markerKey(job)),
  )) {
    try {
      log.push(`${name}: ${await runPost(deps, name, now)}`);
      db.setHostValue(markerKey(name), today);
    } catch (error) {
      console.error(`[tick] ${name}`, error);
      log.push(`${name}: failed`);
    }
  }
  return log;
}

async function runPost(
  deps: JobDeps,
  name: DailyPost,
  now: Date,
): Promise<string> {
  const { db, config, discord } = deps;
  if (name === "daily-board") {
    return (await postDailyUpdate(discord, db, config, now))
      ? "posted"
      : "skipped";
  }
  if (name === "sunday-recap") {
    await postSundaySummary(discord, db, config, deps.llm, now);
    return "posted";
  }
  const sent = await postConnectReminders(discord, db, config, now);
  return sent ? `sent to ${sent}` : "skipped";
}
