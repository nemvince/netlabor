import type { ProjectRow } from '@netlabor/contract';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import {
  FolderSimpleIcon as Folder,
  LockIcon as Lock,
  PlusIcon as Plus,
  UploadSimpleIcon as Upload,
  UsersThreeIcon as Users,
} from '@phosphor-icons/react';
import { useDeferredValue, useState } from 'react';
import { Badge } from '../components/badge.tsx';
import { EmptyState } from '../components/empty-state.tsx';
import { Select } from '../components/field.tsx';
import { Loading, Page, PageHeader } from '../components/page.tsx';
import { SearchInput } from '../components/search-input.tsx';
import { toast } from '../components/toast.tsx';
import { useMe } from '../features/auth/use-me.ts';
import { CreateProjectDialog, ImportProjectDialog } from '../features/projects/project-dialogs.tsx';
import { orpc } from '../lib/api.ts';
import { messageOf } from '../lib/errors.ts';
import { formatStamp } from '../lib/format.ts';
import { Button } from '@netlabor/ui/components/button';

function initials(value: string): string {
  const parts = value.trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return `${parts[0]![0] ?? ''}${parts[1]![0] ?? ''}`.toUpperCase();
  return value.trim().slice(0, 2).toUpperCase() || '?';
}

function ProjectCard({ project }: { project: ProjectRow }) {
  return (
    <Link
      to="/projects/$projectId"
      params={{ projectId: project.id }}
      className="group flex min-w-0 flex-col gap-3 rounded-[4px] border p-3.5 transition-colors hover:border-[var(--color-rule-strong)] hover:bg-[var(--color-panel-raised)]"
      style={{
        borderColor: 'var(--color-rule)',
        background: 'var(--color-panel)',
        color: 'inherit',
      }}
    >
      <div className="flex items-start gap-3">
        <span
          aria-hidden
          className="flex size-10 shrink-0 items-center justify-center rounded-[4px]"
          style={{ background: 'color-mix(in oklab, var(--color-copper) 14%, transparent)' }}
        >
          <Folder size={21} style={{ color: 'var(--color-copper)' }} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-semibold group-hover:underline">
            {project.name}
          </div>
          <div
            className="mt-0.5 line-clamp-2 min-h-[2.4em] text-[11px]"
            style={{ color: 'var(--color-ink-faint)' }}
          >
            {project.description || 'No description'}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1">
        <Badge tone={project.status === 'opened' ? 'up' : 'neutral'}>{project.status}</Badge>
        {project.locked ? (
          <Badge tone="warn">
            <Lock size={9} aria-hidden /> locked
          </Badge>
        ) : null}
        {project.autoStart ? <Badge tone="info">auto-start</Badge> : null}
      </div>

      <div
        className="mt-auto flex items-center justify-between gap-2 border-t pt-2.5 text-[11px]"
        style={{ borderColor: 'var(--color-rule)', color: 'var(--color-ink-faint)' }}
      >
        <span className="flex min-w-0 items-center gap-1.5">
          <span
            aria-hidden
            className="flex size-4 shrink-0 items-center justify-center rounded-full border text-[8px] font-medium"
            style={{ borderColor: 'var(--color-rule-strong)' }}
          >
            {initials(project.ownerName)}
          </span>
          <span className="truncate">{project.ownerName}</span>
        </span>
        <span className="tabular shrink-0">
          {project.nodeCount} node{project.nodeCount === 1 ? '' : 's'} · {project.linkCount} link
          {project.linkCount === 1 ? '' : 's'}
        </span>
      </div>
      <div className="tabular text-[10px]" style={{ color: 'var(--color-ink-faint)' }}>
        Updated {formatStamp(project.updatedAt)}
      </div>
    </Link>
  );
}

/** Drive-like home: projects are the destination, search and create stay up front. */
export function OverviewPage() {
  const { can } = useMe();
  const navigate = useNavigate();
  const canRead = can('project.read') || can('project.create');
  const canCreate = can('project.create') || can('project.write');
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search.trim());
  const [status, setStatus] = useState<'' | 'opened' | 'closed'>('');
  const [createOpen, setCreateOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  const projects = useQuery({
    ...orpc.projects.list.queryOptions({
      input: {
        ...(deferredSearch === '' ? {} : { search: deferredSearch }),
        ...(status === '' ? {} : { status }),
        includeClosed: true,
        limit: 100,
        offset: 0,
      },
    }),
    enabled: canRead,
    refetchInterval: 20_000,
  });

  if (!canRead) {
    return (
      <Page>
        <PageHeader
          title="Home"
          description="Your projects will appear here once an administrator grants you access."
        />
      </Page>
    );
  }

  const rows = projects.data ?? [];

  return (
    <Page>
      <PageHeader
        title="Home"
        description="Open a project to enter its workspace, or start a new one."
        actions={
          canCreate ? (
            <>
              <Button type="button" onClick={() => setImportOpen(true)} variant="outline" size="sm">
                <Upload size={14} aria-hidden /> Import
              </Button>
              <Button type="button" onClick={() => setCreateOpen(true)} variant="default" size="sm">
                <Plus size={14} aria-hidden /> New project
              </Button>
            </>
          ) : null
        }
      />

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <SearchInput
          label="Search projects"
          placeholder="Search projects"
          wrapperClassName="min-w-[240px] max-w-xl flex-1"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <Select
          aria-label="Filter project status"
          style={{ width: 150 }}
          value={status}
          onChange={(event) => setStatus(event.target.value as '' | 'opened' | 'closed')}
        >
          <option value="">All statuses</option>
          <option value="opened">Opened</option>
          <option value="closed">Closed</option>
        </Select>
        <span
          className="ml-auto flex items-center gap-1.5 text-[11px]"
          style={{ color: 'var(--color-ink-faint)' }}
        >
          <Users size={13} aria-hidden />
          {rows.length} project{rows.length === 1 ? '' : 's'}
        </span>
      </div>

      <div className="mt-5">
        {projects.isPending ? (
          <Loading label="Reading projects…" />
        ) : projects.isError ? (
          <EmptyState
            icon={Folder}
            title="Projects could not be read"
            description={messageOf(projects.error)}
          />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={Folder}
            title={deferredSearch || status ? 'No projects match' : 'No projects yet'}
            description={
              deferredSearch || status
                ? 'Try a different search or status filter.'
                : 'Create your first project to start building a topology.'
            }
            action={
              canCreate ? (
                <Button
                  type="button"
                  onClick={() => setCreateOpen(true)}
                  variant="default"
                  size="sm"
                >
                  <Plus size={14} aria-hidden /> New project
                </Button>
              ) : null
            }
          />
        ) : (
          <div
            aria-label="Projects"
            className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
          >
            {rows.map((project) => (
              <ProjectCard key={project.id} project={project} />
            ))}
          </div>
        )}
      </div>

      {createOpen ? (
        <CreateProjectDialog
          onOpenChange={setCreateOpen}
          onCreated={(project) => {
            toast.success(`Project ${project.name} created.`);
            void navigate({ to: '/projects/$projectId', params: { projectId: project.id } });
          }}
        />
      ) : null}
      {importOpen ? (
        <ImportProjectDialog
          onOpenChange={setImportOpen}
          onCompleted={(projectId) => {
            toast.success(`Project imported as ${projectId.slice(0, 8)}.`);
            void navigate({ to: '/projects/$projectId', params: { projectId } });
          }}
        />
      ) : null}
    </Page>
  );
}
