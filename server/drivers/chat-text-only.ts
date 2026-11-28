// A text-only model behind an OpenAI-compatible endpoint refuses any request
// that carries an image part. Z.ai's GLM-5.3 answers HTTP 400
// "messages.content.type is invalid, allowed values: ['text']", so a turn
// failed on the first screenshot a tool returned, or the first image the
// person attached. These endpoints list their models by id alone
// (GET /models), so nothing says beforehand which ones can see: the refusal
// is the signal. The request goes out once more with a short note in place
// of each image, and the endpoint and model are remembered for the life of
// the process, so later requests are text-only from the start.
import type { ChatContentPart } from "./chat-images.ts";

type Content = string | ChatContentPart[] | null;

export const IMAGE_OMITTED_NOTE = "[Image omitted: this model reads text only, so it cannot see the image.]";

/** What providers say when a model takes text parts only. */
const REFUSALS: readonly RegExp[] = [
  // Z.ai (GLM-5.3, 2026-11)
  /content\.type\b[^\n]{0,80}\ballowed values?\s*:\s*\[\s*['"]text['"]\s*\]/i,
  // OpenAI: "Invalid content type. image_url is only supported by certain models."
  /\bimage_url\b[^\n]{0,80}\b(?:only supported|not supported|unsupported)\b/i,
  // llama.cpp, vLLM, Mistral and others, in their several wordings
  /\b(?:does not|doesn't|do not|cannot|can't) (?:support|accept|process|handle) (?:image inputs?|images|vision|multimodal)\b/i,
  /\b(?:image|vision|multimodal) (?:input|inputs|content) (?:is|are) not supported\b/i,
];

const textOnly = new Set<string>();
const keyOf = (apiUrl: string, model: string): string => `${apiUrl}\n${model}`;

export function hasImageParts(messages: ReadonlyArray<{ content: Content }>): boolean {
  return messages.some((message) => Array.isArray(message.content) && message.content.some((part) => part.type === "image_url"));
}

/** Whether a refused request (HTTP status and body) was refused for its image parts. */
export function isImagePartRefusal(status: number, body: string): boolean {
  return (status === 400 || status === 415 || status === 422) && REFUSALS.some((pattern) => pattern.test(body.slice(0, 4_000)));
}

/** The same messages with a note where each image was. Content that held an
 * image becomes one string, which every text-only endpoint accepts. */
export function withoutImages<Message extends { content: Content }>(messages: readonly Message[]): Message[] {
  return messages.map((message) => {
    if (!Array.isArray(message.content) || !message.content.some((part) => part.type === "image_url")) return message;
    const text = message.content.map((part) => (part.type === "text" ? part.text : IMAGE_OMITTED_NOTE)).join("\n");
    return { ...message, content: text };
  });
}

/** What to send this endpoint and model: the messages as they are, or without
 * images once the model is known to read text only. */
export function sendableMessages<Message extends { content: Content }>(apiUrl: string, model: string, messages: Message[]): Message[] {
  return textOnly.has(keyOf(apiUrl, model)) && hasImageParts(messages) ? withoutImages(messages) : messages;
}

/** Called with a refused request. True when it carried images and was refused
 * for them: the model is remembered as text-only and the caller sends again. */
export function learnTextOnly(apiUrl: string, model: string, status: number, body: string, sent: ReadonlyArray<{ content: Content }>): boolean {
  if (!hasImageParts(sent) || !isImagePartRefusal(status, body)) return false;
  textOnly.add(keyOf(apiUrl, model));
  return true;
}

/** Tests only. */
export function forgetTextOnlyModels(): void {
  textOnly.clear();
}
