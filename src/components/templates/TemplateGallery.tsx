import { TemplateGalleryChieosNote } from "@/editions/current";
import { cn } from "@/lib/cn";
import {
  ALL_CATEGORIES,
  categoryChips,
  connectorPillLabel,
  filterGallery,
  publisherLabel,
  setupTimeLabel,
  type GalleryTemplate,
} from "@/lib/template-gallery";
import { Loader2, Sparkles } from "lucide-react";

interface CommunityTeam {
  slug: string;
  name: string;
  summary: string;
  category: string;
  outcome?: string;
  setupMinutes?: number;
  members: number;
  skills: string[];
  requires: { apps: string[] };
}

function ConnectorPills({ template }: { template: GalleryTemplate }) {
  if (template.connectors.length === 0) return null;
  return (
    <span className="flex flex-wrap gap-1">
      {template.connectors.map((connector) => (
        <span
          key={connector.id}
          title={connector.reason || undefined}
          className={cn(
            "rounded-full px-2 py-0.5 text-[11px]",
            connector.required ? "bg-raised text-ink" : "bg-raised/50 text-ink-secondary",
          )}
        >
          {connectorPillLabel(connector)}
          {!connector.required && <span className="text-ink-secondary"> · optional</span>}
        </span>
      ))}
    </span>
  );
}

function TemplateCard({
  template,
  featured,
  busy,
  disabled,
  onOpen,
}: {
  template: GalleryTemplate;
  featured?: boolean;
  busy: boolean;
  disabled: boolean;
  onOpen: (template: GalleryTemplate) => void;
}) {
  return (
    <article
      className={cn(
        "flex items-start gap-3 rounded-2xl border px-4 py-4",
        featured ? "border-accent/40 bg-accent/5 md:col-span-2" : "border-hairline/40 bg-card/40",
      )}
    >
      <div className={cn("flex shrink-0 items-center justify-center rounded-xl bg-raised", featured ? "size-12" : "size-10")}>
        <Sparkles size={featured ? 22 : 18} className="text-ink-secondary" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          {featured && <span className="text-[11px] font-medium uppercase tracking-wide text-accent">Featured</span>}
          <h3 className={cn("truncate font-medium text-ink", featured ? "text-[16px]" : "text-[14px]")}>{template.name}</h3>
          {template.installed && <span className="text-[11.5px] text-ink-secondary">Installed</span>}
        </div>
        <p className="mt-0.5 text-[12.5px] text-ink-secondary">{template.tagline}</p>
        <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-ink-secondary/90">
          <span>{publisherLabel(template.publisher)}</span>
          {template.setupMinutes && <span>· {setupTimeLabel(template.setupMinutes)}</span>}
          <ConnectorPills template={template} />
        </div>
      </div>
      <button
        onClick={() => onOpen(template)}
        disabled={disabled}
        className="flex min-w-[72px] shrink-0 items-center justify-center gap-1.5 rounded-full bg-raised px-3.5 py-2 text-[12.5px] text-ink hover:bg-raised-hover disabled:opacity-40"
      >
        {busy && <Loader2 size={13} className="animate-spin" />}
        {busy ? "Loading" : "Preview"}
      </button>
    </article>
  );
}

export function TemplateGallery({
  templates,
  communityTeams,
  category,
  onCategory,
  search,
  loading,
  error,
  remoteError,
  onRetry,
  busySlug,
  onOpenTemplate,
  onOpenTeam,
}: {
  templates: GalleryTemplate[];
  communityTeams: CommunityTeam[];
  category: string;
  onCategory: (category: string) => void;
  search: string;
  loading: boolean;
  error: string;
  remoteError?: string;
  onRetry: () => void;
  busySlug: string | null;
  onOpenTemplate: (template: GalleryTemplate) => void;
  onOpenTeam: (slug: string) => void;
}) {
  const chips = categoryChips(templates);
  const visible = filterGallery(templates, { category, search });
  const featured = category === ALL_CATEGORIES && !search.trim() ? visible.find((template) => template.featured) : undefined;
  const rest = visible.filter((template) => template !== featured);
  const needle = search.trim().toLowerCase();
  const teams = communityTeams.filter((team) => {
    if (category !== ALL_CATEGORIES && team.category !== category) return false;
    if (!needle) return true;
    return `${team.name} ${team.summary} ${team.category}`.toLowerCase().includes(needle);
  });

  return (
    <div>
      {chips.length > 1 && (
        <div className="mb-4 flex flex-wrap gap-1.5" role="group" aria-label="Template categories">
          {chips.map((chip) => (
            <button
              key={chip.category}
              onClick={() => onCategory(chip.category)}
              aria-pressed={category === chip.category}
              className={cn(
                "rounded-full px-3 py-1.5 text-[12.5px] transition-colors",
                category === chip.category ? "bg-ink text-panel" : "bg-raised/70 text-ink-secondary hover:text-ink",
              )}
            >
              {chip.category} <span className="opacity-70">{chip.label}</span>
            </button>
          ))}
        </div>
      )}
      {loading && (
        <div className="flex items-center justify-center gap-2 py-24 text-[13px] text-ink-secondary">
          <Loader2 size={16} className="animate-spin" /> Loading templates…
        </div>
      )}
      {!loading && error && (
        <div className="rounded-xl bg-danger/10 p-4 text-[13px] text-danger">
          <p>{error}</p>
          <button onClick={onRetry} className="mt-3 rounded-full bg-raised px-3.5 py-2 text-ink hover:bg-raised-hover">Try again</button>
        </div>
      )}
      {!loading && !error && (
        <>
          {remoteError && (
            <p className="mb-3 text-[12px] text-ink-secondary">The community library could not be loaded: {remoteError}</p>
          )}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {featured && (
              <TemplateCard template={featured} featured busy={busySlug === featured.slug} disabled={busySlug !== null} onOpen={onOpenTemplate} />
            )}
            {rest.map((template) => (
              <TemplateCard key={template.slug} template={template} busy={busySlug === template.slug} disabled={busySlug !== null} onOpen={onOpenTemplate} />
            ))}
          </div>
          {teams.length > 0 && (
            <div className="mt-6">
              <div className="mb-2 text-[12px] font-medium text-ink-secondary">Community templates</div>
              <div className="grid grid-cols-1 gap-x-10 md:grid-cols-2">
                {teams.map((team) => (
                  <article key={team.slug} className="flex min-h-[88px] items-center gap-3 border-b border-hairline/35 px-1 py-3">
                    <div className="min-w-0 flex-1">
                      <h3 className="truncate text-[14px] font-medium text-ink">{team.name}</h3>
                      <p className="mt-0.5 truncate text-[12.5px] text-ink-secondary">{team.outcome ?? team.summary}</p>
                      <p className="mt-1 truncate text-[11.5px] text-ink-secondary/80">
                        Community · {team.members} bots · {team.skills.length} playbooks
                        {team.setupMinutes && ` · ~${team.setupMinutes} min`}
                      </p>
                    </div>
                    <button
                      onClick={() => onOpenTeam(team.slug)}
                      disabled={busySlug !== null}
                      className="flex min-w-[72px] items-center justify-center gap-1.5 rounded-full bg-raised px-3.5 py-2 text-[12.5px] text-ink hover:bg-raised-hover disabled:opacity-40"
                    >
                      {busySlug === team.slug && <Loader2 size={13} className="animate-spin" />}
                      {busySlug === team.slug ? "Loading" : "Load"}
                    </button>
                  </article>
                ))}
              </div>
            </div>
          )}
          <TemplateGalleryChieosNote />
          {visible.length === 0 && teams.length === 0 && (
            <div className="flex min-h-56 flex-col items-center justify-center text-center">
              <div className="text-[14px] font-medium text-ink">No templates found</div>
              <div className="mt-1 text-[12.5px] text-ink-secondary">Try a different search or category.</div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
