// The AI companies' own logo marks, exactly as each one publishes them
// (docs/chibitek/provider-logos.md has every source and its terms). They
// name the company's own service, the account a person signed in to; they
// never stand for Atomic or Chibitek.
//
// Rules the vendors set, kept here:
// - no recolouring: a mark is drawn in the colour its file carries. Where the
//   vendor ships a light and a dark version (OpenAI black/white, Cursor
//   light/dark, Grok as grok.com draws it), the skin picks between those two
//   with light-dark(), never a colour of ours;
// - no reshaping, rotating or animating the mark itself. Motion lives in
//   ProviderLogoAvatar's ring, around the mark, never on it;
// - a vendor whose terms do not cover a product UI gets a neutral monogram
//   instead (Kimi: Moonshot licenses its logo for editorial and
//   non-commercial use only).
import { cn } from "@/lib/cn";
import type { SubscriptionProviderId } from "../../shared/subscription-bots";
import {
  CLAUDE_SPARK_PATHS,
  CURSOR_CUBE_PATHS,
  GROK_MARK_PATHS,
  OPENAI_BLOSSOM_PATHS,
  QWEN_MARK_PATHS,
} from "./provider-logo-paths";
import { HermesMark } from "./HermesMark";

export interface LogoProps {
  size?: number;
  className?: string;
}

/** light-dark() resolves against the element's own color-scheme, which the
 * skins publish as --code-color-scheme (styles.css). */
const SCHEME = { colorScheme: "var(--code-color-scheme, dark)" } as const;

/** Claude Spark, "Clay" (Anthropic media kit). */
export function ClaudeLogo({ size = 16, className }: LogoProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 94 94" className={className} aria-hidden="true" data-provider-logo="claude">
      {CLAUDE_SPARK_PATHS.map((d) => <path key={d} d={d} fill="#D97757" />)}
    </svg>
  );
}

/** The OpenAI Blossom: black on light skins, white on dark (openai.com/brand). */
export function OpenAILogo({ size = 16, className }: LogoProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 716 716" className={className} style={SCHEME} aria-hidden="true" data-provider-logo="chatgpt">
      {OPENAI_BLOSSOM_PATHS.map((d) => <path key={d} d={d} style={{ fill: "light-dark(black, white)" }} />)}
    </svg>
  );
}

/** The Grok mark from grok.com, in the two tones grok.com draws it in. */
export function GrokLogo({ size = 16, className }: LogoProps) {
  return (
    <svg width={size} height={size} viewBox="56 56 400 400" className={className} style={SCHEME} aria-hidden="true" data-provider-logo="grok">
      {GROK_MARK_PATHS.map((d) => <path key={d} d={d} style={{ fill: "light-dark(#050505, #FCFCFC)" }} />)}
    </svg>
  );
}

/** The Qwen mark from Qwen Chat's own logo file. */
export function QwenLogo({ size = 16, className }: LogoProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" className={className} aria-hidden="true" data-provider-logo="qwen">
      {QWEN_MARK_PATHS.map((d) => <path key={d} d={d} fill="#082DFF" />)}
    </svg>
  );
}

/** The Cursor cube, 2D, light or dark (cursor.com/brand). */
export function CursorLogo({ size = 16, className }: LogoProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 466.73 532.09" className={className} style={SCHEME} aria-hidden="true" data-provider-logo="cursor">
      {CURSOR_CUBE_PATHS.map((d) => <path key={d} d={d} style={{ fill: "light-dark(#26251e, #edecec)" }} />)}
    </svg>
  );
}

/** The Gemini spark is a full-colour raster on Google's own CDN; this is
 * that file, unchanged. */
export const GEMINI_LOGO_URL = "/provider-logos/gemini.png";

export function GeminiLogo({ size = 16, className }: LogoProps) {
  return (
    <img src={GEMINI_LOGO_URL} alt="" width={size} height={size} draggable={false} className={className}
      aria-hidden="true" data-provider-logo="gemini" style={{ objectFit: "contain" }} />
  );
}

/** The Meta symbol, cut from Meta's own company lockup (meta.com brand
 * resources, Positive Primary); a gradient raster, like Gemini's. */
export const META_LOGO_URL = "/provider-logos/meta.png";

export function MetaLogo({ size = 16, className }: LogoProps) {
  return (
    <img src={META_LOGO_URL} alt="" width={size} height={size} draggable={false} className={className}
      aria-hidden="true" data-provider-logo="meta" style={{ objectFit: "contain" }} />
  );
}

/** Mistral's M, the site icon mistral.ai serves (favicon.svg), unchanged:
 * the brand kit's download sits behind a bot challenge. */
export const MISTRAL_LOGO_URL = "/provider-logos/mistral.svg";

export function MistralLogo({ size = 16, className }: LogoProps) {
  return (
    <img src={MISTRAL_LOGO_URL} alt="" width={size} height={size} draggable={false} className={className}
      aria-hidden="true" data-provider-logo="mistral" style={{ objectFit: "contain" }} />
  );
}

/** A neutral letter, for a vendor whose terms do not allow its logo here
 * and for any provider Atomic does not know. No brand colour. */
export function MonogramLogo({ letter, size = 16, className }: LogoProps & { letter: string }) {
  return (
    <span aria-hidden="true" data-provider-logo="monogram"
      // tokens, so the letter follows every skin
      className={cn("flex shrink-0 items-center justify-center font-semibold tracking-tight text-ink-secondary", className)}
      style={{ width: size, height: size, fontSize: Math.max(8, Math.round(size * 0.78)), lineHeight: 1 }}>
      {letter}
    </span>
  );
}

export type ProviderLogoEntry =
  | { kind: "official"; name: string; Logo: (props: LogoProps) => React.ReactElement }
  | { kind: "monogram"; name: string; letter: string; reason: string };

/** One entry per subscription provider (shared/subscription-bots.ts). */
export const PROVIDER_LOGOS: Record<SubscriptionProviderId, ProviderLogoEntry> = {
  claude: { kind: "official", name: "Claude", Logo: ClaudeLogo },
  chatgpt: { kind: "official", name: "ChatGPT", Logo: OpenAILogo },
  gemini: { kind: "official", name: "Gemini", Logo: GeminiLogo },
  grok: { kind: "official", name: "Grok", Logo: GrokLogo },
  kimi: {
    kind: "monogram",
    name: "Kimi",
    letter: "K",
    reason: "Moonshot AI licenses the Kimi logo for editorial and non-commercial use only (kimi.com/policies/logo-usage-terms).",
  },
  qwen: { kind: "official", name: "Qwen", Logo: QwenLogo },
  cursor: { kind: "official", name: "Cursor", Logo: CursorLogo },
  meta: { kind: "official", name: "Muse Code", Logo: MetaLogo },
  // The Hermes Agent mark Nous Research publishes (HermesMark.tsx), already shipped for the Hermes engine.
  nous: { kind: "official", name: "Nous Research", Logo: HermesMark },
  minimax: {
    kind: "monogram",
    name: "MiniMax",
    letter: "M",
    reason: "MiniMax publishes no brand kit or logo-usage terms, only wordmark lockups on minimax.io.",
  },
  mistral: { kind: "official", name: "Mistral Vibe", Logo: MistralLogo },
  zai: {
    kind: "monogram",
    name: "Z.ai GLM",
    letter: "Z",
    reason: "Z.ai publishes no brand kit or logo-usage terms.",
  },
};

/** The logo for a provider id, or a monogram of its first letter for an id
 * Atomic does not know (a newer server, a corrupt record). */
export function providerLogo(provider: string): ProviderLogoEntry {
  const known = (PROVIDER_LOGOS as Record<string, ProviderLogoEntry | undefined>)[provider];
  if (known) return known;
  const letter = (provider.trim().charAt(0) || "?").toUpperCase();
  return { kind: "monogram", name: provider, letter, reason: "Unknown provider." };
}

export function ProviderLogo({ provider, size = 16, className }: LogoProps & { provider: string }) {
  const entry = providerLogo(provider);
  return entry.kind === "official"
    ? <entry.Logo size={size} className={className} />
    : <MonogramLogo letter={entry.letter} size={size} className={className} />;
}
