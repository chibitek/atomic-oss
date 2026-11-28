import { createRoot } from "react-dom/client";
import { StoreProvider } from "../state/store";
import { VaultSettings } from "../components/VaultSettings";
import { setLocale } from "../lib/i18n";
import "../styles.css";

setLocale("en");
createRoot(document.getElementById("root")!).render(<StoreProvider>
  <main className="min-h-screen bg-panel p-6 text-ink"><h1 className="mb-4 text-xl">Isolated Vault verification</h1><VaultSettings /></main>
</StoreProvider>);
