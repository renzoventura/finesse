import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openDb } from "./db-node.js";
import { duePosts, localClock, primeMissingMarkers } from "./jobs.js";

const TZ = "Australia/Sydney";
/** Tuesday 1 Dec 2026 19:15 Sydney */
const TUE_EVENING = new Date("2026-12-01T08:15:00.000Z");
/** Sunday 6 Dec 2026 19:00 Sydney */
const SUN_EVENING = new Date("2026-12-06T08:00:00.000Z");

function tempDb() {
  const db = openDb(join(mkdtempSync(join(tmpdir(), "finesse-")), "t.sqlite"));
  db.ensureWeek(TUE_EVENING, TZ);
  return db;
}

describe("host flag", () => {
  it("falls back to the host default until set", () => {
    const db = tempDb();
    expect(db.isActive(true)).toBe(true);
    expect(db.isActive(false)).toBe(false);
    db.setActive(false);
    expect(db.isActive(true)).toBe(false);
    db.setActive(true);
    expect(db.isActive(false)).toBe(true);
  });
});

describe("export / import", () => {
  it("copies every crew table and job markers but not the active flag", () => {
    const from = tempDb();
    from.join("u1", "Renzo");
    from.recordCheckin("u1", "Renzo", "run", {
      now: TUE_EVENING,
      timeZone: TZ,
    });
    from.upsertSourceAccount({
      discordId: "u1",
      name: "Renzo",
      source: "intervals",
      externalId: "i1",
      accessToken: "key",
      refreshToken: "",
      expiresAt: 0,
    });
    from.claimSourceWorkout({
      source: "intervals",
      externalId: "a1",
      userId: "u1",
      date: "2026-12-01",
      note: "Run",
    });
    from.setHostValue("job:daily-board", "2026-12-01");
    from.setActive(true);

    const to = tempDb();
    to.join("stale", "Old");
    to.setActive(false);
    const counts = to.importDump(JSON.parse(JSON.stringify(from.exportDump())));

    expect(counts.users).toBe(1);
    expect(to.tableCounts()).toEqual(from.tableCounts());
    expect(to.getUser("stale")).toBeUndefined();
    expect(to.getHostValue("job:daily-board")).toBe("2026-12-01");
    expect(to.isActive(true)).toBe(false);
    expect(
      to.status({ now: TUE_EVENING, timeZone: TZ, weeklyTarget: 3 }).people[0]
        ?.checkins,
    ).toBe(1);
  });

  it("rejects unknown dump formats", () => {
    expect(() => tempDb().importDump({ version: 2 } as never)).toThrow();
  });
});

describe("scheduled posts", () => {
  it("reads the local clock in the crew timezone", () => {
    expect(localClock(TUE_EVENING, TZ)).toEqual({
      date: "2026-12-01",
      hour: 19,
      weekday: 2,
    });
  });

  it("posts the daily board and nudge once per day inside their windows", () => {
    expect(duePosts(TUE_EVENING, TZ, () => null)).toEqual([
      "daily-board",
      "connect-nudge",
    ]);
    expect(duePosts(TUE_EVENING, TZ, () => "2026-12-01")).toEqual([]);
    expect(duePosts(SUN_EVENING, TZ, () => null)).toEqual([
      "sunday-recap",
      "connect-nudge",
    ]);
    const morning = new Date("2026-12-01T20:00:00.000Z");
    expect(duePosts(morning, TZ, () => null)).toEqual([]);
  });

  it("does not repost today's windows after upgrading from fixed cron times", () => {
    const db = tempDb();
    primeMissingMarkers(db, TUE_EVENING, TZ);
    expect(
      duePosts(TUE_EVENING, TZ, (job) => db.getHostValue(`job:${job}`)),
    ).toEqual([]);
    const wednesday = new Date("2026-12-02T08:15:00.000Z");
    expect(
      duePosts(wednesday, TZ, (job) => db.getHostValue(`job:${job}`)),
    ).toEqual(["daily-board", "connect-nudge"]);
  });
});
