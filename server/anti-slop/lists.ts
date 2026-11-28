// Word, phrase and construction lists for the anti-slop copy checker
// (checker.ts). Plain data on purpose: the house rule is code first, so the
// checker is lookups and regexes, and a model never decides what counts.
//
// The vocabulary and phrase lists substantially reuse the lists published in
// SlopMonster by Jack Roberts (MIT License); see NOTICE. The regexes, the
// em dash rule and everything else here are Chibitek's own.

/** Hype words matched with their inflections ("leverage", "leveraged",
 * "leveraging"). A word with an ordinary literal sense belongs in
 * EXACT_PHRASES instead, so only the marketing use is caught. */
export const BANNED_VOCABULARY: readonly string[] = [
  "delve", "leverage", "seamless", "elevate", "robust", "unlock", "unleash",
  "empower", "streamline", "cutting-edge", "state-of-the-art", "game-changer",
  "game-changing", "revolutionize", "revolutionise", "transformative",
  "innovative", "holistic", "synergy", "paradigm", "bespoke", "meticulous",
  "tapestry", "testament", "beacon", "unparalleled", "supercharge",
  "turbocharge", "effortless", "next-level", "pivotal", "foster", "showcase",
  "compelling", "world-class", "best-in-class", "industry-leading",
  "groundbreaking", "unprecedented", "skyrocket",
];

/** Matched exactly, never by root ("we curated" is caught, "curate" alone is
 * not). Case-insensitive. */
export const EXACT_PHRASES: readonly string[] = [
  "crafted", "curated", "harnessing", "harness the power", "journey", "realm",
  "landscape", "in the world of", "in today's", "ever-evolving", "fast-paced",
  "look no further", "dive in", "let's dive", "deep dive", "embark",
  "unlock the power", "buckle up", "the secret sauce", "level up",
  "it's important to note", "it is important to note", "it's worth noting",
  "it is worth noting", "in a world where", "very unique", "quite literally",
];

export interface ConstructionRule {
  readonly id: string;
  readonly pattern: RegExp;
  readonly message: string;
}

// Negated "just / only / merely / simply" in both registers. "n't" covers
// isn't, doesn't, don't, won't and the rest without listing them.
const NOT_JUST = String.raw`(?:\bnot|n't)\s+(?:just|only|merely|simply)\b`;

/** Sentence shapes, not words. Each pattern runs on one sentence at a time,
 * so `[^.!?]` keeps a match inside it. */
export const BANNED_CONSTRUCTIONS: readonly ConstructionRule[] = [
  { id: "not-just-but", pattern: new RegExp(String.raw`${NOT_JUST}[^.!?]{0,80}?\bbut\b`, "i"), message: "the \"not just X, but Y\" construction" },
  { id: "not-just-its", pattern: new RegExp(String.raw`${NOT_JUST}[^.!?]{0,80}?[,;]\s*(?:it|this|that|they|we|you)(?:'s|'re| is| are)?\b`, "i"), message: "the \"not just X, it's Y\" construction" },
  { id: "whether-youre", pattern: /\bwhether you(?:'re| are)\b[^.!?]{0,60}?\bor\b/i, message: "the \"whether you're X or Y\" opener" },
  { id: "more-than-just", pattern: /\bmore than just\b/i, message: "\"more than just\"" },
  { id: "thats-where", pattern: /\b(?:that|this)(?:'s| is) where\b[^.!?]{0,40}?\bcomes? in\b/i, message: "\"that's where X comes in\"" },
  { id: "say-goodbye", pattern: /\bsay goodbye to\b/i, message: "\"say goodbye to\"" },
  { id: "imagine-opener", pattern: /^\W*imagine (?:a|an|the|if|having|being)\b/i, message: "the \"imagine a...\" opener" },
  { id: "essay-summary", pattern: /\b(?:in conclusion|to sum up|in summary)\b/i, message: "essay-summary phrasing" },
  { id: "when-it-comes-to", pattern: /\bwhen it comes to\b/i, message: "\"when it comes to\" filler" },
  { id: "end-of-the-day", pattern: /\bat the end of the day\b/i, message: "\"at the end of the day\"" },
  { id: "throat-clearing", pattern: /\bthe (?:key|truth|reality|secret) is\b|\bhere's the thing\b|\blet's break (?:it|this) down\b|\bthe best part\b/i, message: "throat-clearing opener" },
  { id: "hedged-benefit", pattern: /\bhelps? you to\b|\bcan help you\b/i, message: "hedged benefit (\"helps you to...\")" },
  { id: "boilerplate-cta", pattern: /\bready to get started\b|\blet's get started\b/i, message: "boilerplate call to action" },
  { id: "self-answering", pattern: /\bthe (?:result|answer|catch|kicker|upshot|twist|outcome)\?(?=\s|$)/i, message: "self-answering question (\"The result?\")" },
];

/** Two or more of these in one sentence reads as stacked hedging. */
export const HEDGES: readonly string[] = [
  "perhaps", "possibly", "potentially", "arguably", "somewhat", "might",
  "could", "may", "likely", "seemingly", "presumably", "conceivably",
];

/** Nouns that turn a bare number into a proof claim ("10,000 customers"). */
export const PROOF_NOUNS: readonly string[] = [
  "users", "user", "customers", "customer", "clients", "client", "patients",
  "patient", "learners", "students", "teams", "team", "members", "companies",
  "businesses", "subscribers", "readers", "downloads", "installs", "developers",
  "hospitals", "practices", "organizations", "organisations", "brands", "people",
];

/** Words after "N%" or "Nx" that make it a performance claim ("40% faster"). */
export const PROOF_GAINS: readonly string[] = [
  "faster", "slower", "more", "less", "fewer", "higher", "lower", "better",
  "cheaper", "increase", "decrease", "reduction", "improvement", "growth",
  "boost", "savings", "uplift", "roi",
];

/** Marketing adjectives the rule-of-three check treats as list padding. */
export const HYPE_ADJECTIVES: readonly string[] = [
  "simple", "fast", "secure", "easy", "smart", "powerful", "reliable",
  "flexible", "scalable", "clean", "modern", "intuitive", "beautiful",
  "efficient", "affordable", "safe", "better", "faster", "stronger", "smarter",
  "cheaper", "easier", "simpler", "quicker", "bigger", "bolder", "brighter",
  "seamless", "effortless", "robust", "elegant", "sleek",
];

/** Suffixes that mark a list item as an adjective or adverb for the
 * rule-of-three check. Deliberately excludes "-er" (server, browser). */
export const ADJECTIVE_SUFFIXES: readonly string[] = ["ive", "ful", "ous", "able", "ible", "ly"];

/** Tokens before a period that do not end a sentence. */
export const ABBREVIATIONS: readonly string[] = ["e.g", "i.e", "etc", "vs", "mr", "mrs", "ms", "dr", "no", "fig", "approx"];
