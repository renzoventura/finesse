import { ButtonStyle, type Component, ComponentType } from "../discord/api.js";

export const ONBOARD = {
  link: "onboard:link",
  watch: "onboard:watch",
  later: "onboard:later",
} as const;

export const CONNECT_SNOOZE_MS = 2 * 24 * 60 * 60 * 1000;
export const CONNECT_NUDGE_GAP_MS = 20 * 60 * 60 * 1000;

export function onboardButtons(): Component {
  return {
    type: ComponentType.ActionRow,
    components: [
      {
        type: ComponentType.Button,
        custom_id: ONBOARD.link,
        label: "Link Intervals.icu",
        style: ButtonStyle.Primary,
      },
      {
        type: ComponentType.Button,
        custom_id: ONBOARD.watch,
        label: "How to connect a watch",
        style: ButtonStyle.Secondary,
      },
      {
        type: ComponentType.Button,
        custom_id: ONBOARD.later,
        label: "I'll use /done for now",
        style: ButtonStyle.Secondary,
      },
    ],
  };
}
