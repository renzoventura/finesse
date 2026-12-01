import {
  type DiscordRest,
  InteractionResponseType,
  InteractionType,
  MESSAGE_FLAG_EPHEMERAL,
} from "../discord/api.js";
import {
  type AppContext,
  handleInteraction,
  type InteractionInput,
  type Reply,
  type Responder,
} from "./handlers.js";

/** Discord drops interactions that are not acknowledged within 3 seconds. */
const AUTO_DEFER_MS = 2_200;

type RawUser = { id: string; username: string; global_name?: string | null };

type RawComponent = {
  type: number;
  custom_id?: string;
  value?: string;
  components?: RawComponent[];
  component?: RawComponent;
};

type RawInteraction = {
  type: number;
  token: string;
  application_id: string;
  guild_id?: string;
  channel_id?: string;
  member?: { user: RawUser };
  user?: RawUser;
  data?: {
    name?: string;
    custom_id?: string;
    options?: Array<{ name: string; value?: string | number | boolean }>;
    components?: RawComponent[];
  };
};

export async function verifyDiscordRequest(
  publicKeyHex: string,
  signatureHex: string | null,
  timestamp: string | null,
  body: string,
): Promise<boolean> {
  if (!signatureHex || !timestamp) {
    return false;
  }
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      hexToBytes(publicKeyHex),
      { name: "Ed25519" },
      false,
      ["verify"],
    );
    return await crypto.subtle.verify(
      "Ed25519",
      key,
      hexToBytes(signatureHex),
      new TextEncoder().encode(timestamp + body),
    );
  } catch {
    return false;
  }
}

export type HttpInteractionDeps = {
  ctx: AppContext;
  rest: DiscordRest;
  publicKey: string;
  isActive: () => boolean;
  waitUntil: (promise: Promise<unknown>) => void;
};

export async function handleHttpInteraction(
  deps: HttpInteractionDeps,
  request: Request,
): Promise<Response> {
  const body = await request.text();
  const valid = await verifyDiscordRequest(
    deps.publicKey,
    request.headers.get("x-signature-ed25519"),
    request.headers.get("x-signature-timestamp"),
    body,
  );
  if (!valid) {
    return new Response("Bad request signature", { status: 401 });
  }
  const interaction = JSON.parse(body) as RawInteraction;
  if (interaction.type === InteractionType.Ping) {
    return Response.json({ type: InteractionResponseType.Pong });
  }
  if (!deps.isActive()) {
    return Response.json(ephemeralMessage("Finesse is paused on this host."));
  }
  const input = toInput(interaction);
  if (!input) {
    return Response.json(ephemeralMessage("Unsupported interaction."));
  }

  const responder = createHttpResponder(deps, interaction, input);
  const work = handleInteraction(deps.ctx, input, responder.responder).catch(
    (error) => console.error("[interaction]", input.name, error),
  );
  deps.waitUntil(work);
  const timer = setTimeout(() => responder.autoDefer(), AUTO_DEFER_MS);
  const settled = work.then(() => {
    if (!responder.responder.acknowledged) {
      responder.respond(ephemeralMessage("Nothing to do here."));
    }
  });
  deps.waitUntil(settled);
  const first = await responder.first;
  clearTimeout(timer);
  return Response.json(first);
}

function ephemeralMessage(content: string) {
  return {
    type: InteractionResponseType.ChannelMessageWithSource,
    data: { content, flags: MESSAGE_FLAG_EPHEMERAL },
  };
}

function messageData(reply: Reply) {
  return {
    content: reply.content,
    components: reply.components ?? [],
    ...(reply.ephemeral ? { flags: MESSAGE_FLAG_EPHEMERAL } : {}),
  };
}

function createHttpResponder(
  deps: HttpInteractionDeps,
  interaction: RawInteraction,
  input: InteractionInput,
) {
  let resolveFirst: (value: unknown) => void = () => undefined;
  const first = new Promise<unknown>((resolve) => {
    resolveFirst = resolve;
  });
  let acknowledged = false;
  let autoDeferred = false;
  const webhook = `/webhooks/${interaction.application_id}/${interaction.token}`;

  const respond = (payload: unknown) => {
    if (acknowledged) {
      return false;
    }
    acknowledged = true;
    resolveFirst(payload);
    return true;
  };

  const editOriginal = (reply: Reply) =>
    deps.rest.request(
      "PATCH",
      `${webhook}/messages/@original`,
      { content: reply.content, components: reply.components ?? [] },
      false,
    );

  const responder: Responder = {
    get acknowledged() {
      return acknowledged;
    },
    async reply(reply) {
      if (
        respond({
          type: InteractionResponseType.ChannelMessageWithSource,
          data: messageData(reply),
        })
      ) {
        return;
      }
      if (reply.ephemeral || !autoDeferred) {
        await editOriginal(reply);
        return;
      }
      await deps.ctx.discord.send(
        input.channelId ?? deps.ctx.config.channelId,
        {
          content: reply.content,
          components: reply.components ?? [],
        },
      );
      await editOriginal({ content: "Posted in the channel." });
    },
    async defer(ephemeral) {
      respond({
        type: InteractionResponseType.DeferredChannelMessageWithSource,
        data: ephemeral ? { flags: MESSAGE_FLAG_EPHEMERAL } : {},
      });
    },
    async edit(reply) {
      await editOriginal(reply);
    },
    async followUp(reply) {
      await deps.rest.request("POST", webhook, messageData(reply), false);
    },
    async showModal(modal) {
      if (!respond({ type: InteractionResponseType.Modal, data: modal })) {
        throw new Error("Modal must be the first response");
      }
    },
  };

  return {
    first,
    responder,
    respond,
    autoDefer() {
      if (
        respond({
          type: InteractionResponseType.DeferredChannelMessageWithSource,
          data: { flags: MESSAGE_FLAG_EPHEMERAL },
        })
      ) {
        autoDeferred = true;
      }
    },
  };
}

function toInput(interaction: RawInteraction): InteractionInput | null {
  const rawUser = interaction.member?.user ?? interaction.user;
  if (!rawUser || !interaction.data) {
    return null;
  }
  const base = {
    guildId: interaction.guild_id ?? null,
    channelId: interaction.channel_id ?? null,
    user: { id: rawUser.id, name: rawUser.global_name || rawUser.username },
    options: {} as InteractionInput["options"],
    fields: {} as InteractionInput["fields"],
  };
  if (interaction.type === InteractionType.ApplicationCommand) {
    for (const opt of interaction.data.options ?? []) {
      if (opt.value !== undefined) {
        base.options[opt.name] = opt.value;
      }
    }
    return { ...base, kind: "command", name: interaction.data.name ?? "" };
  }
  if (interaction.type === InteractionType.MessageComponent) {
    return { ...base, kind: "button", name: interaction.data.custom_id ?? "" };
  }
  if (interaction.type === InteractionType.ModalSubmit) {
    collectFields(interaction.data.components ?? [], base.fields);
    return { ...base, kind: "modal", name: interaction.data.custom_id ?? "" };
  }
  return null;
}

function collectFields(
  components: RawComponent[],
  into: Record<string, string>,
): void {
  for (const component of components) {
    if (component.custom_id && typeof component.value === "string") {
      into[component.custom_id] = component.value;
    }
    if (component.components) {
      collectFields(component.components, into);
    }
    if (component.component) {
      collectFields([component.component], into);
    }
  }
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  if (!/^(?:[0-9a-f]{2})+$/i.test(hex)) {
    throw new Error("Invalid hex");
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}
