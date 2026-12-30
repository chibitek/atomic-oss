export type EditionId = "chieos" | "oss";

export type ChieosNoteKey =
  | "signIn"
  | "memory"
  | "pawSync"
  | "rooms"
  | "pocketChibiMochii"
  | "persona"
  | "templatesBiggie"
  | "mcpShelf";

export interface ChieosNote {
  readonly id: ChieosNoteKey;
  readonly text: string;
  readonly ctaLabel: string;
  readonly href: string;
}

export interface TemplateCatalogEntryLike {
  readonly slug: string;
  readonly connectors?: readonly { readonly id: string; readonly required?: boolean }[];
}
