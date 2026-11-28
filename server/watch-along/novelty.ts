// Watch-Along novelty skip (spec, "Cost controls"): a window with too few new
// words, mostly music or silence, or heavy overlap with the windows before
// it gets no model call. Word counts and set overlap, no model.

/** Caption markers for sound that is not speech: [Music], (applause), ♪. */
const NON_SPEECH = /[[(](?:music|applause|laughter|laughs|silence|cheering|inaudible|no audio|background noise|sound effects?)[\])]|[♪♫]+/gi;

const STOPWORDS = new Set(`
a about above after again all also am an and any are as at be because been before being below between both but by can
could did do does doing down during each few for from further had has have having he her here hers him his how i if in
into is it its itself just let like me more most my no nor not now of off on once only or other our ours out over own
really right same she should so some such than that the their theirs them then there these they this those through to
too um uh under until up very was we were what when where which while who whom why will with would yeah you your yours
okay ok gonna wanna kind sort thing things going get got go see know think say said one actually basically
`.split(/\s+/).filter(Boolean));

/** Content words: lowercase, two characters or more, not a stopword. */
export function contentWords(text: string): string[] {
  return (text.replace(NON_SPEECH, " ").toLowerCase().match(/[a-z0-9][a-z0-9'+.#-]*[a-z0-9+#]/g) ?? []).filter((word) => !STOPWORDS.has(word));
}

/** Share of the window's tokens that are non-speech markers. */
export function nonSpeechShare(text: string): number {
  const markers = text.match(NON_SPEECH)?.length ?? 0;
  const words = text.replace(NON_SPEECH, " ").match(/\S+/g)?.length ?? 0;
  return markers + words ? markers / (markers + words) : 1;
}

export interface NoveltyOptions {
  /** Fewer new content words than this is "too few" (default 8). */
  minNewWords?: number;
  /** More than this share of the window's distinct content words already
   * seen in the windows before is "overlap" (default 0.7). */
  maxOverlap?: number;
  /** More than this share of markers is "music or silence" (default 0.5). */
  maxNonSpeech?: number;
}

export interface NoveltyVerdict {
  novel: boolean;
  reason?: "music-or-silence" | "too-few-words" | "overlap";
  /** Distinct content words not in the windows before. */
  newWords: number;
  /** Distinct content words in this window. */
  words: number;
}

/** Whether a window is worth a model call. `previous` is the text of the
 * last windows (the caller keeps two or three). `force` (a new detection
 * in the window) makes it novel whatever the words say. */
export function novelty(text: string, previous: readonly string[], options: NoveltyOptions & { force?: boolean } = {}): NoveltyVerdict {
  const distinct = new Set(contentWords(text));
  const seen = new Set(previous.flatMap(contentWords));
  const newWords = [...distinct].filter((word) => !seen.has(word)).length;
  const result = { newWords, words: distinct.size };
  if (options.force) return { novel: true, ...result };
  if (nonSpeechShare(text) > (options.maxNonSpeech ?? 0.5)) return { novel: false, reason: "music-or-silence", ...result };
  if (newWords < (options.minNewWords ?? 8)) return { novel: false, reason: "too-few-words", ...result };
  if (distinct.size && 1 - newWords / distinct.size > (options.maxOverlap ?? 0.7)) return { novel: false, reason: "overlap", ...result };
  return { novel: true, ...result };
}
