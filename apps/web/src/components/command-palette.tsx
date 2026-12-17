import type { ProjectRow } from '@netlabor/contract';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { MagnifyingGlassIcon, XIcon } from '@phosphor-icons/react';
import { useEffect, useMemo, useState } from 'react';
import { useMe } from '../features/auth/use-me.ts';
import { orpc } from '../lib/api.ts';
import { Input } from './field.tsx';

interface PaletteEntry {
  id: string;
  label: string;
  hint: string;
  run: () => void;
}

const NAV: { to: string; label: string; keywords: string; can?: string[] }[] = [
  { to: '/', label: 'Home', keywords: 'dashboard projects drive' },
  { to: '/projects', label: 'Projects', keywords: 'labs topologies' },
  { to: '/groups', label: 'Groups', keywords: 'teams classmates' },
  { to: '/computes', label: 'Computes', keywords: 'agents servers' },
  { to: '/library', label: 'Library', keywords: 'templates images symbols' },
  { to: '/tools', label: 'Network tools', keywords: 'subnet vlsm calculator networks' },
  { to: '/profile', label: 'Profile & preferences', keywords: 'account password sessions' },
  { to: '/admin/api-keys', label: 'API keys', keywords: 'tokens' },
  {
    to: '/admin/users',
    label: 'Users',
    keywords: 'people accounts',
    can: ['user.read', 'user.write'],
  },
  { to: '/admin/roles', label: 'Roles', keywords: 'privileges', can: ['user.read', 'user.write'] },
  {
    to: '/admin/oidc',
    label: 'Single sign-on',
    keywords: 'oidc sso entra',
    can: ['settings.write'],
  },
  { to: '/admin/audit', label: 'Audit', keywords: 'log events', can: ['audit.read'] },
  {
    to: '/admin/settings',
    label: 'Controller settings',
    keywords: 'updates channel',
    can: ['settings.read', 'settings.write'],
  },
];

/** Global command palette: pages, projects, and quick jumps via Ctrl/⌘ K. */
export function CommandPalette() {
  const navigate = useNavigate();
  const { can } = useMe();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setOpen((value) => !value);
        setQuery('');
        setIndex(0);
      } else if (event.key === 'Escape') {
        setOpen(false);
      }
    };
    const onOpen = () => {
      setOpen(true);
      setQuery('');
      setIndex(0);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('nb:command', onOpen as EventListener);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('nb:command', onOpen as EventListener);
    };
  }, []);

  const projects = useQuery({
    ...orpc.projects.list.queryOptions({
      input: {
        limit: 20,
        offset: 0,
        includeClosed: true,
        ...(query.trim() ? { search: query.trim() } : {}),
      },
    }),
    enabled: open && (can('project.read') || can('project.create')),
    retry: false,
  });

  const entries = useMemo<PaletteEntry[]>(() => {
    const needle = query.trim().toLowerCase();
    const matches = (label: string, extra: string) =>
      needle === '' || `${label} ${extra}`.toLowerCase().includes(needle);
    const pages: PaletteEntry[] = NAV.filter(
      (item) => !item.can || item.can.some((privilege) => can(privilege)),
    )
      .filter((item) => matches(item.label, item.keywords))
      .map((item) => ({
        id: `nav:${item.to}`,
        label: item.label,
        hint: 'Page',
        run: () => void navigate({ to: item.to }),
      }));
    const recent: PaletteEntry[] = (projects.data ?? [])
      .filter((project) => matches(project.name, project.description ?? ''))
      .map((project: ProjectRow) => ({
        id: `project:${project.id}`,
        label: project.name,
        hint: `Project · ${project.ownerName}`,
        run: () => void navigate({ to: '/projects/$projectId', params: { projectId: project.id } }),
      }));
    return [...recent, ...pages];
  }, [can, navigate, projects.data, query]);

  useEffect(() => {
    if (index >= entries.length) setIndex(0);
  }, [entries.length, index]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[80] flex items-start justify-center bg-black/50 px-4 pt-[12vh]"
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) setOpen(false);
      }}
    >
      <div className="nb-panel flex w-full max-w-xl flex-col overflow-hidden shadow-[0_24px_80px_rgba(0,0,0,0.6)]">
        <div
          className="flex items-center gap-2 border-b px-3 py-2"
          style={{ borderColor: 'var(--color-rule)' }}
        >
          <MagnifyingGlassIcon size={14} aria-hidden style={{ color: 'var(--color-ink-faint)' }} />
          <Input
            autoFocus
            aria-label="Search pages and projects"
            placeholder="Jump to a page or project…"
            value={query}
            className="border-0 bg-transparent px-0 focus:ring-0"
            onChange={(event) => {
              setQuery(event.target.value);
              setIndex(0);
            }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                setIndex((value) => Math.min(value + 1, Math.max(entries.length - 1, 0)));
              } else if (event.key === 'ArrowUp') {
                event.preventDefault();
                setIndex((value) => Math.max(value - 1, 0));
              } else if (event.key === 'Enter' && entries[index]) {
                event.preventDefault();
                entries[index]!.run();
                setOpen(false);
              }
            }}
          />
          <button
            type="button"
            aria-label="Close command palette"
            className="rounded-sm p-0.5 text-muted-foreground hover:bg-accent"
            onClick={() => setOpen(false)}
          >
            <XIcon size={14} aria-hidden />
          </button>
        </div>
        <div className="max-h-80 overflow-y-auto p-1" role="listbox">
          {entries.length === 0 ? (
            <p
              className="px-2 py-4 text-center text-[12px]"
              style={{ color: 'var(--color-ink-faint)' }}
            >
              No matching pages or projects.
            </p>
          ) : (
            entries.map((entry, entryIndex) => (
              <button
                key={entry.id}
                type="button"
                role="option"
                aria-selected={entryIndex === index}
                className={`flex w-full items-center justify-between gap-3 rounded-[2px] px-2 py-1.5 text-left text-[12px] ${
                  entryIndex === index ? 'bg-[var(--color-panel-raised)]' : ''
                }`}
                onMouseEnter={() => setIndex(entryIndex)}
                onClick={() => {
                  entry.run();
                  setOpen(false);
                }}
              >
                <span className="truncate">{entry.label}</span>
                <span className="shrink-0 text-[10px]" style={{ color: 'var(--color-ink-faint)' }}>
                  {entry.hint}
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
