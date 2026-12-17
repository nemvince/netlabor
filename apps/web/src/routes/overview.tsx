import type { ProjectRow } from '@netlabor/contract';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import {
  CopyIcon as Copy,
  DotsThreeIcon as More,
  FolderSimpleIcon as Folder,
  LockIcon as Lock,
  PlusIcon as Plus,
  SlidersHorizontalIcon as Settings2,
  TrashIcon as Trash,
  UploadSimpleIcon as Upload,
  UsersThreeIcon as Users,
} from '@phosphor-icons/react';
import { useDeferredValue, useState } from 'react';
import { Badge } from '../components/badge.tsx';
import { ConfirmDialog } from '../components/confirm-dialog.tsx';
import { EmptyState } from '../components/empty-state.tsx';
import { Select } from '../components/field.tsx';
import { Loading, Page, PageHeader } from '../components/page.tsx';
import { SearchInput } from '../components/search-input.tsx';
import { toast } from '../components/toast.tsx';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuTrigger,
} from '@netlabor/ui/components/dropdown-menu';
import { useMe } from '../features/auth/use-me.ts';
import {
  CreateProjectDialog,
  DuplicateProjectDialog,
  ImportProjectDialog,
} from '../features/projects/project-dialogs.tsx';
import { ProjectSettingsDialog } from '../features/projects/project-settings-dialog.tsx';
import { orpc } from '../lib/api.ts';
import { messageOf } from '../lib/errors.ts';
import { formatStamp } from '../lib/format.ts';
import { queryClient } from '../lib/query-client.ts';
import { Button } from '@netlabor/ui/components/button';

function initials(value: string): string {
  const parts = value.trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return `${parts[0]![0] ?? ''}${parts[1]![0] ?? ''}`.toUpperCase();
  return value.trim().slice(0, 2).toUpperCase() || '?';
}

function ProjectThumb({ project }: { project: ProjectRow }) {
  // Deterministic mini topology from the project id and counts, so cards feel
  // like project previews without fetching every project's nodes.
  const seed = [...project.id].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) >>> 0, 7);
  const count = Math.min(Math.max(project.nodeCount, 1), 6);
  const points = Array.from({ length: count }, (_, index) => {
    const angle = ((seed + index * 137) % 360) * (Math.PI / 180);
    const radius = 12 + ((seed >> (index % 8)) & 3) * 3;
    return { x: 50 + Math.cos(angle) * radius, y: 27 + Math.sin(angle) * 13 };
  });
  return (
    <div
      aria-hidden
      className="relative h-16 overflow-hidden rounded-[3px] border"
      style={{
        borderColor: 'var(--color-rule)',
        background:
          'radial-gradient(circle at 1px 1px, rgba(244,246,248,0.12) 1px, transparent 0) 0 0 / 12px 12px, var(--color-panel-sunken)',
      }}
    >
      {project.nodeCount === 0 ? (
        <Folder
          size={20}
          className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2"
          style={{ color: 'var(--color-rule-strong)' }}
        />
      ) : (
        <svg viewBox="0 0 100 54" className="absolute inset-0 h-full w-full">
          {project.linkCount > 0
            ? points
                .slice(1)
                .map((point, index) => (
                  <line
                    key={index}
                    x1={points[index]!.x}
                    y1={points[index]!.y}
                    x2={point.x}
                    y2={point.y}
                    stroke="var(--color-rule-strong)"
                    strokeWidth="1"
                  />
                ))
            : null}
          {points.map((point, index) => (
            <circle
              key={index}
              cx={point.x}
              cy={point.y}
              r="2.6"
              fill={index === 0 ? 'var(--color-copper)' : 'var(--color-ink-faint)'}
            />
          ))}
        </svg>
      )}
    </div>
  );
}

const CARD_MENU_ITEM =
  'flex cursor-pointer items-center gap-2 rounded-[2px] px-2 py-1.5 text-[12px] outline-none data-[highlighted]:bg-white/[0.06]';

function ProjectCard({
  project,
  owned,
  onOpenSettings,
  onDuplicate,
  onDelete,
}: {
  project: ProjectRow;
  owned: boolean;
  onOpenSettings: (project: ProjectRow) => void;
  onDuplicate: (project: ProjectRow) => void;
  onDelete: (project: ProjectRow) => void;
}) {
  return (
    <div
      className="group relative flex min-w-0 flex-col gap-3 rounded-[4px] border p-3.5 transition-colors hover:border-[var(--color-rule-strong)] hover:bg-[var(--color-panel-raised)]"
      style={{ borderColor: 'var(--color-rule)', background: 'var(--color-panel)' }}
    >
      <div className="absolute top-2 right-2 z-10">
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                type="button"
                aria-label={`Actions for ${project.name}`}
                title={`Actions for ${project.name}`}
                variant="ghost"
                size="xs"
              >
                <More size={15} aria-hidden />
              </Button>
            }
          />
          <DropdownMenuPortal>
            <DropdownMenuContent
              align="end"
              sideOffset={4}
              className="z-50 min-w-44 rounded-[3px] border p-1"
              style={{
                background: 'var(--color-panel)',
                borderColor: 'var(--color-rule-strong)',
                boxShadow: '0 12px 32px rgba(0,0,0,0.4)',
              }}
            >
              <DropdownMenuItem className={CARD_MENU_ITEM} onClick={() => onOpenSettings(project)}>
                <Settings2 size={13} aria-hidden /> Settings…
              </DropdownMenuItem>
              <DropdownMenuItem className={CARD_MENU_ITEM} onClick={() => onDuplicate(project)}>
                <Copy size={13} aria-hidden /> Duplicate…
              </DropdownMenuItem>
              <DropdownMenuItem
                className={CARD_MENU_ITEM}
                onClick={() => {
                  const url = `${window.location.origin}/projects/${project.id}`;
                  void navigator.clipboard
                    .writeText(url)
                    .then(() => toast.success('Project link copied.'))
                    .catch(() => toast.error('Could not copy the project link.'));
                }}
              >
                <Copy size={13} aria-hidden /> Copy link
              </DropdownMenuItem>
              <DropdownMenuItem
                className={`${CARD_MENU_ITEM} text-[var(--color-signal-down)]`}
                onClick={() => onDelete(project)}
              >
                <Trash size={13} aria-hidden /> Delete…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenuPortal>
        </DropdownMenu>
      </div>

      <Link
        to="/projects/$projectId"
        params={{ projectId: project.id }}
        className="flex min-w-0 flex-col gap-3"
        style={{ color: 'inherit' }}
      >
        <ProjectThumb project={project} />
        <div className="min-w-0 pr-6">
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

        <div className="flex flex-wrap items-center gap-1">
          <Badge tone={project.status === 'opened' ? 'up' : 'neutral'}>{project.status}</Badge>
          <Badge tone={owned ? 'copper' : 'info'}>{owned ? 'owned' : 'shared'}</Badge>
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
    </div>
  );
}

/** Drive-like home: projects are the destination, search and create stay up front. */
export function OverviewPage() {
  const { me, can } = useMe();
  const navigate = useNavigate();
  const canRead = can('project.read') || can('project.create');
  const canCreate = can('project.create') || can('project.write');
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search.trim());
  const [status, setStatus] = useState<'' | 'opened' | 'closed'>('');
  const [scope, setScope] = useState<'' | 'owned' | 'shared'>('');
  const [createOpen, setCreateOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [settingsTarget, setSettingsTarget] = useState<ProjectRow | null>(null);
  const [duplicateTarget, setDuplicateTarget] = useState<ProjectRow | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ProjectRow | null>(null);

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
  const remove = useMutation({
    ...orpc.projects.delete.mutationOptions(),
    onSuccess: () => {
      setDeleteTarget(null);
      void queryClient.invalidateQueries({ queryKey: orpc.projects.list.key() });
      toast.success('Project deleted.');
    },
    onError: (error) => toast.error(messageOf(error)),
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

  const allRows = projects.data ?? [];
  const rows = allRows.filter((project) => {
    if (scope === '' || me === null) return true;
    const owned = project.ownerId === me.id;
    return scope === 'owned' ? owned : !owned;
  });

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
        <Select
          aria-label="Filter project ownership"
          style={{ width: 140 }}
          value={scope}
          onChange={(event) => setScope(event.target.value as '' | 'owned' | 'shared')}
        >
          <option value="">All projects</option>
          <option value="owned">Owned</option>
          <option value="shared">Shared with me</option>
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
              <ProjectCard
                key={project.id}
                project={project}
                owned={me?.id === project.ownerId}
                onOpenSettings={setSettingsTarget}
                onDuplicate={setDuplicateTarget}
                onDelete={(target) => {
                  remove.reset();
                  setDeleteTarget(target);
                }}
              />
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
      {settingsTarget ? (
        <ProjectSettingsDialog
          project={settingsTarget}
          onOpenChange={(open) => {
            if (!open) setSettingsTarget(null);
          }}
        />
      ) : null}
      {duplicateTarget ? (
        <DuplicateProjectDialog
          project={duplicateTarget}
          onOpenChange={(open) => {
            if (!open) setDuplicateTarget(null);
          }}
          onCompleted={(projectId) => {
            toast.success(`Project duplicated as ${projectId.slice(0, 8)}.`);
          }}
        />
      ) : null}
      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteTarget(null);
            remove.reset();
          }
        }}
        title={`Delete ${deleteTarget?.name ?? 'project'}?`}
        description="This removes the project, its topology, files, and dataplane objects."
        confirmLabel="Delete project"
        pending={remove.isPending}
        error={remove.error}
        onConfirm={() => {
          if (deleteTarget) remove.mutate({ id: deleteTarget.id });
        }}
      />
    </Page>
  );
}
