// Restructure a free-form persona into the Atomic bot body sections without
// adding content: every source sentence lands in exactly one section, in its
// original order. Empty sections say so rather than being filled in.

export interface PersonaSections {
  oneJob: string[];
  wontDo: string[];
  voice: string[];
  wakesWhen: string[];
}

const WONT = /\b(never|don't|do not|won't|will not|must not|mustn't|shouldn't|should not|cannot|can't|avoid|refuse|no longer)\b/i;
const WAKES = /^(?:[-*]\s*)?(?:when|whenever|every|each|on (?:mondays?|tuesdays?|wednesdays?|thursdays?|fridays?|weekdays|weekends))\b|\b(?:runs? (?:daily|weekly|every)|scheduled|on a schedule|is triggered|wakes? (?:up )?when|when (?:mentioned|pinged|tagged|asked|messaged))\b/i;
const VOICE = /\b(tone|voice|concise|succinct|brief|terse|plain language|plain english|friendly|formal|casual|warm|direct|emoji|emojis|em dash|em-dash|jargon|style|sound like|write like|speak|bullet points?)\b/i;

/** Split into sentences, keeping list items and short lines intact. */
export function personaSentences(text: string): string[] {
  return text
    .replace(/\r\n/g, "\n")
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .flatMap((line) => (/^([-*]|\d+[.)])\s/.test(line) ? [line] : line.split(/(?<=[.!?])\s+(?=["'(A-Z0-9])/)))
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

export function sectionPersona(text: string): PersonaSections {
  const sections: PersonaSections = { oneJob: [], wontDo: [], voice: [], wakesWhen: [] };
  for (const sentence of personaSentences(text)) {
    if (WONT.test(sentence)) sections.wontDo.push(sentence);
    else if (WAKES.test(sentence)) sections.wakesWhen.push(sentence);
    else if (VOICE.test(sentence)) sections.voice.push(sentence);
    else sections.oneJob.push(sentence);
  }
  return sections;
}

const NOT_SPECIFIED = "_Not specified in the source persona._";

function block(lines: string[]): string {
  if (!lines.length) return NOT_SPECIFIED;
  return lines.map((line) => (/^([-*]|\d+[.)])\s/.test(line) ? line : `- ${line}`)).join("\n");
}

/** Markdown body. `schedules` are facts from the source routines, not prose. */
export function renderPersonaBody(sections: PersonaSections, schedules: string[]): string {
  return [
    "#### One job",
    block(sections.oneJob),
    "#### Won't do",
    block(sections.wontDo),
    "#### Voice",
    block(sections.voice),
    "#### Wakes when",
    block([...sections.wakesWhen, ...schedules]),
  ].join("\n\n");
}
