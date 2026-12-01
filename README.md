# Finesse

A Discord bot that keeps a small training crew honest. People log a session with `/done` or ✅, Garmin (and friends) can check in automatically, and the channel pings when someone trains.

Product: [docs/prd.md](docs/prd.md). How it is built: [docs/architecture.md](docs/architecture.md). **Crew (Garmin / Apple / Amazfit / Strava):** [docs/crew-setup.md](docs/crew-setup.md).

## What it does

- **One crew channel.** Check-ins, workout pings, the 19:00 daily board, and the Sunday recap all live there.
- **3× per week, one day each.** A second session the same local day still announces in chat; it does not become 2/3 until a new calendar day (`TZ`, default `Australia/Sydney`).
- **Auto from watches.** `/connect` links [Intervals.icu](https://intervals.icu/). Garmin, Amazfit, Strava, and Apple Watch all sync **into Intervals** (not into Finesse). Indoor / missed sync: `/done`. Friends: [crew setup](docs/crew-setup.md).
- **Every new workout pings the channel.** Details first (type, name, distance, time, plus warmup/intervals/cooldown, pace, HR, power when Intervals has them), weekly count after:

  ```
  <@you> just worked out: **Run — Melbourne - Lily long run · 15.0 km · 1h 23m 4s**
  Pace 5:32/km · HR 169 (max 187)
  Warm-up
  1 · 5m 24s · 1.0 km · 146 bpm
  Workout
  3 · 5m 24s · 1.0 km · 165 bpm
  Recovery
  8 · 6m 16s · 1.0 km · 166 bpm
  Cool-down
  14 · 5m 59s · 1.0 km · 158 bpm
  **1/3** this week
  ```

  The same activity is not posted twice. Pull every 15 minutes, plus once when the process starts. Garmin → Intervals webhooks are near-instant once an OAuth app is approved.
- **Private coach (optional).** `/setup` then `/coach`. Only the asker sees the reply. Gemini if `GEMINI_API_KEY` is set; Sunday falls back to a template if it is not.

```mermaid
flowchart TB
  subgraph watches [Watches]
    Garmin
    Apple[Apple Watch]
    Amazfit
    StravaFeed[Strava]
  end

  Garmin --> Intervals[Intervals.icu]
  Amazfit --> Intervals
  Apple -->|"HealthFit or Strava"| Intervals
  StravaFeed --> Intervals

  subgraph process [Finesse — one Node process]
    Gateway[discord.js]
    Cron["cron: 15m pull, boot ingest"]
    HTTP["Hono: /health, OAuth, webhooks"]
    DB[(SQLite)]
    LLM[Gemini — optional]
  end

  Intervals -->|"poll + Garmin webhook"| HTTP
  Cron --> Intervals
  HTTP --> DB
  Cron --> DB
  Gateway --> DB
  DB --> Channel[Crew channel]
  Gateway --> Channel
  Gateway --> LLM
```

## For the crew

Paste this in Discord. Full walkthrough: [docs/crew-setup.md](docs/crew-setup.md). Never paste the API key in chat — `/connect` or the **Link Intervals.icu** button opens a private popup.

`/join` walks a new member through that flow and posts it in the crew channel. Until they link, Finesse DMs them (or pings the channel if DMs are off) around 10:00 local time. `/done` and `/status` keep a private reminder unless they tap **I'll use /done for now** (quiet for 2 days).

```
Crew setup (auto check-in)

1. Make a free Intervals.icu account: https://intervals.icu/signup
2. Connect your watch at https://intervals.icu/settings
   • Garmin → Garmin Connect, tick download activities
   • Amazfit → Amazfit / Zepp, tick download workouts (same Zepp account as the phone app)
   • Strava (or Apple Watch via Strava) → Strava, tick download activities
   • Apple Watch without Strava → HealthFit app → Intervals.icu, auto-upload workouts
3. Confirm a recent session is on your Intervals calendar
4. Settings → Developer Settings → copy API key
5. In this channel: `/join` or `/connect`, or tap **Link Intervals.icu** — paste the key in the popup (not in chat)
6. Next workout should ping here within ~15 minutes. If it never syncs: /done
```

## You set this up

The repo is the bot. Discord and hosting accounts have to come from you.

### 1. Node.js

LTS 22.12+ (24 is fine). `node -v`. This repo has `.nvmrc`; if you use nvm: `nvm use`.

### 2. Discord application

1. [Discord Developer Portal](https://discord.com/developers/applications) → New Application → **Finesse**.
2. Bot → Add Bot → Reset Token → `DISCORD_TOKEN`.
3. General Information → Application ID → `DISCORD_CLIENT_ID`.
4. Privileged Gateway Intents: leave them **off**.
5. OAuth2 → URL Generator:
   - Scopes: `bot`, `applications.commands`
   - Permissions: View Channel, Send Messages, Read Message History, Add Reactions, Use Application Commands
6. Open the generated URL, invite the bot into the crew server.

Invite URL if you prefer to paste `CLIENT_ID` yourself:

```
https://discord.com/oauth2/authorize?client_id=CLIENT_ID&permissions=2147546320&scope=bot%20applications.commands
```

### 3. Server IDs

Discord Settings → Advanced → Developer Mode. Then copy IDs:

| Copy from | Env |
|---|---|
| Server (right-click the server name) | `DISCORD_GUILD_ID` |
| The one crew channel | `CHANNEL_ID` |

Use an existing channel or create one (e.g. `#finesse`). Check-ins, nudges, workout pings, and the Sunday summary all live there.

### 4. Env file

```bash
cp .env.example .env
```

Paste the token and IDs. Never commit `.env`.

### 5. Run locally

```bash
pnpm install
pnpm test
pnpm dev
```

In the crew channel: `/join`, `/done chest day`, or react ✅ on a message. `/daily` posts the crew board; `/week` posts the recap. `/status` is private. `/setup` then `/coach` if Gemini is configured. `/connect` to link Intervals.icu. Send friends [docs/crew-setup.md](docs/crew-setup.md).

Cron does not fire if this laptop sleeps. Use Railway for the real crew.

### 6. Railway (always-on)

1. New project from [github.com/renzoventura/finesse](https://github.com/renzoventura/finesse).
2. Set the same env vars as `.env`.
3. Attach a volume, mount path `/data`.
4. Set `DATABASE_PATH=/data/finesse.sqlite`.
5. One replica only.

Without the volume, every deploy wipes streaks. The Dockerfile is there so `better-sqlite3` builds on Linux. Set `PUBLIC_URL` to the Railway https origin if you want Intervals OAuth or webhooks.

### 7. Cloudflare (free, optional)

The same bot also runs on the Cloudflare Workers free plan: one Durable Object holds the SQLite data, a Cron Trigger runs the 15-minute tick, and Discord sends slash commands and button presses to `/interactions` over HTTPS instead of the gateway. Differences from Railway: no ✅ reaction check-ins (Discord only delivers reactions over the gateway, so use `/done`), and the bot shows offline.

1. `npx wrangler login`, or set `CLOUDFLARE_API_TOKEN` from the **Edit Cloudflare Workers** template (plus `CLOUDFLARE_ACCOUNT_ID` if the token can't list accounts).
2. Discord ids and the app's public key are in `wrangler.jsonc`. Add the token: `npx wrangler secret put DISCORD_TOKEN` (and `GEMINI_API_KEY` for the coach).
3. `pnpm cf:deploy`. It starts **paused**; nothing posts until you switch to it.

### Switching hosts

Each host keeps an active flag in its own database. Only the active one runs the tick, answers commands, and accepts webhooks; the paused one keeps its data as a backup.

```bash
export RAILWAY_URL=https://finesse-production-d3d2.up.railway.app
export CLOUDFLARE_URL=https://finesse.<your-subdomain>.workers.dev
pnpm host:status
pnpm host:switch cloudflare   # or: pnpm host:switch railway
```

`host:switch` pauses both, copies every table from the live host to the other (checked row-for-row), points Discord's interactions endpoint at Cloudflare (or clears it for Railway's gateway), then activates the target. If any step fails it restores the old host. Scheduled posts carry their last-run date across, so a switch never repeats today's board. Add `--no-copy` to flip without moving data. Railway can be stopped once Cloudflare is live; start it again before switching back.

## Intervals.icu (auto check-in)

Two layers, both free:

1. **Poll (works today).** Each person follows [crew setup](docs/crew-setup.md): connect the watch **on Intervals.icu**, then `/connect` and paste their personal API key from Intervals **Settings → Developer Settings**. We ask Intervals on boot and every 15 minutes and post **each new workout** in the crew channel. Four HTTP calls per tick. No Intervals app review.
2. **Webhook (near-instant for Garmin).** Intervals only sends `ACTIVITY_UPLOADED` / `ACTIVITY_ANALYZED` to an **OAuth app** the athlete has authorized. Personal API keys cannot subscribe to pings. Strava-originated activities **never** fire webhooks (Intervals docs). Keep the 15-minute pull either way.

### Turn on webhooks

1. Host the bot on Railway (or anything with a public https URL). Laptop `localhost` cannot receive Garmin pings.
2. Logged into Intervals as the app owner, open [intervals.icu/oauth/apply](https://intervals.icu/oauth/apply). The app stays **Pending** until they approve it; OAuth `/connect` will not work until then. You can still copy client id/secret and set the webhook URL while pending.
3. Apply with:
   - Name: `Finesse`
   - Description: Discord accountability bot for a private training crew. Read-only activities so we can mark who trained that day.
   - Website: `https://github.com/renzoventura/finesse`
   - Logo: square PNG ≥ 128×128
   - Privacy policy: `https://github.com/renzoventura/finesse#privacy`
   - Redirect URI: `{PUBLIC_URL}/oauth/intervals/callback` (plus `http://localhost:3000/oauth/intervals/callback` for local)
4. When approved: **Settings → your app → Manage App**. Set webhook URL `{PUBLIC_URL}/webhooks/intervals`, pick a secret, enable **ACTIVITY_UPLOADED** and **ACTIVITY_ANALYZED**. Return body is ignored; we respond **200**.
5. Put `INTERVALS_CLIENT_ID`, `INTERVALS_CLIENT_SECRET`, `INTERVALS_WEBHOOK_SECRET`, and `PUBLIC_URL` in Railway env. Restart. Boot log should show `intervals: oauth+webhook`.
6. Each crew member runs `/connect` and authorizes Finesse with scope `ACTIVITY:READ`. That is what maps `athlete_id` on the ping to their Discord user. If they previously pasted an API key, they should `/connect` again after OAuth is live.
7. Instant webhooks need Garmin (or Amazfit) → Intervals.icu, not a Strava-only hop. Indoor / missed sync: `/done`.

Open [your PUBLIC_URL]/webhooks/intervals in a browser — it should say `ok` once the secret env is set.

## Gemini coach (optional)

Set `GEMINI_API_KEY` (and optionally `LLM_PROVIDER=gemini`, `GEMINI_MODEL`). `/setup` stores level, goal, and weekly target. `/coach` is ephemeral. Sunday 19:00 recap uses Gemini for one opening line when the key is present, otherwise the template in `src/templates.ts`. Set `LLM_PROVIDER=none` to turn the coach off.

## Privacy

Finesse is a private Discord bot. Linked Intervals.icu accounts are used only to see whether a crew member trained and to announce new workouts in the crew channel. We store athlete ids, OAuth/API tokens, and seen activity ids in SQLite on the host. We do not sell data, train models on it, or expose it outside the Discord server. Disconnect by regenerating the Intervals API key or revoking the Finesse app under Intervals settings.

## Plug-in points

- **LLM:** `src/llm/types.ts` (`LlmProvider`). Gemini is `src/llm/gemini.ts`. Set `LLM_PROVIDER=none` to turn the coach off.
- **Activity sources:** `src/sources/types.ts` (`ActivitySource`). Intervals.icu is the only source (API key, or OAuth when env is set). Watches sync into Intervals; Finesse never talks to Strava. Manual `/done` always works. A day counts once toward the week; `source_workouts` still pings every newly seen activity.

## Commands

- `/join` — opt in and start Intervals.icu setup
- `/done [note]` — log today (in the crew channel)
- `/status` — this week and streaks (only you see it)
- `/daily` — post the crew board in the channel (pings everyone)
- `/week` — post the weekly recap (who led run / gym / cycle / HIIT / …)
- `/setup` — level, goal, weekly target (feeds the coach)
- `/coach` — private session suggestion
- `/connect` — link Intervals.icu (API key, or OAuth when the app is approved)

✅ on a message in the crew channel logs a check-in for whoever reacted.

## Schedule (`Australia/Sydney` unless `TZ` is set)

One tick every 15 minutes (`src/jobs.ts`, same on Railway and Cloudflare):

- Every tick — roll any finished week into streaks, then pull Intervals; unseen workouts ping the crew channel
- From 10:00 — once a day, remind anyone who joined but has not linked Intervals.icu
- Garmin → Intervals webhook — same ping, if OAuth + `PUBLIC_URL` are configured
- Mon–Sat from 19:00 — `/daily` board once (everyone, sessions so far, who still needs days)
- Sun from 19:00 — `/week` recap once (how the week went, session list, leaders by workout kind)

Post immediately (needs a running bot, or `--dry` to print only):

```bash
pnpm post:summary
pnpm post:nudge
pnpm post:nudge -- --below 1
```

## Scripts

```bash
pnpm test      # db, streaks, ingest, Intervals, templates
pnpm lint      # Biome
pnpm build     # dist/ for Docker
```
