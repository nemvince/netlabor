import type { AgentCapabilities, ImageRow, TemplateRow } from '@netlabor/contract';
import { StarIcon as Star } from '@phosphor-icons/react';
import { useEffect, useMemo, useState } from 'react';
import { Notice } from '../../components/notice.tsx';
import { SearchInput } from '../../components/search-input.tsx';
import { SymbolGlyph } from '../../components/symbol-glyph.tsx';
import { missingRequiredImages } from '../../lib/template-images.ts';

export const TEMPLATE_MIME = 'application/netlabor-template';

const FAVORITES_KEY = 'netlabor-palette-favorites';

function readFavorites(): string[] {
  try {
    const raw = localStorage.getItem(FAVORITES_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

/** Searchable device catalog grouped by category, drag or double-click to add. */
export function Palette({
  templates,
  images,
  computes,
  symbols,
  isLoading,
  error,
  disabled,
  onAddAtCenter,
}: {
  templates: TemplateRow[];
  images: ImageRow[] | undefined;
  computes?: { id?: string; status: string; capabilities: AgentCapabilities | null }[];
  symbols: Map<string, string>;
  isLoading: boolean;
  error: unknown;
  disabled: boolean;
  onAddAtCenter: (templateId: string) => void;
}) {
  const [search, setSearch] = useState('');
  const [favorites, setFavorites] = useState<string[]>(readFavorites);

  useEffect(() => {
    localStorage.setItem(FAVORITES_KEY, JSON.stringify(favorites));
  }, [favorites]);

  function toggleFavorite(templateId: string) {
    setFavorites((current) =>
      current.includes(templateId)
        ? current.filter((id) => id !== templateId)
        : [...current, templateId],
    );
  }

  const online = useMemo(
    () => computes?.filter((compute) => compute.status === 'online') ?? [],
    [computes],
  );

  /** Whether an online compute advertises the emulator a template needs. */
  function supports(template: TemplateRow, compute: (typeof online)[number]): boolean {
    const caps = compute.capabilities;
    if (!caps) return false;
    switch (template.nodeType) {
      case 'qemu':
        return Boolean(caps.qemu) && caps.qemuKvm;
      case 'docker':
        return Boolean(caps.docker);
      case 'dynamips':
        return Boolean(caps.dynamips);
      case 'iou':
        return Boolean(caps.iou);
      case 'vpcs':
        return Boolean(caps.vpcs);
      case 'nat':
        return Boolean(caps.natBridge);
      case 'cloud':
        return (caps.cloudInterfaces?.length ?? 0) > 0;
      default:
        return true;
    }
  }

  /** A template the open project cannot create is hidden, not shown disabled. */
  function creatable(template: TemplateRow): boolean {
    if (images) {
      if (missingRequiredImages(template, images).length > 0) return false;
      const ids = new Set<string>();
      const disks = template.properties.disks;
      if (disks && typeof disks === 'object') {
        for (const value of Object.values(disks as Record<string, unknown>)) {
          if (value && typeof value === 'object' && 'imageId' in value) {
            const imageId = value.imageId;
            if (typeof imageId === 'string' && imageId !== '') ids.add(imageId);
          }
        }
      }
      for (const key of [
        'cdromImageId',
        'biosImageId',
        'kernelImageId',
        'initrdImageId',
        'imageId',
      ]) {
        const value = template.properties[key];
        if (typeof value === 'string' && value !== '') ids.add(value);
      }
      if (ids.size > 0 && [...ids].some((id) => !images.some((image) => image.id === id))) {
        return false;
      }
    }
    if (online.length > 0) {
      let targets = online;
      if (template.computeId) {
        targets = online.filter((c) => c.id === template.computeId);
        if (targets.length === 0) return false;
      }
      if (!targets.some((c) => supports(template, c))) return false;
    }
    return true;
  }

  const availableTemplates = useMemo(
    () => templates.filter((template) => creatable(template)),
    // creatable closes over images/computes/online.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [templates, images, computes, online],
  );

  const groups = useMemo(() => {
    const query = search.trim().toLowerCase();
    const matches = (template: TemplateRow) =>
      query === '' ||
      template.name.toLowerCase().includes(query) ||
      template.category.toLowerCase().includes(query) ||
      template.nodeType.toLowerCase().includes(query);
    const byName = (left: TemplateRow, right: TemplateRow) => left.name.localeCompare(right.name);
    const pinned = availableTemplates
      .filter((template) => favorites.includes(template.id) && matches(template))
      .sort(byName);
    const rest = availableTemplates.filter(
      (template) => !favorites.includes(template.id) && matches(template),
    );
    const byCategory = new Map<string, TemplateRow[]>();
    for (const template of rest) {
      const list = byCategory.get(template.category) ?? [];
      list.push(template);
      byCategory.set(template.category, list);
    }
    const groups: { category: string; templates: TemplateRow[] }[] = [];
    if (pinned.length > 0) groups.push({ category: 'Favorites', templates: pinned });
    for (const [category, list] of [...byCategory.entries()].sort(([left], [right]) =>
      left.localeCompare(right),
    )) {
      groups.push({ category, templates: [...list].sort(byName) });
    }
    return groups;
  }, [availableTemplates, search, favorites]);

  return (
    <aside
      className="flex h-full min-h-0 flex-col border-r"
      style={{ borderColor: 'var(--color-rule)', background: 'var(--color-panel)' }}
      aria-label="Device palette"
    >
      <div className="border-b px-3 py-2" style={{ borderColor: 'var(--color-rule)' }}>
        <div className="nb-rule-label mb-1.5">Palette</div>
        <SearchInput
          label="Search templates"
          placeholder="Search devices"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {isLoading ? (
          <p className="px-1 text-[12px]" style={{ color: 'var(--color-ink-faint)' }}>
            Reading catalog…
          </p>
        ) : error ? (
          <Notice tone="error">The device catalog could not be read.</Notice>
        ) : groups.length === 0 ? (
          <p className="px-1 text-[12px]" style={{ color: 'var(--color-ink-faint)' }}>
            {availableTemplates.length === 0
              ? 'No devices are available on this project right now.'
              : 'No template matches the search.'}
          </p>
        ) : (
          groups.map((group) => (
            <section key={group.category} className="mb-2">
              <div className="nb-rule-label px-1 py-1">{group.category}</div>
              <div className="flex flex-col gap-px">
                {group.templates.map((template) => {
                  const icon = symbols.get(template.symbol);
                  const pinned = favorites.includes(template.id);
                  return (
                    <div key={template.id} className="flex items-start gap-0.5">
                      <button
                        type="button"
                        draggable={!disabled}
                        disabled={disabled}
                        onDragStart={(event) => {
                          event.dataTransfer.setData(TEMPLATE_MIME, template.id);
                          event.dataTransfer.effectAllowed = 'move';
                        }}
                        onDoubleClick={() => onAddAtCenter(template.id)}
                        title={
                          disabled
                            ? `${template.name} · the project is locked`
                            : `Drag or double-click to add ${template.name}`
                        }
                        className="flex min-h-7 min-w-0 flex-1 items-start gap-2 rounded-[2px] px-1 py-1 text-left text-[12px] leading-[1.3] hover:bg-[var(--color-panel-raised)] disabled:cursor-not-allowed disabled:opacity-50"
                        style={{ color: 'var(--color-ink)' }}
                      >
                        <SymbolGlyph svg={icon} className="mt-px size-4 shrink-0" />
                        <span className="line-clamp-2 min-w-0 flex-1 break-words">
                          {template.name}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="flex size-6 shrink-0 items-center justify-center rounded-[2px] hover:bg-white/[0.08]"
                        aria-label={
                          pinned ? `Unpin ${template.name}` : `Pin ${template.name} to favorites`
                        }
                        aria-pressed={pinned}
                        title={pinned ? 'Remove from favorites' : 'Add to favorites'}
                        onClick={() => toggleFavorite(template.id)}
                        style={{ color: pinned ? 'var(--color-copper)' : 'var(--color-ink-faint)' }}
                      >
                        <Star size={12} aria-hidden fill={pinned ? 'currentColor' : 'none'} />
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>
          ))
        )}
      </div>
      <div
        className="border-t px-3 py-1.5 text-[10px]"
        style={{ borderColor: 'var(--color-rule)', color: 'var(--color-ink-faint)' }}
      >
        {availableTemplates.length} templates. Drag one onto the canvas.
      </div>
    </aside>
  );
}
