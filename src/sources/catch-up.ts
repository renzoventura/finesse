import type { Config } from "../config.js";
import type { FinesseDb } from "../db.js";
import { closedWeekStarts, mondayOf, toLocalDate } from "../streaks.js";
import { outageCatchUpMessages } from "../templates.js";
import { applyPulledWorkout } from "./ingest.js";
import { listIntervalsSessions } from "./intervals.js";
import type { SourceAccount } from "./types.js";

export const OUTAGE_OLDEST = "2026-10-19";

export type CatchUpResult = {
  created: number;
  claimed: number;
  users: number;
  recap: string[];
};

export async function runOutageCatchUp(
  db: FinesseDb,
  config: Config,
  opts: { now?: Date; oldest?: string } = {},
): Promise<CatchUpResult> {
  const now = opts.now ?? new Date();
  const today = toLocalDate(now, config.tz);
  const oldest = opts.oldest ?? OUTAGE_OLDEST;
  const accounts = db.listSourceAccounts("intervals");
  let created = 0;
  let claimed = 0;

  for (const account of accounts) {
    const sessions = await listIntervalsSessions(
      fetch,
      account,
      { oldest, newest: today },
      config.tz,
    );
    for (const session of sessions) {
      const applied = applyPulledWorkout(db, {
        discordId: account.discordId,
        name: account.name,
        source: "intervals",
        session,
        now,
        timeZone: config.tz,
        weeklyTarget: config.weeklyTarget,
        today,
      });
      if (applied.checkinCreated) {
        created += 1;
      }
      if (applied.notice) {
        claimed += 1;
      }
    }
  }

  db.rebuildStreaks({
    now,
    timeZone: config.tz,
    weeklyTarget: config.weeklyTarget,
  });

  const recap = buildRecap(db, config, { now, oldest, accounts });
  return { created, claimed, users: accounts.length, recap };
}

function buildRecap(
  db: FinesseDb,
  config: Config,
  input: { now: Date; oldest: string; accounts: SourceAccount[] },
): string[] {
  const today = toLocalDate(input.now, config.tz);
  const currentWeek = mondayOf(today);
  const missedWeeks = closedWeekStarts(mondayOf(input.oldest), today);
  const status = db.status({
    now: input.now,
    timeZone: config.tz,
    weeklyTarget: config.weeklyTarget,
  });
  const weeks = [...missedWeeks, currentWeek].map((weekStart) => ({
    weekStart,
    current: weekStart === currentWeek,
    people: db.weekPeople(weekStart, config.weeklyTarget).map((person) => ({
      ...person,
      sessions: db
        .weekWorkouts(weekStart)
        .filter((row) => row.userId === person.discordId)
        .map((row) => ({
          date: row.date,
          note: row.note,
          source: row.source,
        })),
    })),
  }));
  return outageCatchUpMessages({
    oldest: input.oldest,
    today,
    groupStreak: status.groupStreak,
    linked: input.accounts.length,
    weeks,
  });
}
