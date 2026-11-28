import { beforeEach, describe, expect, it, vi } from "vitest";
import { JoinDialog, teamRoomViewKind, type TeamRoomSummary } from "./TeamRoomsPage";

describe("shared room target routing", () => {
  const legacy: TeamRoomSummary = { id: "legacy", title: "Planning", isOwner: false, crossCompany: false, companies: [], unread: 0, archived: false, lastMessageAt: null };
  const rooms: TeamRoomSummary[] = [legacy, { ...legacy, id: "channel", kind: "channel" }];
  it("opens notification targets in their stored list regardless of the current list", () => {
    expect(teamRoomViewKind(rooms, "channel", "room")).toBe("channel");
    expect(teamRoomViewKind(rooms, "legacy", "channel")).toBe("room");
  });
  it("preserves the requested list while rooms load or when no target is selected", () => {
    expect(teamRoomViewKind([], "channel", "channel")).toBe("channel");
    expect(teamRoomViewKind(rooms, null, "channel")).toBe("channel");
  });
});


const hooks = vi.hoisted(() => ({ slots: [] as unknown[], index: 0 }));
vi.mock("react", async original => ({ ...await original<typeof import("react")>(),
  useState: (initial: unknown) => {
    const i = hooks.index++;
    if (!(i in hooks.slots)) hooks.slots[i] = initial;
    return [hooks.slots[i], (value: unknown) => { hooks.slots[i] = value; }];
  },
  useRef: (initial: unknown) => {
    const i = hooks.index++;
    if (!(i in hooks.slots)) hooks.slots[i] = { current: initial };
    return hooks.slots[i];
  },
  useCallback: (callback: unknown) => callback,
  useEffect: () => {},
}));
vi.mock("@/state/store", () => ({ api: vi.fn(), ApiError: class extends Error {} }));
import { api } from "@/state/store";
import { Children, isValidElement, type ReactNode, type ReactElement } from "react";
import { t } from "@/lib/i18n";
type Node = ReactElement<{ children?: ReactNode; onChange?: (event: { target: { value: string } }) => void; onClick?: () => void }>;
function nodes(value: ReactNode): Node[] {
  if (!isValidElement(value)) return [];
  const node = value as Node;
  return [node, ...Children.toArray(node.props.children).flatMap(nodes)];
}
const renderJoin = () => {
  hooks.index = 0;
  return nodes(JoinDialog({ initialLink: "first", onClose: vi.fn(), onJoined: vi.fn() }));
};
const click = (label: string) => renderJoin().find(node => node.type === "button" && node.props.children === label)?.props.onClick?.();
const change = (value: string) => renderJoin().find(node => node.type === "input")!.props.onChange!({ target: { value } });
const response = { room: { id: "room", title: "Planning" }, invited_by: null, members: [], bots: [], cross_company: false, companies: [], can_join: true };
const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

beforeEach(() => { hooks.slots = []; hooks.index = 0; vi.mocked(api).mockReset(); });
describe("invite preview binding", () => {
  it("removes the join action when the previewed link changes", async () => {
    vi.mocked(api).mockResolvedValue(response);
    click(t("teamRooms.join.preview"));
    await flush();
    expect(renderJoin().some(node => node.props.children === t("teamRooms.join.join"))).toBe(true);
    change("second");
    expect(renderJoin().some(node => node.props.children === t("teamRooms.join.join"))).toBe(false);
    expect(api).toHaveBeenCalledTimes(1);
  });
  it("joins with the exact link whose preview was accepted", async () => {
    vi.mocked(api).mockResolvedValueOnce(response).mockResolvedValueOnce({ roomId: "room", kind: "channel" });
    click(t("teamRooms.join.preview"));
    await flush();
    click(t("teamRooms.join.join"));
    await flush();
    expect(api).toHaveBeenLastCalledWith("/api/team-rooms/join", { method: "POST", body: JSON.stringify({ link: "first" }) });
  });
  it("ignores a preview response that arrives after the input changed", async () => {
    let resolve!: (value: unknown) => void;
    vi.mocked(api).mockReturnValue(new Promise(done => { resolve = done; }));
    click(t("teamRooms.join.preview"));
    change("second");
    resolve(response);
    await flush();
    expect(renderJoin().some(node => node.props.children === t("teamRooms.join.join"))).toBe(false);
  });
});
