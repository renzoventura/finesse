import {
  type Interaction,
  MessageFlags,
  type MessageReaction,
  type PartialMessageReaction,
  type PartialUser,
  type User,
} from "discord.js";
import {
  type AppContext,
  handleInteraction,
  handleReaction,
  type InteractionInput,
  type Reply,
  type Responder,
} from "./handlers.js";

/** Bridges discord.js gateway events onto the runtime-agnostic handlers. */
export function createGatewayHandlers(
  ctx: AppContext,
  isActive: () => boolean = () => true,
) {
  return {
    onInteraction: async (interaction: Interaction) => {
      if (!isActive()) {
        return;
      }
      const input = toInput(interaction);
      if (!input || !interaction.isRepliable()) {
        return;
      }
      await handleInteraction(ctx, input, gatewayResponder(interaction));
    },
    onReaction: async (
      reaction: MessageReaction | PartialMessageReaction,
      user: User | PartialUser,
    ) => {
      if (!isActive()) {
        return;
      }
      try {
        if (reaction.partial) {
          await reaction.fetch();
        }
        const fullUser = await user.fetch();
        await handleReaction(ctx, {
          emoji: reaction.emoji.name,
          channelId: reaction.message.channelId,
          guildId: reaction.message.guildId,
          user: {
            id: fullUser.id,
            name: fullUser.displayName,
            bot: fullUser.bot,
          },
        });
      } catch (error) {
        console.error("[reaction]", error);
      }
    },
  };
}

function toInput(interaction: Interaction): InteractionInput | null {
  const base = {
    guildId: interaction.guildId,
    channelId: interaction.channelId,
    user: { id: interaction.user.id, name: interaction.user.displayName },
    options: {} as InteractionInput["options"],
    fields: {} as InteractionInput["fields"],
  };
  if (interaction.isChatInputCommand()) {
    for (const opt of interaction.options.data) {
      if (opt.value !== undefined) {
        base.options[opt.name] = opt.value;
      }
    }
    return { ...base, kind: "command", name: interaction.commandName };
  }
  if (interaction.isButton()) {
    return { ...base, kind: "button", name: interaction.customId };
  }
  if (interaction.isModalSubmit()) {
    for (const field of interaction.fields.fields.values()) {
      if ("value" in field && typeof field.value === "string") {
        base.fields[field.customId] = field.value;
      }
    }
    return { ...base, kind: "modal", name: interaction.customId };
  }
  return null;
}

function gatewayResponder(
  interaction: Extract<Interaction, { reply: unknown }>,
): Responder {
  const message = (reply: Reply) => ({
    content: reply.content,
    components: reply.components as never,
    ...(reply.ephemeral ? { flags: MessageFlags.Ephemeral as const } : {}),
  });
  return {
    get acknowledged() {
      return interaction.deferred || interaction.replied;
    },
    async reply(reply) {
      await interaction.reply(message(reply));
    },
    async defer(ephemeral) {
      await interaction.deferReply(
        ephemeral ? { flags: MessageFlags.Ephemeral } : {},
      );
    },
    async edit(reply) {
      await interaction.editReply({
        content: reply.content,
        components: reply.components as never,
      });
    },
    async followUp(reply) {
      await interaction.followUp(message(reply));
    },
    async showModal(modal) {
      if (!("showModal" in interaction)) {
        throw new Error("This interaction cannot open a modal");
      }
      await interaction.showModal(modal as never);
    },
  };
}
