/** True while an input method is choosing a character. WebKit delivers the
 * confirming Enter after compositionend, with only keyCode 229 to tell. */
export function imeComposing(event: Pick<KeyboardEvent, "isComposing" | "keyCode">): boolean {
  return event.isComposing || event.keyCode === 229;
}
