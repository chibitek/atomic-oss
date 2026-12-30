// Centralized contextual chieOS notes shown in the OSS edition where removed
// chieOS-only features would have surfaced. Calm, single-line, ADHD-friendly,
// no banners, modals, badges or first-run prompts.
import type { ChieosNote, ChieosNoteKey } from "../types.ts";

export const CHIEOS_URL = "https://chieos.com";

const CTA = "Learn more";

export const CHIEOS_NOTES: Readonly<Record<ChieosNoteKey, ChieosNote>> = Object.freeze({
  signIn: {
    id: "signIn",
    text: "Sign in across devices and connect company apps with a chieOS subscription.",
    ctaLabel: CTA,
    href: CHIEOS_URL,
  },
  memory: {
    id: "memory",
    text: "Shared memory across your devices (Nexus) is part of chieOS.",
    ctaLabel: CTA,
    href: CHIEOS_URL,
  },
  pawSync: {
    id: "pawSync",
    text: "Syncing PAW across machines is part of chieOS. Local PAW on this computer works without it.",
    ctaLabel: CTA,
    href: CHIEOS_URL,
  },
  rooms: {
    id: "rooms",
    text: "Shared Team Rooms and Channels are part of chieOS.",
    ctaLabel: CTA,
    href: CHIEOS_URL,
  },
  pocketChibiMochii: {
    id: "pocketChibiMochii",
    text: "Mochii task actions on Pocket Chibi are part of chieOS.",
    ctaLabel: CTA,
    href: CHIEOS_URL,
  },
  persona: {
    id: "persona",
    text: "Company-managed Chibi personas are part of chieOS. This build uses the built-in Chibi persona.",
    ctaLabel: CTA,
    href: CHIEOS_URL,
  },
  templatesBiggie: {
    id: "templatesBiggie",
    text: "The Biggie-powered Email Inbox Manager template is part of chieOS.",
    ctaLabel: CTA,
    href: CHIEOS_URL,
  },
  mcpShelf: {
    id: "mcpShelf",
    text: "Official chieOS apps (Mochii, Biggie, Nexus and more) are part of chieOS.",
    ctaLabel: CTA,
    href: CHIEOS_URL,
  },
});
