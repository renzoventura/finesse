import { Hono } from "hono";
import type { Config } from "./config.js";
import type { DbDump, FinesseDb } from "./db.js";
import type { DiscordOut } from "./discord/api.js";
import { clipDiscord } from "./llm/prompts.js";
import { runOutageCatchUp } from "./sources/catch-up.js";
import { oauthRedirectUri } from "./sources/create.js";
import { ingestSource } from "./sources/ingest.js";
import {
  applyIntervalsWebhook,
  type IntervalsWebhookBody,
} from "./sources/intervals-webhook.js";
import type { ActivitySource } from "./sources/types.js";

export type AppDeps = {
  db: FinesseDb;
  config: Config;
  sources: Record<string, ActivitySource>;
  discord: DiscordOut;
  isActive: () => boolean;
  /** Signed Discord HTTP interactions; only the Cloudflare host serves these. */
  interactions?: (request: Request) => Promise<Response>;
  /** Run one scheduler pass on demand. */
  tick?: () => Promise<string[]>;
};

export function createApp(deps: AppDeps): Hono {
  const { db, config, sources } = deps;
  const app = new Hono();
  const notify = async (messages: string[], label: string) => {
    for (const message of messages) {
      await deps.discord
        .send(config.channelId, { content: clipDiscord(message) })
        .catch((error: unknown) => console.error(`[${label}] notify`, error));
    }
  };

  app.get("/health", (c) =>
    c.text(`ok ${config.host} ${deps.isActive() ? "active" : "paused"}`),
  );

  if (deps.interactions) {
    const interactions = deps.interactions;
    app.post("/interactions", (c) => interactions(c.req.raw));
  }

  app.use("/internal/*", async (c, next) => {
    if (!bearerMatches(config.token, c.req.header("authorization"))) {
      return c.text("unauthorized", 401);
    }
    await next();
  });

  app.get("/internal/host", (c) =>
    c.json({
      host: config.host,
      active: deps.isActive(),
      rows: db.tableCounts(),
    }),
  );

  app.post("/internal/host", async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      active?: unknown;
    } | null;
    if (typeof body?.active !== "boolean") {
      return c.text('send {"active": true|false}', 400);
    }
    db.setActive(body.active);
    console.log(
      `[host] ${config.host} is now ${body.active ? "active" : "paused"}`,
    );
    return c.json({ host: config.host, active: deps.isActive() });
  });

  app.get("/internal/export", (c) => c.json(db.exportDump()));

  app.post("/internal/import", async (c) => {
    if (deps.isActive()) {
      return c.text("pause this host before importing", 409);
    }
    const dump = (await c.req.json().catch(() => null)) as DbDump | null;
    try {
      return c.json({ imported: db.importDump(dump as DbDump) });
    } catch (error) {
      console.error("[import]", error);
      return c.text(`import failed: ${String(error)}`, 400);
    }
  });

  if (deps.tick) {
    const tick = deps.tick;
    app.post("/internal/tick", async (c) => {
      if (!deps.isActive()) {
        return c.text("paused", 409);
      }
      return c.json({ log: await tick() });
    });
  }

  app.post("/internal/catch-up", async (c) => {
    const oldest = c.req.query("oldest") ?? undefined;
    const post = c.req.query("post") !== "0";
    try {
      const result = await runOutageCatchUp(db, config, { oldest });
      if (post) {
        await notify(result.recap, "catch-up");
      }
      console.log(
        `[catch-up] ${result.claimed} workout(s), ${result.created} new day(s) from ${result.users} accounts`,
      );
      return c.json({
        created: result.created,
        claimed: result.claimed,
        users: result.users,
        posted: post,
        recap: result.recap,
      });
    } catch (error) {
      console.error("[catch-up]", error);
      return c.text("catch-up failed", 500);
    }
  });

  app.get("/webhooks/intervals", (c) => {
    if (!config.intervalsWebhookSecret) {
      return c.text("Intervals webhooks are not configured.", 404);
    }
    return c.text("ok");
  });

  app.post("/webhooks/intervals", async (c) => {
    if (!config.intervalsWebhookSecret) {
      return c.text("Intervals webhooks are not configured.", 404);
    }
    if (!deps.isActive()) {
      return c.text("paused", 503);
    }
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.text("invalid json", 400);
    }
    const result = await applyIntervalsWebhook(
      db,
      body as IntervalsWebhookBody,
      {
        expectedSecret: config.intervalsWebhookSecret,
        now: new Date(),
        timeZone: config.tz,
        weeklyTarget: config.weeklyTarget,
        fetch: globalThis.fetch,
      },
    );
    if (result.unauthorized) {
      return c.text("unauthorized", 401);
    }
    await notify(result.notices, "webhook");
    console.log(
      `[webhook] intervals: ${result.notices.length} new workout(s), ${result.created} new day(s)`,
    );
    return c.text("ok", 200);
  });

  app.get("/oauth/:source/callback", async (c) => {
    const sourceId = c.req.param("source");
    const source = sources[sourceId];
    if (source?.auth !== "oauth" || !config.publicUrl) {
      return c.text("That data source is not configured.", 404);
    }
    if (!deps.isActive()) {
      return c.text("Finesse is paused on this host.", 503);
    }
    const err = c.req.query("error");
    if (err) {
      return c.text(`Connect cancelled (${err}). You can close this tab.`, 400);
    }
    const code = c.req.query("code");
    const state = c.req.query("state");
    if (!code || !state) {
      return c.text("Missing OAuth code or state.", 400);
    }
    const pending = db.takeOauthState(state);
    if (!pending || pending.source !== sourceId) {
      return c.text(
        "This connect link expired. Run /connect in Discord again.",
        400,
      );
    }
    try {
      const tokens = await source.exchangeCode(
        code,
        oauthRedirectUri(config.publicUrl, sourceId),
      );
      const user = db.getUser(pending.discordId);
      db.join(pending.discordId, user?.name ?? pending.discordId);
      db.upsertSourceAccount({
        discordId: pending.discordId,
        name: user?.name ?? pending.discordId,
        source: sourceId,
        ...tokens,
      });
      try {
        const ingest = await ingestSource(db, source, {
          now: new Date(),
          timeZone: config.tz,
          lookbackHours: config.lookbackHours,
          weeklyTarget: config.weeklyTarget,
        });
        await notify(ingest.notices, "oauth");
      } catch (error) {
        console.error("[oauth] ingest", sourceId, error);
      }
      return c.text(
        `Connected ${sourceId}. You can close this tab and go back to Discord.`,
      );
    } catch (error) {
      console.error("[oauth]", sourceId, error);
      return c.text("Could not finish connecting. Try /connect again.", 500);
    }
  });

  return app;
}

export function bearerMatches(
  expected: string,
  header: string | undefined,
): boolean {
  if (!header?.startsWith("Bearer ")) {
    return false;
  }
  const got = new TextEncoder().encode(header.slice(7));
  const want = new TextEncoder().encode(expected);
  let diff = got.length ^ want.length;
  for (let i = 0; i < want.length; i += 1) {
    diff |= (got[i] ?? 0) ^ (want[i] ?? 0);
  }
  return diff === 0;
}
