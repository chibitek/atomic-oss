import { useRef, useState } from "react";
import type { Bot } from "@/state/store";
import { ModelPicker } from "./ModelPicker";
import { ModelDetails } from "./ModelDetails";
export function ThreadModelControls({ bot }: { bot: Bot }) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  return <div ref={root}>
    <ModelPicker bot={bot} threadId={bot.threadId} onModelDetails={() => setDetailsOpen(true)} />
    {detailsOpen && <ModelDetails botId={bot.id} threadId={bot.threadId} onClose={() => {
      setDetailsOpen(false);
      root.current?.querySelector("button")?.focus();
    }} />}
  </div>;
}
