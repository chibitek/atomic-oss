// The question before a thread changes model. Two reasons to ask: the new
// provider resets approvals to Ask (shared/approval-mode.ts), and the new
// engine starts a fresh session that loses the old one's prompt cache and is
// caught up on the conversation (src/lib/model-catch-up.ts). One dialog says
// whichever apply.
import { ConfirmDialog } from "./ConfirmDialog";
import { t } from "@/lib/i18n";
import type { ModelSelection } from "@/state/store";

export interface PendingModelSwitch {
  botId: string;
  threadId: string;
  selection: ModelSelection;
  updateBotDefault: boolean;
  name: string;
  /** The new provider resets approvals to Ask. */
  ask: boolean;
  /** The thread has history and the engine changes: a new session catches up. */
  catchUp: boolean;
}

export function modelSwitchCopy(pending: PendingModelSwitch | null): { title: string; body: string; confirm: string } {
  const model = pending?.name ?? "";
  const catchUp = t("model.catchUp.body", { model });
  if (!pending?.ask) return { title: t("model.catchUp.title", { model }), body: catchUp, confirm: t("model.catchUp.confirm") };
  const ask = t(pending.updateBotDefault ? "model.providerSwitch.botBody" : "model.providerSwitch.threadBody", { model });
  return { title: t("model.providerSwitch.title"), body: pending.catchUp ? `${ask} ${catchUp}` : ask,
    confirm: t("model.providerSwitch.confirm") };
}

export function ModelSwitchConfirm({ pending, onCancel, onConfirm }: {
  pending: PendingModelSwitch | null;
  onCancel: () => void;
  onConfirm: (pending: PendingModelSwitch) => void;
}) {
  const copy = modelSwitchCopy(pending);
  return (
    <ConfirmDialog open={pending !== null} title={copy.title} body={copy.body} tone="neutral" confirmLabel={copy.confirm}
      onCancel={onCancel} onConfirm={() => { if (pending) onConfirm(pending); }} />
  );
}
