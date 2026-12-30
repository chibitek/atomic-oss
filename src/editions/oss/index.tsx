// Open-source edition UI stubs: removed chieOS features are replaced by calm,
// contextual, single-line notes linking to https://chieos.com.
import type { ReactNode } from "react";
import type { McpFeaturedServer } from "../../../shared/mcp-featured";
import { CHIEOS_NOTES } from "../../../shared/editions/oss/chieos-notes";
import { CHIEF_OF_STAFF_BUILTIN } from "../../../shared/chief-of-staff";
import type { MentionChoice } from "@/components/ComposerPickers";
import type { Bot } from "@/state/store";
import type { GoalRun } from "@/lib/composer-goal";
import { ChieosNote } from "./ChieosNote";

export interface TeamRoomSummary {
  id: string;
  title: string;
  kind?: "room" | "channel";
  unread?: number;
}

export const PAW_SYNC_SUPPORTED = false;

export function StikiSignInSettings() {
  return (
    <div className="rounded-xl border border-hairline/40 bg-card px-4 py-3">
      <ChieosNote note={CHIEOS_NOTES.signIn} />
    </div>
  );
}

/** Never show a sign-in nag in first-run setup in OSS. */
export function SetupSignInSection(_props: { desktop: boolean }): ReactNode {
  return undefined;
}

export function NexusMemorySettings() {
  return (
    <div className="rounded-xl border border-hairline/40 bg-card px-4 py-3">
      <ChieosNote note={CHIEOS_NOTES.memory} />
    </div>
  );
}

export function NexusImportOffer(): ReactNode {
  return null;
}

export function useTeamRoomsStatus() {
  return { enabled: false, rooms: [] as TeamRoomSummary[], unread: 0 };
}

export function TeamRoomsPage() {
  return (
    <div className="flex flex-1 items-center justify-center p-8">
      <ChieosNote note={CHIEOS_NOTES.rooms} />
    </div>
  );
}

export function SidebarChannelsView(_props: { rooms: TeamRoomSummary[]; query: string; density?: string }) {
  return (
    <div className="px-3 py-4">
      <ChieosNote note={CHIEOS_NOTES.rooms} />
    </div>
  );
}

export function ShareToTeamRoomButton(_props: Record<string, unknown>): ReactNode {
  return null;
}

export function ChieosMcpShelf(_props: { featuredCard: (server: McpFeaturedServer) => ReactNode }) {
  return (
    <div className="mb-6" data-testid="marketplace-chieos-note">
      <ChieosNote note={CHIEOS_NOTES.mcpShelf} />
    </div>
  );
}

export function PawSyncNote() {
  return <ChieosNote note={CHIEOS_NOTES.pawSync} />;
}

export function TemplateGalleryChieosNote() {
  return <ChieosNote note={CHIEOS_NOTES.templatesBiggie} className="mt-4" />;
}

export function ChibiPersonaEditionNote({ builtin }: { builtin?: string }) {
  if (builtin !== CHIEF_OF_STAFF_BUILTIN) return null;
  return <ChieosNote note={CHIEOS_NOTES.persona} className="mt-2" />;
}

export interface ComposerChannel {
  id: string;
  name: string;
  placeholder: string;
  people: readonly { userId: string; name: string; isMe: boolean }[];
  bots: readonly { id: string; displayName: string; available: boolean }[];
  mine?: Bot;
  goalRun?: GoalRun;
  send(body: string, sendId: string, failed: () => void): void;
  onText?(text: string): void;
}

export function channelDraftId(roomId: string): string {
  return `room:${roomId}`;
}

export function channelMentionChoices(_input: Pick<ComposerChannel, "bots" | "people">): MentionChoice[] {
  return [];
}
