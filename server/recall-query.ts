// FTS5 query text for session_search (recallMessages, recallMemory in
// message-db.ts): the strict all-words query, and the looser any-word,
// word-start query tried only when the strict one finds nothing.

// Every query token must match, so a function word the model happened to
// include ("archive reference on") turns a good query into a miss. Drop
// the common ones; if that empties the query, search for what was sent.
const STOP_WORDS = new Set(
  "a an and are as at be by did do for from had has have how i in is it its of on or that the this to was we were what when where which who why with you your".split(" "),
);

/** Turn free text into an FTS5 query that cannot be misparsed: every
 * whitespace-separated token becomes a quoted string, so `AND`, `NOT`,
 * `*`, `:`, and stray quotes are searched for rather than interpreted.
 * Tokens are ANDed — FTS5's default — so a hit contains all of them. */
export function ftsQuery(query: string): string | null {
  const tokens = query
    .split(/\s+/)
    .map((token) => token.replace(/"/g, "").trim())
    .filter(Boolean);
  if (!tokens.length) return null;
  const content = tokens.filter((token) => !STOP_WORDS.has(token.toLowerCase()));
  return (content.length ? content : tokens).map((token) => `"${token}"`).join(" ");
}

/** How many leading letters a long word keeps in the looser search. Five
 * keeps the word recognisable while letting a typo or another ending
 * through: "commitment" still finds "commiemtbey", "announce" finds
 * "announcement". */
const LOOSE_PREFIX_CHARS = 5;

/** The second try when the all-words query finds nothing. Each content
 * word is matched by its first letters, OR'd so bm25 ranks the messages that
 * carry the most of them first. Filler words never take part, so a query of
 * only filler stays a miss instead of matching everything. */
export function ftsLooseQuery(query: string): string | null {
  const words = query
    .split(/\s+/)
    .filter((token) => token && !STOP_WORDS.has(token.toLowerCase()))
    .flatMap((token) => token.toLowerCase().split(/[^\p{L}\p{N}]+/u))
    .filter((word) => word.length >= 2 && !STOP_WORDS.has(word));
  const stems = [...new Set(words.map((word) => (word.length > LOOSE_PREFIX_CHARS ? word.slice(0, LOOSE_PREFIX_CHARS) : word)))];
  return stems.length ? stems.map((stem) => `"${stem}"*`).join(" OR ") : null;
}

/** Run an FTS search with every word first; when that finds nothing, once
 * more with the looser query, and say so on each hit. */
export function withLooseFallback<T extends { partial?: true }>(query: string, run: (match: string) => T[]): T[] {
  const strict = ftsQuery(query);
  if (!strict) return [];
  const hits = run(strict);
  if (hits.length) return hits;
  const loose = ftsLooseQuery(query);
  if (!loose) return [];
  return run(loose).map((hit) => ({ ...hit, partial: true as const }));
}
