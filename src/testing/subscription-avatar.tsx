import { useState } from "react";
import { createRoot } from "react-dom/client";
import { api, StoreProvider } from "../state/store";
import { AvatarImageGenerator } from "../components/AvatarImageGenerator";
import "../styles.css";

function Preview() {
  const [generating, setGenerating] = useState(false);
  const [image, setImage] = useState("");
  const [error, setError] = useState("");
  return <main className="bg-panel p-6 text-ink"><h1>Isolated avatar verification</h1>
    <AvatarImageGenerator botLabel="Scout" disabled={false} generating={generating} onSavingChange={() => {}}
      onGenerate={async (prompt, source) => {
        setGenerating(true); setError("");
        try { const result = await api<{ dataUrl: string }>("/api/avatar-fixture", { method: "POST", body: JSON.stringify({ prompt, source }) }); setImage(result.dataUrl); }
        catch { setError("Generation failed"); }
        finally { setGenerating(false); }
      }} />
    {image && <img src={image} alt="Generated fixture avatar" />}{error && <p role="alert">{error}</p>}
  </main>;
}
createRoot(document.getElementById("root")!).render(<StoreProvider><Preview /></StoreProvider>);
