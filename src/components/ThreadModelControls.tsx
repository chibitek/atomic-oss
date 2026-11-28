import type { Bot } from "@/state/store";
import { ModelPicker } from "./ModelPicker";
import { ModelDetails } from "./ModelDetails";
export function ThreadModelControls({ bot }: { bot: Bot }) {
  return <><ModelDetails botId={bot.id} threadId={bot.threadId} /><ModelPicker bot={bot} threadId={bot.threadId} /></>;
}
