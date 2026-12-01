import { DurableObject } from "cloudflare:workers";
import type { Hono } from "hono";
import { createApp } from "../app.js";
import { handleHttpInteraction } from "../bot/http-interactions.js";
import { type Config, configFromEnv, type Env } from "../config.js";
import { createDb, type FinesseDb } from "../db.js";
import { createDiscordRest } from "../discord/api.js";
import { type JobDeps, runTick } from "../jobs.js";
import { createLlmProvider } from "../llm/create.js";
import { createActivitySources } from "../sources/create.js";
import { durableSqlDriver } from "./do-sql.js";

export type WorkerEnv = {
  FINESSE: DurableObjectNamespace<Finesse>;
} & Env;

/** The whole crew lives in one Durable Object so SQLite stays single-writer like on Railway. */
export class Finesse extends DurableObject<WorkerEnv> {
  private readonly config: Config;
  private readonly db: FinesseDb;
  private readonly jobs: JobDeps;
  private readonly app: Hono;

  constructor(ctx: DurableObjectState, env: WorkerEnv) {
    super(ctx, env);
    this.config = configFromEnv({
      ...(env as unknown as Env),
      FINESSE_HOST: "cloudflare",
    });
    this.db = createDb(durableSqlDriver(ctx.storage));
    const now = new Date();
    this.db.ensureWeek(now, this.config.tz);
    const rest = createDiscordRest(this.config.token);
    this.jobs = {
      db: this.db,
      config: this.config,
      llm: createLlmProvider(this.config),
      sources: createActivitySources(this.config),
      discord: rest,
    };
    const isActive = () => this.isActive();
    const publicKey = this.config.discordPublicKey;
    this.app = createApp({
      db: this.db,
      config: this.config,
      sources: this.jobs.sources,
      discord: rest,
      isActive,
      tick: () => runTick(this.jobs),
      interactions: publicKey
        ? (request) =>
            handleHttpInteraction(
              {
                ctx: this.jobs,
                rest,
                publicKey,
                isActive,
                waitUntil: (promise) => ctx.waitUntil(promise),
              },
              request,
            )
        : undefined,
    });
  }

  private isActive(): boolean {
    return this.db.isActive(false);
  }

  override fetch(request: Request): Promise<Response> {
    return Promise.resolve(this.app.fetch(request));
  }

  async tick(): Promise<string[]> {
    if (!this.isActive()) {
      return ["paused"];
    }
    return runTick(this.jobs);
  }
}

function crew(env: WorkerEnv) {
  return env.FINESSE.get(env.FINESSE.idFromName("crew"));
}

export default {
  fetch(request, env) {
    return crew(env).fetch(request);
  },
  scheduled(_controller, env, ctx) {
    ctx.waitUntil(
      crew(env)
        .tick()
        .then((log) => console.log(`[cron] ${log.join(" · ")}`)),
    );
  },
} satisfies ExportedHandler<WorkerEnv>;
