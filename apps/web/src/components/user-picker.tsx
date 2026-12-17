import type { DirectoryUser } from '@netlabor/contract';
import { useQuery } from '@tanstack/react-query';
import { MagnifyingGlassIcon } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { orpc } from '../lib/api.ts';
import { messageOf } from '../lib/errors.ts';
import { Input } from './field.tsx';

function initials(user: DirectoryUser): string {
  const source = (user.displayName ?? user.username).trim();
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return `${parts[0]![0] ?? ''}${parts[1]![0] ?? ''}`.toUpperCase();
  return source.slice(0, 2).toUpperCase() || '?';
}

/**
 * GitHub-style people search: results appear only once the user types, with
 * keyboard selection and no directory dump on focus.
 */
export function UserPicker({
  id,
  label,
  placeholder = 'Search by name or username',
  excludeIds = [],
  onSelect,
  autoFocus = false,
  keepOpen = false,
}: {
  id: string;
  label: string;
  placeholder?: string;
  excludeIds?: string[];
  onSelect: (user: DirectoryUser) => void;
  autoFocus?: boolean;
  keepOpen?: boolean;
}) {
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query.trim()), 200);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    function onPointerDown(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, []);

  const search = useQuery({
    ...orpc.users.lookup.queryOptions({
      input: { search: debounced, limit: 10 },
    }),
    enabled: debounced !== '',
    retry: false,
  });

  const results = (search.data ?? []).filter((user) => !excludeIds.includes(user.id));
  const searching = debounced !== '' && (query.trim() !== debounced || search.isFetching);

  function choose(user: DirectoryUser) {
    onSelect(user);
    if (!keepOpen) {
      setQuery('');
      setDebounced('');
      setOpen(false);
    }
    setActiveIndex(0);
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setOpen(true);
      setActiveIndex((index) => Math.min(index + 1, Math.max(results.length - 1, 0)));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((index) => Math.max(index - 1, 0));
    } else if (event.key === 'Enter' && open && results[activeIndex]) {
      event.preventDefault();
      choose(results[activeIndex]!);
    } else if (event.key === 'Escape') {
      setOpen(false);
    }
  }

  return (
    <div ref={rootRef} className="relative flex flex-col gap-1">
      <label htmlFor={id} className="text-xs font-medium text-muted-foreground">
        {label}
      </label>
      <div className="relative">
        <MagnifyingGlassIcon
          size={13}
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          id={id}
          autoComplete="off"
          autoFocus={autoFocus}
          role="combobox"
          aria-expanded={open && query.trim() !== ''}
          aria-controls={`${id}-results`}
          aria-autocomplete="list"
          value={query}
          placeholder={placeholder}
          className="pl-7"
          onChange={(event) => {
            setQuery(event.target.value);
            setActiveIndex(0);
            setOpen(event.target.value.trim() !== '');
          }}
          onFocus={() => {
            if (query.trim() !== '') setOpen(true);
          }}
          onKeyDown={onKeyDown}
        />
      </div>
      {open && query.trim() !== '' ? (
        <div
          id={`${id}-results`}
          role="listbox"
          className="nb-panel absolute top-full right-0 left-0 z-50 mt-1 max-h-64 overflow-y-auto p-1 shadow-lg"
        >
          {search.isError ? (
            <p className="px-2 py-1.5 text-[11px] text-destructive">{messageOf(search.error)}</p>
          ) : searching ? (
            <p className="px-2 py-1.5 text-[11px] text-muted-foreground">Searching…</p>
          ) : results.length === 0 ? (
            <p className="px-2 py-1.5 text-[11px] text-muted-foreground">No matching people.</p>
          ) : (
            results.map((user, index) => (
              <button
                key={user.id}
                type="button"
                role="option"
                aria-selected={index === activeIndex}
                className={`flex w-full items-center gap-2 rounded-[2px] px-2 py-1.5 text-left text-[12px] outline-none ${
                  index === activeIndex ? 'bg-[var(--color-panel-raised)]' : ''
                }`}
                onMouseEnter={() => setActiveIndex(index)}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(user)}
              >
                <span
                  aria-hidden
                  className="flex size-6 shrink-0 items-center justify-center rounded-full border text-[10px] font-medium"
                  style={{
                    borderColor: 'var(--color-rule-strong)',
                    background: 'var(--color-panel-sunken)',
                    color: 'var(--color-ink-dim)',
                  }}
                >
                  {initials(user)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">
                    {user.displayName ?? user.username}
                  </span>
                  <span
                    className="block truncate text-[10px]"
                    style={{ color: 'var(--color-ink-faint)' }}
                  >
                    @{user.username}
                  </span>
                </span>
              </button>
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}
