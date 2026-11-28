// The avatar beside "Thinking" while a bot works (TurnPresence). Chibi wears
// its animated mark there; every other bot keeps its own avatar.
import { BotAvatar, type BotAvatarProps } from "./Avatar";
import { AnimatedChibiMark } from "./AnimatedChibiMark";
import { CHIEF_OF_STAFF_BUILTIN } from "../../shared/chief-of-staff";

export const THINKING_AVATAR_SIZE = 36;

export function ThinkingAvatar({
  bot,
  state,
}: {
  bot: BotAvatarProps["bot"] & { builtin?: string };
  state: "thinking" | "working";
}) {
  if (bot.builtin === CHIEF_OF_STAFF_BUILTIN) return <AnimatedChibiMark size={THINKING_AVATAR_SIZE} />;
  // BotAvatar, not a bare MausAvatar: an uploaded profile image (and a
  // chosen mascot body) must match the sidebar row.
  return (
    <BotAvatar
      bot={bot}
      state={state}
      size={THINKING_AVATAR_SIZE}
      forward={false}
      lookAround={1}
      trackPointer={false}
    />
  );
}
