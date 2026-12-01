import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Config } from "../config.js";
import { openDb } from "../db-node.js";
import type { DiscordRest } from "../discord/api.js";
import { handleHttpInteraction } from "./http-interactions.js";

const GUILD = "g1";
const CHANNEL = "c1";

async function keyPair() {
  const keys = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const raw = new Uint8Array(
    await crypto.subtle.exportKey("raw", keys.publicKey),
  );
  return {
    publicKey: Buffer.from(raw).toString("hex"),
    sign: async (body: string, timestamp = "1700000000") => {
      const sig = await crypto.subtle.sign(
        "Ed25519",
        keys.privateKey,
        new TextEncoder().encode(timestamp + body),
      );
      return new Request("https://x/interactions", {
        method: "POST",
        body,
        headers: {
          "x-signature-ed25519": Buffer.from(sig).toString("hex"),
          "x-signature-timestamp": timestamp,
        },
      });
    },
  };
}

async function setup(active = true) {
  const db = openDb(join(mkdtempSync(join(tmpdir(), "finesse-")), "t.sqlite"));
  db.ensureWeek(new Date(), "Australia/Sydney");
  const config = {
    host: "cloudflare",
    token: "t",
    clientId: "app",
    guildId: GUILD,
    channelId: CHANNEL,
    tz: "Australia/Sydney",
    weeklyTarget: 3,
    lookbackHours: 36,
  } as Config;
  const rest = {
    send: vi.fn(async () => undefined),
    dm: vi.fn(async () => undefined),
    request: vi.fn(async () => undefined),
  } as unknown as DiscordRest;
  const background: Promise<unknown>[] = [];
  const keys = await keyPair();
  const deps = {
    ctx: { db, config, llm: null, sources: {}, discord: rest },
    rest,
    publicKey: keys.publicKey,
    isActive: () => active,
    waitUntil: (promise: Promise<unknown>) => {
      background.push(promise);
    },
  };
  return { db, rest, keys, deps, background };
}

const command = (name: string, options: unknown[] = []) =>
  JSON.stringify({
    type: 2,
    token: "tok",
    application_id: "app",
    guild_id: GUILD,
    channel_id: CHANNEL,
    member: { user: { id: "u1", username: "renzo", global_name: "Renzo" } },
    data: { name, options },
  });

describe("HTTP interactions", () => {
  it("rejects bad signatures", async () => {
    const { deps } = await setup();
    const response = await handleHttpInteraction(
      deps,
      new Request("https://x/interactions", {
        method: "POST",
        body: "{}",
        headers: {
          "x-signature-ed25519": "00".repeat(64),
          "x-signature-timestamp": "1",
        },
      }),
    );
    expect(response.status).toBe(401);
  });

  it("answers Discord's PING even while paused", async () => {
    const { deps, keys } = await setup(false);
    const response = await handleHttpInteraction(
      deps,
      await keys.sign(JSON.stringify({ type: 1 })),
    );
    expect(await response.json()).toEqual({ type: 1 });
  });

  it("logs /done in the crew channel as the first response", async () => {
    const { deps, keys, db, background } = await setup();
    const response = await handleHttpInteraction(
      deps,
      await keys.sign(command("done", [{ name: "note", value: "legs" }])),
    );
    const body = (await response.json()) as {
      type: number;
      data: { content: string; flags?: number };
    };
    expect(body.type).toBe(4);
    expect(body.data.content).toContain("1/3");
    expect(body.data.flags).toBeUndefined();
    await Promise.all(background);
    expect(db.getUser("u1")?.name).toBe("Renzo");
  });

  it("keeps /status private", async () => {
    const { deps, keys } = await setup();
    const response = await handleHttpInteraction(
      deps,
      await keys.sign(command("status")),
    );
    const body = (await response.json()) as { data: { flags?: number } };
    expect(body.data.flags).toBe(64);
  });

  it("replies that the bot is paused instead of acting", async () => {
    const { deps, keys, db } = await setup(false);
    const response = await handleHttpInteraction(
      deps,
      await keys.sign(command("done")),
    );
    const body = (await response.json()) as { data: { content: string } };
    expect(body.data.content).toContain("paused");
    expect(db.getUser("u1")).toBeUndefined();
  });

  it("opens the Intervals key modal from the onboarding button", async () => {
    const { deps, keys } = await setup();
    deps.ctx.sources = {
      intervals: { id: "intervals", auth: "api_key" },
    } as never;
    const response = await handleHttpInteraction(
      deps,
      await keys.sign(
        JSON.stringify({
          type: 3,
          token: "tok",
          application_id: "app",
          guild_id: GUILD,
          channel_id: CHANNEL,
          member: { user: { id: "u1", username: "renzo" } },
          data: { custom_id: "onboard:link" },
        }),
      ),
    );
    const body = (await response.json()) as {
      type: number;
      data: { custom_id: string };
    };
    expect(body).toMatchObject({
      type: 9,
      data: { custom_id: "connect:intervals" },
    });
  });
});
