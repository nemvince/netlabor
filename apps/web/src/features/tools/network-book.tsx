/** Project-scoped IPv4 network inventory: server-side, with comments. */

import { useMutation, useQuery } from '@tanstack/react-query';
import {
  BookmarkSimpleIcon as BookmarkPlus,
  PencilSimpleIcon as Pencil,
  TrashIcon as Trash2,
} from '@phosphor-icons/react';
import { useState } from 'react';
import { CopyButton } from '../../components/copy-button.tsx';
import { Input } from '../../components/field.tsx';
import { Notice } from '../../components/notice.tsx';
import { Loading } from '../../components/page.tsx';
import { Table, TBody, Td, THead, Th, Tr } from '../../components/table.tsx';
import { toast } from '../../components/toast.tsx';
import { orpc } from '../../lib/api.ts';
import { messageOf } from '../../lib/errors.ts';
import { queryClient } from '../../lib/query-client.ts';
import { hostRange, networkLabel, parseCidr } from './ipv4.ts';
import { Button } from '@netlabor/ui/components/button';

function invalidateNetworks() {
  void queryClient.invalidateQueries({ queryKey: orpc.networks.list.key() });
}

/** One-click "save this network" for a result row. */
export function RememberNetworkButton({
  cidr,
  name,
  projectId,
}: {
  cidr: string;
  name?: string;
  projectId: string | null;
}) {
  const save = useMutation({
    ...orpc.networks.create.mutationOptions(),
    onSuccess: (saved) => {
      invalidateNetworks();
      toast.success(`${saved.cidr} saved to Networks.`);
    },
    onError: (error) => toast.error(messageOf(error)),
  });
  return (
    <Button
      type="button"
      aria-label={`Save ${cidr} to Networks`}
      title={projectId ? 'Save to project Networks' : 'Select a project first'}
      disabled={!projectId || save.isPending}
      onClick={() => {
        if (!projectId) return;
        save.mutate({ projectId, cidr, name });
      }}
      variant="ghost"
      size="xs"
    >
      <BookmarkPlus size={12} aria-hidden />
    </Button>
  );
}

/** The project's network list, with add, inline edit, and delete. */
export function NetworksTool({ projectId }: { projectId: string | null }) {
  const networks = useQuery({
    ...orpc.networks.list.queryOptions({ input: { projectId: projectId ?? '' } }),
    enabled: projectId !== null,
    retry: false,
  });
  const [name, setName] = useState('');
  const [cidr, setCidr] = useState('10.0.0.0/24');
  const [comment, setComment] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editCidr, setEditCidr] = useState('');
  const [editComment, setEditComment] = useState('');

  const create = useMutation({
    ...orpc.networks.create.mutationOptions(),
    onSuccess: (saved) => {
      setError(null);
      setName('');
      setComment('');
      invalidateNetworks();
      toast.success(`${saved.cidr} saved to Networks.`);
    },
    onError: (caught) => setError(messageOf(caught)),
  });

  const update = useMutation({
    ...orpc.networks.update.mutationOptions(),
    onSuccess: (saved) => {
      setEditingId(null);
      invalidateNetworks();
      toast.success(`${saved.name} updated.`);
    },
    onError: (caught) => toast.error(messageOf(caught)),
  });

  const remove = useMutation({
    ...orpc.networks.delete.mutationOptions(),
    onSuccess: () => {
      invalidateNetworks();
      toast.success('Network removed.');
    },
    onError: (caught) => toast.error(messageOf(caught)),
  });

  function submit() {
    let normalized: string;
    try {
      const parsed = parseCidr(cidr);
      normalized = networkLabel(parsed.network, parsed.prefix);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
      return;
    }
    if (!projectId) {
      setError('Select a project first.');
      return;
    }
    setError(null);
    create.mutate({ projectId, cidr: normalized, name: name.trim() || undefined, comment });
  }

  function startEdit(network: { id: string; name: string; cidr: string; comment: string }) {
    setEditingId(network.id);
    setEditName(network.name);
    setEditCidr(network.cidr);
    setEditComment(network.comment);
  }

  function submitEdit(id: string) {
    let normalized: string;
    try {
      const parsed = parseCidr(editCidr);
      normalized = networkLabel(parsed.network, parsed.prefix);
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : String(caught));
      return;
    }
    update.mutate({
      id,
      projectId: projectId ?? '',
      cidr: normalized,
      name: editName.trim(),
      comment: editComment,
    });
  }

  if (!projectId) {
    return <Notice tone="info">Select a project to view or save its networks.</Notice>;
  }

  const rows = networks.data ?? [];
  return (
    <div className="mt-4 flex flex-col gap-3">
      <p className="max-w-2xl text-[12px]" style={{ color: 'var(--color-ink-faint)' }}>
        Saved networks belong to this project. Save one from any subnet tool, or add one by hand
        with a name and comment for the project&apos;s team.
      </p>
      <div className="nb-panel p-3">
        <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.4fr)_auto]">
          <label className="flex flex-col gap-1 text-[11px]">
            <span style={{ color: 'var(--color-ink-faint)' }}>Name</span>
            <Input
              value={name}
              placeholder="Office LAN"
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <label className="flex flex-col gap-1 text-[11px]">
            <span style={{ color: 'var(--color-ink-faint)' }}>Network</span>
            <Input
              className="tabular"
              value={cidr}
              placeholder="10.0.0.0/24"
              spellCheck={false}
              onChange={(event) => setCidr(event.target.value)}
            />
          </label>
          <label className="flex flex-col gap-1 text-[11px]">
            <span style={{ color: 'var(--color-ink-faint)' }}>Comment</span>
            <Input
              value={comment}
              placeholder="VLAN 20 · classroom B"
              onChange={(event) => setComment(event.target.value)}
            />
          </label>
          <Button
            type="button"
            onClick={submit}
            disabled={create.isPending}
            className="self-end"
            variant="default"
            size="sm"
          >
            <BookmarkPlus size={13} aria-hidden /> {create.isPending ? 'Saving…' : 'Remember'}
          </Button>
        </div>
        {error ? <Notice tone="error">{error}</Notice> : null}
      </div>
      {networks.isPending ? (
        <Loading label="Reading project networks…" />
      ) : networks.isError ? (
        <Notice tone="error">{messageOf(networks.error)}</Notice>
      ) : rows.length === 0 ? (
        <p className="text-[12px]" style={{ color: 'var(--color-ink-faint)' }}>
          No networks saved yet.
        </p>
      ) : (
        <Table label="Saved networks" maxHeight={520} stickyHead>
          <THead>
            <Th>Name</Th>
            <Th>Network</Th>
            <Th>Host range</Th>
            <Th align="right">Usable</Th>
            <Th>Comment</Th>
            <Th>Added by</Th>
            <Th align="right">Actions</Th>
          </THead>
          <TBody>
            {rows.map((network) => {
              const parsed = parseCidr(network.cidr);
              const editing = editingId === network.id;
              return (
                <Tr key={network.id}>
                  {editing ? (
                    <>
                      <Td>
                        <Input
                          aria-label={`Name for ${network.cidr}`}
                          value={editName}
                          onChange={(event) => setEditName(event.target.value)}
                        />
                      </Td>
                      <Td>
                        <Input
                          aria-label={`CIDR for ${network.cidr}`}
                          className="tabular"
                          value={editCidr}
                          spellCheck={false}
                          onChange={(event) => setEditCidr(event.target.value)}
                        />
                      </Td>
                      <Td mono>{hostRange(parsed)}</Td>
                      <Td mono align="right">
                        {parsed.usable.toLocaleString()}
                      </Td>
                      <Td>
                        <Input
                          aria-label={`Comment for ${network.cidr}`}
                          value={editComment}
                          onChange={(event) => setEditComment(event.target.value)}
                        />
                      </Td>
                      <Td>{network.createdByName ?? '—'}</Td>
                      <Td align="right">
                        <span className="flex items-center justify-end gap-1">
                          <Button
                            type="button"
                            disabled={update.isPending}
                            onClick={() => submitEdit(network.id)}
                            variant="default"
                            size="xs"
                          >
                            Save
                          </Button>
                          <Button
                            type="button"
                            onClick={() => setEditingId(null)}
                            variant="ghost"
                            size="xs"
                          >
                            Cancel
                          </Button>
                        </span>
                      </Td>
                    </>
                  ) : (
                    <>
                      <Td>{network.name}</Td>
                      <Td mono>{network.cidr}</Td>
                      <Td mono>{hostRange(parsed)}</Td>
                      <Td mono align="right">
                        {parsed.usable.toLocaleString()}
                      </Td>
                      <Td>
                        <span
                          className="block max-w-[260px] truncate"
                          title={network.comment || undefined}
                          style={{ color: network.comment ? undefined : 'var(--color-ink-faint)' }}
                        >
                          {network.comment || '—'}
                        </span>
                      </Td>
                      <Td>{network.createdByName ?? '—'}</Td>
                      <Td align="right">
                        <span className="flex items-center justify-end gap-1">
                          <CopyButton value={network.cidr} label="Copy network" />
                          <Button
                            type="button"
                            aria-label={`Edit ${network.name}`}
                            title="Edit network"
                            onClick={() => startEdit(network)}
                            variant="ghost"
                            size="xs"
                          >
                            <Pencil size={12} aria-hidden />
                          </Button>
                          <Button
                            type="button"
                            aria-label={`Remove ${network.name}`}
                            title="Remove from Networks"
                            disabled={remove.isPending}
                            onClick={() => remove.mutate({ id: network.id, projectId })}
                            variant="ghost"
                            size="xs"
                          >
                            <Trash2 size={12} aria-hidden />
                          </Button>
                        </span>
                      </Td>
                    </>
                  )}
                </Tr>
              );
            })}
          </TBody>
        </Table>
      )}
      <p className="text-[10px]" style={{ color: 'var(--color-ink-faint)' }}>
        {rows.length} saved
      </p>
    </div>
  );
}
