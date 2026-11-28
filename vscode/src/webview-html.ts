// The chat webview's static markup, shared by ChatPanel and the render check.

const ICON = {
  back: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10.5 3 5.5 8l5 5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  plus: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3v10M3 8h10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
  send: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 13V3.5M3.5 8 8 3.5 12.5 8" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  mic: '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5.75" y="1.75" width="4.5" height="8" rx="2.25" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>',
  history: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5.75" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 4.75V8l2.25 1.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  slash: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10.5 2.5 5.5 13.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
  stop: '<svg class="stop-icon" viewBox="0 0 16 16" aria-hidden="true"><rect x="4.25" y="4.25" width="7.5" height="7.5" rx="1.5" fill="currentColor"/></svg>',
  close: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4.5 4.5 7 7m0-7-7 7" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>',
  chevron: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4.5 6.5 3.5 3.5 3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};

/** Static markup only; everything from Atomic is added by the script with textContent.
 * `welcome` is the escaped welcome section (welcome.ts), shown while there is no conversation. */
export const chatBody = (welcome = "") => `<div id="app">
<header id="chat-header">
  <button id="back" class="icon-button" type="button" aria-label="Back to chats" title="Back to chats">${ICON.back}</button>
  <h1 id="title"></h1>
  <button id="history-button" class="icon-button" type="button" aria-label="Chats" title="Chats">${ICON.history}</button>
  <button id="new-chat" class="icon-button" type="button" aria-label="New chat" title="New chat">${ICON.plus}</button>
</header>
<div id="notice" role="status" hidden><span>Connect this editor in Atomic: Settings &gt; Connected assistants &gt; Code editors.</span><button id="notice-open" type="button" class="link-button">Open Atomic</button></div>
<main id="scroller">
  <section id="home" aria-labelledby="title" hidden>
    <div class="home-head"><button id="scope" type="button" class="link-button"></button></div>
    <ul id="history" role="list"></ul>
    <p id="history-empty" class="muted" hidden></p>
  </section>
  ${welcome}
  <section id="thread" hidden>
    <div id="synced" role="note" hidden><span>Synced with Atomic · continue in the app or on your phone</span><button id="synced-open" type="button" class="link-button">Open in Atomic</button><button id="synced-close" class="icon-button" type="button" aria-label="Dismiss" title="Dismiss">${ICON.close}</button></div>
    <p id="more" class="muted center" hidden>Earlier messages are in Atomic.</p>
    <div id="intro" hidden><div id="intro-title"></div><div id="intro-sub" class="muted"></div></div>
    <div id="messages" role="log" aria-live="polite" aria-relevant="additions"></div>
    <div id="tail"></div>
  </section>
</main>
<button id="new-pill" type="button" hidden>&#8595; New messages</button>
<form id="composer" autocomplete="off">
  <ul id="queue" role="list" aria-label="Queued messages" hidden></ul>
  <div id="box">
    <ul id="chips" role="list" aria-label="Attached files" hidden></ul>
    <textarea id="input" rows="1" aria-label="Message" role="combobox" aria-autocomplete="list" aria-controls="slash-menu" aria-expanded="false"></textarea>
    <div class="row">
      <button id="attach" class="icon-button" type="button" aria-haspopup="menu" aria-expanded="false" aria-label="Attach files" title="Attach files">${ICON.plus}</button>
      <button id="slash" class="icon-button" type="button" aria-haspopup="listbox" aria-label="Commands" title="Commands (/)">${ICON.slash}</button>
      <button id="bot-chip" class="chip-button" type="button" aria-haspopup="menu" aria-expanded="false"><span id="bot-chip-name"></span>${ICON.chevron}</button>
      <span class="spacer"></span>
      <button id="mic" class="icon-button" type="button" aria-pressed="false" aria-label="Dictate (Cmd+D)" title="Dictate">${ICON.mic}</button>
      <button id="send" type="submit" aria-label="Send">${ICON.send}${ICON.stop}<span class="spinner" aria-hidden="true"></span></button>
    </div>
  </div>
  <p id="composer-note" role="status" hidden></p>
</form>
<div id="menu" role="menu" hidden></div>
<ul id="slash-menu" role="listbox" aria-label="Commands" hidden></ul>
<div id="lightbox" role="dialog" aria-modal="true" aria-label="Image" hidden><img id="lightbox-image" alt=""><button id="lightbox-close" class="icon-button" type="button" aria-label="Close" title="Close (Esc)">${ICON.close}</button></div>
<div id="drop-hint" aria-hidden="true" hidden>Drop images to attach</div>
</div>`;
