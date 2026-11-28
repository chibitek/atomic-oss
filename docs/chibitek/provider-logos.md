# Provider logos (NOTICE and attribution)

Subscription bots (docs/chibitek/subscription-bots.md) wear the logo of the AI
company whose account they run on. This page records where every logo came
from, the terms it is used under, and the rules Atomic follows. Checked on
2026-10-02.

## How the logos are used

- **Nominative use only.** A logo names that company's own service: the
  account a person signed in to. It never stands for Atomic or Chibitek, and
  nothing says or suggests the company endorses Atomic. The NOTICE file names
  each trademark owner.
- **Unchanged.** Path data is copied byte for byte from the vendor's file
  (`src/components/provider-logo-paths.ts`, checked against
  `public/provider-logos/` by `ProviderLogoAvatar.test.ts`). No recolouring, no
  reshaping, no rotation. Where a vendor ships a light and a dark version,
  the skin picks between those two; Atomic adds no colour of its own.
- **The mark never animates.** Motion lives in a Chibitek ring around the
  mark (`ProviderLogoAvatar.tsx`, `ios/App/ProviderLogoAvatarView.swift`):
  idle, one particle drifts round; thinking, three race round; speaking, the
  ring breathes. CSS only on the desktop. Reduced motion (the system's or
  Atomic's own) stills the ring.
- **Monogram fallback.** A vendor whose terms do not cover a product UI, or a
  provider Atomic does not know, gets a neutral letter in ink colours.
- **Never** taken from icon packs, Simple Icons, Lobe Icons or other
  third-party sites.

## Sources and terms

| Provider | Asset used | Official source | Terms |
| --- | --- | --- | --- |
| Claude (Anthropic) | Claude Spark, Clay (`claude.svg`) | Anthropic media kit, `https://www.anthropic.com/press-kit` (zip: `Claude logos/3 Claude Spark/SVG/Claude Spark - Clay.svg`) | Anthropic Trademark Guidelines, `https://www.anthropic.com/legal/trademark-guidelines`: no alteration of colour, font or proportion; no implied sponsorship. The guidelines ask third parties to get prior written approval (marketing@anthropic.com). **Open item: request approval.** |
| ChatGPT / Codex (OpenAI) | OpenAI Blossom, black and white (`openai-black.svg`, `openai-white.svg`) | `https://openai.com/brand/`, "Download logos": `https://cdn.openai.com/brand/openai-logos.zip` (`OpenAI-logos/SVGs/OAI_OpenAI-Blossom_Black.svg`, `_White.svg`) | OpenAI Design Guidelines and Marks usage terms on the same page: use only where it relates to OpenAI services, exactly as provided, no added colours or effects, no implied endorsement, not more prominent than our own marks. Permission is non-exclusive and revocable. |
| Gemini (Google) | Gemini spark, full colour, 512 px (`gemini.png`) | Google's own asset served by gemini.google.com: `https://www.gstatic.com/lamda/images/gemini_sparkle_4g_512_lt_f94943af3be039176192d.png` | Google Brand Terms and Conditions, `https://partnermarketinghub.withgoogle.com/brands/google/trademarks-and-terms/terms-and-conditions/`: use of Google brand features is by Google's approval and must carry a notice that they are trademarks of Google LLC (in NOTICE). Google publishes no Gemini download kit for third parties. **Open item: request approval through Google's brand permissions.** |
| Grok (SpaceXAI, formerly xAI) | Grok mark, dark and light (`grok-black.svg`, `grok-white.svg`) | Brand page `https://x.ai/legal/brand-guidelines`; its kit `https://data.x.ai/logos/SpaceXAI_Grok_Assets.zip` sits behind a bot challenge, so the mark was taken from Grok's own site icon, `https://grok.com/images/favicon.svg` (the two mark paths, `#FCFCFC` and the icon's own `#050505`), the tones grok.com draws its logo in | SpaceXAI Brand Guidelines (same page): use only to refer accurately to SpaceXAI or its services, logos exactly as provided without alteration, no implied endorsement, not in our own app or product names. Permission is revocable. |
| Kimi (Moonshot AI) | **Monogram "K"** | Brand book `https://www.kimi.com/en/resources/kimi-brand` | Kimi Logo Usage Terms, `https://www.kimi.com/policies/logo-usage-terms`: assets are licensed **solely for editorial, media and non-commercial promotional uses**. A product UI is none of those, so Atomic does not use the logo. The Kimi mark that used to show in Settings and setup is replaced by the same monogram. |
| Qwen (Alibaba Cloud) | Qwen mark (`qwen.svg`, `#082DFF`) | Qwen Chat's own logo file, `https://assets.alicdn.com/g/qwenweb/qwen-chat-fe/0.3.12/static/images/qwen-logo.svg` (the three mark paths of the lockup, wordmark left out) | Qwen publishes no brand guidelines or logo-usage page. The Qwen Chat Terms of Service (`https://chat.qwen.ai/`) reserve Alibaba's trademarks. Used only to name the Qwen service, unchanged. |
| Muse Code and Meta Muse API (Meta) | Meta symbol, Positive Primary (`meta.png`, 768 px wide) | `https://www.meta.com/brand/resources/meta/company-brand/`, "Download": `Meta_Company-Lockup.zip` (`1 Positive Primary/RGB/Meta_lockup_positive primary_RGB.png`). The symbol is the lockup's own `Symbol` box (taken from the kit's SVG), cut from that PNG with the wordmark left out, pixels unchanged, scaled down; downloaded 2026-10-23 | Meta brand guidelines (same page): use a primary variation where possible, never below 12 px, do not use it to represent Facebook, no confusingly similar marks. The page says logo use is approved through Meta's Brand Review with a Meta counterpart, and permission is revocable. Used to name Meta's own service only (Erick Grau's decision, 2026-10-23). **Open item: request Brand Review approval.** |
| Cursor (Anysphere) | Cursor cube, 2D light and dark (`cursor-light.svg`, `cursor-dark.svg`) | `https://cursor.com/brand`, "Download brand assets": `https://ptht05hbb1ssoooe.public.blob.vercel-storage.com/assets/brand/cursor-brand-assets.zip` (`General Logos/Cube/SVG/CUBE_2D_LIGHT.svg`, `CUBE_2D_DARK.svg`) | The brand page publishes the assets and asks that the product be called "Cursor"; it states no other usage terms. Used unchanged. |
| Mistral Vibe and the Mistral API key (Mistral AI) | Mistral M, full colour (`mistral.svg`) | Brand page `https://mistral.ai/brand`; its kits (`Mistral_Logos_2026.zip` on `cms.globalaegis.net`) sit behind a bot challenge, so the mark was taken from Mistral's own site icon, `https://mistral.ai/favicon.svg`, unchanged; downloaded 2026-10-23 | Mistral brand guidelines (same page): the marks are Mistral's property; use them responsibly; do not stretch, rotate, recolour, frame, change the layout, place on a coloured background or use old versions. Shown on Atomic's neutral logo tile only, to name Mistral's own service. It replaces the single-colour Mistral mark the API key used before. |
| MiniMax M Plan (MiniMax) | **Monogram "M"** | No brand page or logo terms found; minimax.io serves only wordmark lockups (`/assets/logo/minimax-horizontal-*.webp`) | No terms published. Atomic does not cut a mark from a lockup without the owner's kit, so it uses a letter. **Open item: ask MiniMax for a mark and terms.** |
| Z.ai GLM Coding Plan (Z.ai) | **Monogram "Z"** | No brand page or logo terms found (z.ai serves a multi-layer site icon only) | No terms published, so a letter. **Open item: ask Z.ai for a mark and terms.** |

## Files

- Desktop: `public/provider-logos/` (vendor files), `src/components/ProviderLogos.tsx`
  (mapping and marks), `src/components/ProviderLogoAvatar.tsx` (the ring),
  `src/styles.css` (`.provider-ring-*`).
- iPhone: `ios/App/Assets.xcassets/ProviderLogo*.imageset` (the same files; the
  Cursor copies carry the kit's colour as a fill attribute because the asset
  compiler does not read the kit's `<style>` block),
  `ios/Sources/CompanionCore/SubscriptionLogo.swift` (mapping, tested by
  `swift test`), `ios/App/ProviderLogoAvatarView.swift`.
- The marks Settings, setup and the model picker show for these engines
  (`ProviderIcons.tsx`, `CursorMark.tsx`) draw the same official logos.

## Adding a provider

1. Download the mark from the vendor's own brand page or site, never a
   third-party pack. Read its terms.
2. Put the file in `public/provider-logos/`, regenerate the path constants
   from it, add the entry to `PROVIDER_LOGOS` and `subscriptionProviderLogo`,
   and add an imageset for iPhone.
3. If the terms do not cover use in a product UI, use a monogram and say why.
4. Add a row to the table above and the owner to NOTICE.
