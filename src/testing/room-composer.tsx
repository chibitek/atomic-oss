// A Channel with its message box, on fixture data.
import { useEffect } from "react";
import { createRoot } from "react-dom/client";
import { DesktopCapabilitiesProvider } from "../components/DesktopCapabilities";
import { TeamRoomsPage } from "../components/TeamRoomsPage";
import { applySkin } from "../lib/skins";
import { StoreProvider, useStore } from "../state/store";
import "../styles.css";

function Fixture() {
  const { dispatch } = useStore();
  useEffect(() => dispatch({ type: "showTeamRooms", kind: "channel" }), [dispatch]);
  return <div className="flex h-dvh bg-app text-ink"><TeamRoomsPage /></div>;
}
applySkin("midnight");
createRoot(document.getElementById("root")!).render(
  <StoreProvider><DesktopCapabilitiesProvider><Fixture /></DesktopCapabilitiesProvider></StoreProvider>,
);
