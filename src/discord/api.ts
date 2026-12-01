const API = "https://discord.com/api/v10";
const USER_AGENT = "FinesseBot (https://github.com/renzoventura/finesse, 0.1)";

export const ComponentType = {
  ActionRow: 1,
  Button: 2,
  TextInput: 4,
} as const;

export const ButtonStyle = {
  Primary: 1,
  Secondary: 2,
  Success: 3,
} as const;

export const TextInputStyle = { Short: 1 } as const;

export const OptionType = {
  String: 3,
  Integer: 4,
} as const;

export const InteractionType = {
  Ping: 1,
  ApplicationCommand: 2,
  MessageComponent: 3,
  ModalSubmit: 5,
} as const;

export const InteractionResponseType = {
  Pong: 1,
  ChannelMessageWithSource: 4,
  DeferredChannelMessageWithSource: 5,
  Modal: 9,
} as const;

export const MESSAGE_FLAG_EPHEMERAL = 64;

export type Component = Record<string, unknown>;

export type MessagePayload = {
  content?: string;
  components?: Component[];
  flags?: number;
};

/** Outbound Discord calls that work the same with or without a gateway connection. */
export type DiscordOut = {
  send(channelId: string, payload: MessagePayload): Promise<void>;
  dm(userId: string, payload: MessagePayload): Promise<void>;
};

export type DiscordRest = DiscordOut & {
  request<T = unknown>(
    method: string,
    path: string,
    body?: unknown,
    auth?: boolean,
  ): Promise<T>;
};

export class DiscordApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
    path: string,
  ) {
    super(`Discord ${status} on ${path}: ${body.slice(0, 300)}`);
  }
}

export function createDiscordRest(
  token: string,
  fetchImpl: typeof fetch = fetch,
): DiscordRest {
  async function request<T>(
    method: string,
    path: string,
    body?: unknown,
    auth = true,
  ): Promise<T> {
    for (let attempt = 0; ; attempt += 1) {
      const headers: Record<string, string> = { "User-Agent": USER_AGENT };
      if (auth) {
        headers.Authorization = `Bot ${token}`;
      }
      if (body !== undefined) {
        headers["Content-Type"] = "application/json";
      }
      const response = await fetchImpl(`${API}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (response.status === 429 && attempt < 2) {
        const retry = (await response.json().catch(() => ({}))) as {
          retry_after?: number;
        };
        await sleep(Math.min((retry.retry_after ?? 1) * 1000, 5000));
        continue;
      }
      const text = await response.text();
      if (!response.ok) {
        throw new DiscordApiError(response.status, text, path);
      }
      return (text ? JSON.parse(text) : undefined) as T;
    }
  }

  return {
    request,
    async send(channelId, payload) {
      await request("POST", `/channels/${channelId}/messages`, payload);
    },
    async dm(userId, payload) {
      const channel = await request<{ id: string }>(
        "POST",
        "/users/@me/channels",
        { recipient_id: userId },
      );
      await request("POST", `/channels/${channel.id}/messages`, payload);
    },
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
