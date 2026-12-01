import type { Config } from "../config.js";
import type { FinesseDb } from "../db.js";
import {
  type Component,
  ComponentType,
  type DiscordOut,
  TextInputStyle,
} from "../discord/api.js";
import {
  clipDiscord,
  coachSystemPrompt,
  coachUserPrompt,
} from "../llm/prompts.js";
import type { LlmProvider } from "../llm/types.js";
import {
  postChannelMessages,
  postOnboardWelcome,
  renderDailyUpdate,
  renderSundaySummary,
} from "../posts.js";
import { oauthRedirectUri } from "../sources/create.js";
import { ingestSource } from "../sources/ingest.js";
import type { ActivitySource } from "../sources/types.js";
import { toLocalDate } from "../streaks.js";
import {
  doneReply,
  joinReply,
  onboardAlreadyLinked,
  onboardDoneHint,
  onboardLaterReply,
  onboardLinkHint,
  onboardPrivate,
  onboardWatchSteps,
  onboardWelcomeChannel,
  setupReply,
  statusMessage,
} from "../templates.js";
import { CONNECT_SNOOZE_MS, ONBOARD, onboardButtons } from "./onboard.js";

export const CHECK_EMOJI = "✅";

export type AppContext = {
  db: FinesseDb;
  config: Config;
  llm: LlmProvider | null;
  sources: Record<string, ActivitySource>;
  discord: DiscordOut;
};

/** A slash command, button press, or modal submit, independent of how it reached us. */
export type InteractionInput = {
  kind: "command" | "button" | "modal";
  /** Command name for commands, custom_id for buttons and modals. */
  name: string;
  guildId: string | null;
  channelId: string | null;
  user: { id: string; name: string };
  options: Record<string, string | number | boolean>;
  fields: Record<string, string>;
};

export type Reply = {
  content: string;
  components?: Component[];
  ephemeral?: boolean;
};

export type Modal = {
  custom_id: string;
  title: string;
  components: Component[];
};

export type Responder = {
  reply(reply: Reply): Promise<void>;
  defer(ephemeral: boolean): Promise<void>;
  edit(reply: Reply): Promise<void>;
  followUp(reply: Reply): Promise<void>;
  showModal(modal: Modal): Promise<void>;
  readonly acknowledged: boolean;
};

export type ReactionInput = {
  emoji: string | null;
  channelId: string;
  guildId: string | null;
  user: { id: string; name: string; bot: boolean };
};

function statusOpts(ctx: AppContext, now = new Date()) {
  return {
    now,
    timeZone: ctx.config.tz,
    weeklyTarget: ctx.config.weeklyTarget,
  };
}

function option(input: InteractionInput, name: string): string | null {
  const value = input.options[name];
  return typeof value === "string" ? value : null;
}

function intOption(input: InteractionInput, name: string): number | null {
  const value = input.options[name];
  return typeof value === "number" ? value : null;
}

function inScope(ctx: AppContext, input: InteractionInput): boolean {
  if (input.guildId === ctx.config.guildId) {
    return true;
  }
  if (input.guildId) {
    return false;
  }
  if (input.kind === "button" && input.name.startsWith("onboard:")) {
    return true;
  }
  return input.kind === "modal" && input.name.startsWith("connect:");
}

const COMMANDS: Record<
  string,
  (ctx: AppContext, input: InteractionInput, res: Responder) => Promise<void>
> = {
  join: handleJoin,
  done: handleDone,
  status: handleStatus,
  daily: handleDaily,
  week: handleWeek,
  setup: handleSetup,
  coach: handleCoach,
  connect: handleConnect,
};

export async function handleInteraction(
  ctx: AppContext,
  input: InteractionInput,
  res: Responder,
): Promise<void> {
  if (!inScope(ctx, input)) {
    return;
  }
  try {
    if (input.kind === "button") {
      await handleOnboardButton(ctx, input, res);
      return;
    }
    if (input.kind === "modal") {
      await handleConnectModal(ctx, input, res);
      return;
    }
    await COMMANDS[input.name]?.(ctx, input, res);
  } catch (error) {
    console.error("[command]", input.name, error);
    const reply = {
      content: "Something broke. Try again in a moment.",
      ephemeral: true,
    };
    if (res.acknowledged) {
      await res.followUp(reply).catch(() => undefined);
    } else {
      await res.reply(reply).catch(() => undefined);
    }
  }
}

async function handleJoin(
  ctx: AppContext,
  input: InteractionInput,
  res: Responder,
): Promise<void> {
  const joined = ctx.db.join(input.user.id, input.user.name);
  if (!ctx.db.needsIntervals(input.user.id)) {
    await res.reply({
      content: joinReply(
        joined.already,
        ctx.config.channelId,
        ctx.config.weeklyTarget,
      ),
      ephemeral: true,
    });
    return;
  }
  const postedInChannel = !joined.already;
  if (postedInChannel) {
    await postOnboardWelcome(
      ctx.discord,
      ctx.config.channelId,
      onboardWelcomeChannel(input.user.id),
    );
  }
  await res.reply({
    content: onboardPrivate({
      already: joined.already,
      weeklyTarget: ctx.config.weeklyTarget,
      channelId: ctx.config.channelId,
      postedInChannel,
    }),
    components: [onboardButtons()],
    ephemeral: true,
  });
}

async function handleDone(
  ctx: AppContext,
  input: InteractionInput,
  res: Responder,
): Promise<void> {
  if (input.channelId !== ctx.config.channelId) {
    await res.reply({
      content: `Log sessions in <#${ctx.config.channelId}>.`,
      ephemeral: true,
    });
    return;
  }
  const joined = ctx.db.join(input.user.id, input.user.name);
  const note = option(input, "note");
  const result = ctx.db.recordCheckin(input.user.id, input.user.name, note, {
    now: new Date(),
    timeZone: ctx.config.tz,
    source: "manual",
  });
  const profile = ctx.db.getUser(input.user.id);
  await res.reply({
    content: doneReply({
      created: result.created,
      note,
      checkins: result.checkinsThisWeek,
      weeklyTarget: profile?.weeklyTarget ?? ctx.config.weeklyTarget,
    }),
  });
  if (!ctx.db.needsIntervals(input.user.id)) {
    return;
  }
  if (!joined.already) {
    await postOnboardWelcome(
      ctx.discord,
      ctx.config.channelId,
      onboardWelcomeChannel(input.user.id),
    );
    return;
  }
  if (!ctx.db.isConnectSnoozed(input.user.id, new Date())) {
    await res.followUp({
      content: onboardDoneHint(),
      components: [onboardButtons()],
      ephemeral: true,
    });
  }
}

async function handleStatus(
  ctx: AppContext,
  input: InteractionInput,
  res: Responder,
): Promise<void> {
  const status = ctx.db.status(statusOpts(ctx));
  const you = status.people.find(
    (person) => person.discordId === input.user.id,
  );
  const needsLink = ctx.db.needsIntervals(input.user.id);
  await res.reply({
    content: statusMessage({
      weekStart: status.weekStart,
      groupStreak: status.groupStreak,
      weeklyTarget: ctx.config.weeklyTarget,
      you,
      people: status.people,
    }),
    components: needsLink ? [onboardButtons()] : [],
    ephemeral: true,
  });
}

async function handleDaily(
  ctx: AppContext,
  _input: InteractionInput,
  res: Responder,
): Promise<void> {
  const text = renderDailyUpdate(ctx.db, ctx.config);
  if (!text) {
    await res.reply({
      content: "Nobody has joined the crew yet. `/join` or `/done` to get in.",
      ephemeral: true,
    });
    return;
  }
  await res.reply({ content: text });
}

async function handleWeek(
  ctx: AppContext,
  _input: InteractionInput,
  res: Responder,
): Promise<void> {
  await res.reply({
    content: clipDiscord(renderSundaySummary(ctx.db, ctx.config)),
  });
}

async function handleSetup(
  ctx: AppContext,
  input: InteractionInput,
  res: Responder,
): Promise<void> {
  const level = option(input, "level") ?? undefined;
  const goal = option(input, "goal") ?? undefined;
  const target = intOption(input, "target") ?? undefined;
  if (!level && !goal && target === undefined) {
    const existing = ctx.db.getUser(input.user.id);
    await res.reply({
      content: existing
        ? setupReply(existing)
        : "Set `level`, `goal`, or `target`. Example: `/setup level:intermediate goal:5k target:3`",
      ephemeral: true,
    });
    return;
  }
  const profile = ctx.db.updateProfile(input.user.id, input.user.name, {
    level,
    goal,
    weeklyTarget: target,
  });
  await res.reply({ content: setupReply(profile), ephemeral: true });
}

async function handleCoach(
  ctx: AppContext,
  input: InteractionInput,
  res: Responder,
): Promise<void> {
  if (!ctx.llm) {
    await res.reply({
      content:
        "Coach is off until an LLM is configured (`GEMINI_API_KEY` + `LLM_PROVIDER=gemini`).",
      ephemeral: true,
    });
    return;
  }
  await res.defer(true);
  ctx.db.join(input.user.id, input.user.name);
  const now = new Date();
  const status = ctx.db.status(statusOpts(ctx, now));
  const you = status.people.find(
    (person) => person.discordId === input.user.id,
  );
  const today = toLocalDate(now, ctx.config.tz);
  const recent = ctx.db.weekCheckins(input.user.id, status.weekStart);
  const question = option(input, "question") ?? "What should I do today?";
  const text = await ctx.llm.complete({
    system: coachSystemPrompt(),
    user: coachUserPrompt({
      name: input.user.name,
      question,
      level: you?.level ?? null,
      goal: you?.goal ?? null,
      weeklyTarget: you?.weeklyTarget ?? ctx.config.weeklyTarget,
      checkinsThisWeek: you?.checkins ?? 0,
      trainedToday: recent.some((row) => row.date === today),
      recent,
    }),
  });
  await res.edit({ content: clipDiscord(text) });
  if (
    ctx.db.needsIntervals(input.user.id) &&
    !ctx.db.isConnectSnoozed(input.user.id, now)
  ) {
    await res.followUp({
      content: onboardLinkHint(),
      components: [onboardButtons()],
      ephemeral: true,
    });
  }
}

async function handleConnect(
  ctx: AppContext,
  input: InteractionInput,
  res: Responder,
): Promise<void> {
  ctx.db.join(input.user.id, input.user.name);
  await startConnect(ctx, input, res);
}

async function handleOnboardButton(
  ctx: AppContext,
  input: InteractionInput,
  res: Responder,
): Promise<void> {
  if (input.name === ONBOARD.watch) {
    await res.reply({
      content: onboardWatchSteps(),
      components: [onboardButtons()],
      ephemeral: true,
    });
    return;
  }
  if (input.name === ONBOARD.later) {
    ctx.db.join(input.user.id, input.user.name);
    ctx.db.snoozeConnect(
      input.user.id,
      new Date(Date.now() + CONNECT_SNOOZE_MS),
    );
    await res.reply({ content: onboardLaterReply(), ephemeral: true });
    return;
  }
  if (input.name !== ONBOARD.link) {
    return;
  }
  ctx.db.join(input.user.id, input.user.name);
  if (!ctx.db.needsIntervals(input.user.id)) {
    await res.reply({ content: onboardAlreadyLinked(), ephemeral: true });
    return;
  }
  await startConnect(ctx, input, res);
}

async function startConnect(
  ctx: AppContext,
  input: InteractionInput,
  res: Responder,
): Promise<void> {
  const source = ctx.sources.intervals;
  if (!source) {
    await res.reply({
      content: "Intervals.icu is not wired up on this bot.",
      ephemeral: true,
    });
    return;
  }
  if (source.auth === "api_key") {
    await res.showModal(apiKeyModal(source.id));
    return;
  }
  if (!ctx.config.publicUrl) {
    await res.reply({
      content:
        "Intervals OAuth needs `PUBLIC_URL` (the public https origin of this bot).",
      ephemeral: true,
    });
    return;
  }
  const state = ctx.db.createOauthState(input.user.id, source.id);
  const url = source.authorizeUrl(
    state,
    oauthRedirectUri(ctx.config.publicUrl, source.id),
  );
  await res.reply({
    content: `Connect **Intervals.icu** (opens in browser):\n${url}\n\nActivities that arrived in Intervals via Strava do not fire instant webhooks; the 15-minute pull still catches them.`,
    ephemeral: true,
  });
}

async function handleConnectModal(
  ctx: AppContext,
  input: InteractionInput,
  res: Responder,
): Promise<void> {
  if (!input.name.startsWith("connect:")) {
    return;
  }
  const sourceId = input.name.slice("connect:".length);
  const source = ctx.sources[sourceId];
  if (source?.auth !== "api_key") {
    await res.reply({
      content: "Intervals.icu is not wired up on this bot.",
      ephemeral: true,
    });
    return;
  }
  const apiKey = (input.fields.api_key ?? "").trim();
  if (apiKey.length < 8) {
    await res.reply({
      content:
        "That doesn't look like an Intervals.icu API key. Copy it from Settings → Developer Settings.",
      ephemeral: true,
    });
    return;
  }

  await res.defer(true);
  ctx.db.join(input.user.id, input.user.name);
  try {
    const tokens = await source.verifyApiKey(apiKey);
    ctx.db.upsertSourceAccount({
      discordId: input.user.id,
      name: input.user.name,
      source: source.id,
      ...tokens,
    });
  } catch (error) {
    console.error("[connect]", source.id, error);
    await res.edit({
      content:
        "Intervals.icu rejected that key. In [intervals.icu](https://intervals.icu/) go to **Settings → Developer Settings**, copy the API key, and tap **Link Intervals.icu** again. Don't paste it in the channel.",
    });
    return;
  }

  let posted = 0;
  try {
    const result = await ingestSource(ctx.db, source, {
      now: new Date(),
      timeZone: ctx.config.tz,
      lookbackHours: ctx.config.lookbackHours,
      weeklyTarget: ctx.config.weeklyTarget,
    });
    posted = result.notices.length;
    await postChannelMessages(
      ctx.discord,
      ctx.config.channelId,
      result.notices,
    );
  } catch (error) {
    console.error("[connect] ingest", source.id, error);
  }

  const logged =
    posted > 0
      ? ` Posted **${posted}** workout(s) from the last ${ctx.config.lookbackHours}h in the crew channel.`
      : ` No new workouts in the last ${ctx.config.lookbackHours}h (already posted, or Intervals has nothing yet).`;
  await res.edit({
    content: `Linked **Intervals.icu**.${logged} New sessions ping the crew channel within about 15 minutes (Garmin, Amazfit, Strava, or Apple Watch — as long as they show up on Intervals). Missed sync: \`/done\`.`,
  });
}

function apiKeyModal(sourceId: string): Modal {
  return {
    custom_id: `connect:${sourceId}`,
    title: "Intervals.icu API key",
    components: [
      {
        type: ComponentType.ActionRow,
        components: [
          {
            type: ComponentType.TextInput,
            custom_id: "api_key",
            label: "API key from Settings → Developer",
            style: TextInputStyle.Short,
            required: true,
            min_length: 8,
            max_length: 128,
            placeholder: "Paste your Intervals.icu API key",
          },
        ],
      },
    ],
  };
}

export async function handleReaction(
  ctx: AppContext,
  input: ReactionInput,
): Promise<void> {
  try {
    if (input.user.bot || input.emoji !== CHECK_EMOJI) {
      return;
    }
    if (
      input.channelId !== ctx.config.channelId ||
      input.guildId !== ctx.config.guildId
    ) {
      return;
    }
    const joined = ctx.db.join(input.user.id, input.user.name);
    const result = ctx.db.recordCheckin(input.user.id, input.user.name, null, {
      now: new Date(),
      timeZone: ctx.config.tz,
      source: "manual",
    });
    if (!result.created) {
      return;
    }
    const profile = ctx.db.getUser(input.user.id);
    await ctx.discord.send(input.channelId, {
      content: `Logged **${input.user.name}** — **${result.checkinsThisWeek}/${profile?.weeklyTarget ?? ctx.config.weeklyTarget}** this week.`,
    });
    if (!joined.already && ctx.db.needsIntervals(input.user.id)) {
      await postOnboardWelcome(
        ctx.discord,
        ctx.config.channelId,
        onboardWelcomeChannel(input.user.id),
      );
    }
  } catch (error) {
    console.error("[reaction]", error);
  }
}
