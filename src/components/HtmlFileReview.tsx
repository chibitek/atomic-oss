import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

export const isHtmlFile = (path: string) => /\.html?$/i.test(path);

export function HtmlReviewFrame({ html, name }: { html: string; name: string }) {
  // No scripts, app origin, forms, popups, or remote subresources in authored files.
  const policy = "default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'";
  return <iframe title={name} sandbox="" referrerPolicy="no-referrer"
    srcDoc={`<meta http-equiv="Content-Security-Policy" content="${policy}">${html}`}
    className="min-h-0 w-full flex-1 border-0 bg-white" />;
}

export function HtmlFileReview({ name, children, load }: {
  name: string; children?: ReactNode; load: (signal: AbortSignal) => Promise<Response>;
}) {
  const [open, setOpen] = useState(false);
  const [html, setHtml] = useState<string | null>(null);
  const [error, setError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const loader = useRef(load);
  loader.current = load;
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement;
    const element = dialog.current;
    const request = new AbortController();
    element?.showModal();
    setHtml(null);
    setError("");
    void loader.current(request.signal).then(async (response) => {
      const text = await response.text();
      if (request.signal.aborted) return;
      const document = new DOMParser().parseFromString(text, "text/html");
      // A sandbox blocks script but not a document's automatic refresh navigation.
      document.querySelectorAll('meta[http-equiv], base').forEach((node) => node.remove());
      setHtml(document.documentElement.outerHTML);
    }).catch((reason: unknown) => {
      if (!request.signal.aborted) setError(reason instanceof Error ? reason.message : "Could not open this file.");
    });
    return () => {
      request.abort();
      element?.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, [open]);
  return <>
    <button type="button" onClick={() => setOpen(true)} aria-label={`Click to review ${name}`}
      className="inline-flex items-center gap-1 rounded px-1 text-accent underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
      {children} <span>Click to review</span>
    </button>
    {open && createPortal(<dialog ref={dialog} aria-label={`Review ${name}`} onCancel={() => setOpen(false)}
      className="m-auto h-[90dvh] w-[95vw] max-w-none rounded-2xl border border-hairline bg-panel p-0 text-ink shadow-2xl backdrop:bg-black/50">
      <div className="flex h-full flex-col">
        <header className="flex items-center justify-between gap-3 border-b border-hairline p-3">
          <h2 className="truncate font-semibold">{name}</h2>
          <button type="button" autoFocus onClick={() => setOpen(false)} className="rounded-lg bg-raised px-4 py-2">Close</button>
        </header>
        {error ? <p role="alert" className="p-4 text-danger">{error}</p>
          : html === null ? <p role="status" className="p-4">Loading preview…</p>
            : <HtmlReviewFrame html={html} name={name} />}
      </div>
    </dialog>, document.body)}
  </>;
}
