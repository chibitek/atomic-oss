// Content-Security-Policy for the built app UI (index.html). The renderer
// shows model output and, in the desktop app, holds the preload bridge, so a
// sanitizer bug must not become script execution. Everything is 'self' unless
// a line below says why not:
//
// script-src  'wasm-unsafe-eval': Shiki's Oniguruma engine is WebAssembly.
//             https://www.youtube.com: Watch-Along loads the official IFrame
//             Player API (src/lib/youtube-iframe.ts). No 'unsafe-inline', no
//             'unsafe-eval'.
// style-src   'unsafe-inline': React style attributes, and the inline styles
//             Shiki, Mermaid and KaTeX emit. Styles cannot reach the bridge.
// img-src     data:/blob: for avatars, attachment previews and screen frames;
//             https:/http: because a message may embed a remote image.
// media-src   blob:/data: for speech playback and attachment previews.
// font-src    data: for fonts inlined by the bundled stylesheets.
// connect-src data:/blob: because avatar drafts and previews are read back
//             with fetch(). No remote origin: the UI only talks to its harness.
// worker-src  blob: for library workers created from a blob URL.
// frame-src   the bundled handbook ('self') and the Watch-Along player.
//
// frame-ancestors is ignored in a <meta> policy, so it is not listed here.
export const APP_CSP_DIRECTIVES: ReadonlyArray<readonly [string, string]> = [
  ["default-src", "'self'"],
  ["script-src", "'self' 'wasm-unsafe-eval' https://www.youtube.com"],
  ["style-src", "'self' 'unsafe-inline'"],
  ["img-src", "'self' data: blob: https: http:"],
  ["media-src", "'self' data: blob:"],
  ["font-src", "'self' data:"],
  ["connect-src", "'self' data: blob:"],
  ["worker-src", "'self' blob:"],
  ["frame-src", "'self' https://www.youtube-nocookie.com"],
  ["object-src", "'none'"],
  ["base-uri", "'self'"],
  ["form-action", "'self'"],
];

export const APP_CSP = APP_CSP_DIRECTIVES.map(([name, value]) => `${name} ${value}`).join("; ");

/** Vite plugin: stamp the policy into the built index.html. Build only: the
 * dev server injects an inline React Refresh preamble and an HMR websocket
 * that this policy rightly refuses. */
export function appCspPlugin() {
  return {
    name: "atomic-app-csp",
    apply: "build" as const,
    transformIndexHtml() {
      return [{ tag: "meta", attrs: { "http-equiv": "Content-Security-Policy", content: APP_CSP }, injectTo: "head-prepend" as const }];
    },
  };
}
