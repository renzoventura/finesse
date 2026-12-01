import { config as loadEnv } from "dotenv";
import type { HostName } from "../config.js";
import type { DbDump } from "../db.js";
import { createDiscordRest } from "../discord/api.js";

type HostStatus = {
  host: HostName;
  active: boolean;
  rows: Record<string, number>;
};

const HOSTS: HostName[] = ["railway", "cloudflare"];

function env(name: string): string {
  const value = process.env[name]?.trim().replace(/\/$/, "");
  if (!value) {
    throw new Error(`Set ${name}`);
  }
  return value;
}

function hostUrl(host: HostName): string {
  return host === "railway" ? env("RAILWAY_URL") : env("CLOUDFLARE_URL");
}

async function call<T>(
  host: HostName,
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const response = await fetch(`${hostUrl(host)}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${env("DISCORD_TOKEN")}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`${host} ${method} ${path}: ${response.status} ${text}`);
  }
  return JSON.parse(text) as T;
}

const status = (host: HostName) =>
  call<HostStatus>(host, "GET", "/internal/host");
const setActive = (host: HostName, active: boolean) =>
  call<HostStatus>(host, "POST", "/internal/host", { active });

async function setInteractionsUrl(url: string | null): Promise<void> {
  await createDiscordRest(env("DISCORD_TOKEN")).request(
    "PATCH",
    "/applications/@me",
    { interactions_endpoint_url: url },
  );
}

async function currentInteractionsUrl(): Promise<string | null> {
  const app = await createDiscordRest(env("DISCORD_TOKEN")).request<{
    interactions_endpoint_url?: string | null;
  }>("GET", "/applications/@me");
  return app.interactions_endpoint_url ?? null;
}

async function showStatus(): Promise<void> {
  for (const host of HOSTS) {
    try {
      const s = await status(host);
      console.log(
        `${host.padEnd(10)} ${s.active ? "ACTIVE" : "paused"}  ${JSON.stringify(s.rows)}`,
      );
    } catch (error) {
      console.log(`${host.padEnd(10)} unreachable (${String(error)})`);
    }
  }
  console.log(
    `discord    interactions → ${(await currentInteractionsUrl()) ?? "gateway (Railway)"}`,
  );
}

async function switchTo(target: HostName, copy: boolean): Promise<void> {
  const source = HOSTS.find((host) => host !== target) as HostName;
  const before = await currentInteractionsUrl();
  const [from, to] = await Promise.all([status(source), status(target)]);
  console.log(
    `${source}: ${from.active ? "active" : "paused"} · ${target}: ${to.active ? "active" : "paused"}`,
  );

  await setActive(source, false);
  await setActive(target, false);
  console.log(`Paused ${source} and ${target}`);
  try {
    if (copy) {
      const dump = await call<DbDump>(source, "GET", "/internal/export");
      const result = await call<{ imported: Record<string, number> }>(
        target,
        "POST",
        "/internal/import",
        dump,
      );
      const after = await status(target);
      for (const [table, rows] of Object.entries(dump.tables)) {
        if (after.rows[table] !== rows.length) {
          throw new Error(
            `${table}: copied ${rows.length} rows but ${target} has ${after.rows[table]}`,
          );
        }
      }
      console.log(
        `Copied ${source} → ${target}: ${JSON.stringify(result.imported)}`,
      );
    }
    const interactions =
      target === "cloudflare" ? `${hostUrl("cloudflare")}/interactions` : null;
    await setInteractionsUrl(interactions);
    console.log(
      `Discord interactions → ${interactions ?? "gateway (Railway)"}`,
    );
    await setActive(target, true);
  } catch (error) {
    console.error(`Switch failed, putting ${source} back: ${String(error)}`);
    await setInteractionsUrl(before).catch(() => undefined);
    if (from.active) {
      await setActive(source, true);
    }
    throw error;
  }
  console.log(
    `${target} is live. ${source} is paused (its data stays as a backup).`,
  );
}

async function main(): Promise<void> {
  loadEnv();
  const [command, target] = process.argv.slice(2);
  if (command === "status") {
    await showStatus();
    return;
  }
  if (command === "switch" && HOSTS.includes(target as HostName)) {
    await switchTo(target as HostName, !process.argv.includes("--no-copy"));
    await showStatus();
    return;
  }
  console.log(
    "Usage: pnpm host:status | pnpm host:switch <railway|cloudflare> [--no-copy]",
  );
  process.exit(1);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
