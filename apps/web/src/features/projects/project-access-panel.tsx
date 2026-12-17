import { zodResolver } from '@hookform/resolvers/zod';
import { PROJECT_ROLE_NAMES } from '@netlabor/contract';
import type { DirectoryUser } from '@netlabor/contract';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  CopyIcon as Copy,
  LinkIcon as Link2,
  TrashIcon as Trash2,
  UserPlusIcon as UserPlus,
  XIcon as X,
} from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { Field, Input, Select } from '../../components/field.tsx';
import { Notice } from '../../components/notice.tsx';
import { Loading, Spinner } from '../../components/page.tsx';
import { Table, TBody, Td, THead, Th, Tr } from '../../components/table.tsx';
import { toast } from '../../components/toast.tsx';
import { UserPicker } from '../../components/user-picker.tsx';
import { client, orpc } from '../../lib/api.ts';
import { messageOf } from '../../lib/errors.ts';
import { formatStamp } from '../../lib/format.ts';
import { queryClient } from '../../lib/query-client.ts';
import { Button } from '@netlabor/ui/components/button';

const grantSchema = z.object({
  subjectType: z.enum(['user', 'group']),
  subjectId: z.string().min(1, 'choose a user or a group'),
  roleId: z.string().min(1, 'choose a role'),
});

type GrantValues = z.infer<typeof grantSchema>;

function invalidateGrants() {
  void queryClient.invalidateQueries({ queryKey: orpc.grants.list.key() });
  void queryClient.invalidateQueries({ queryKey: orpc.auth.me.key() });
  void queryClient.invalidateQueries({ queryKey: orpc.projects.list.key() });
}

/** Project access: grants, revocable share links, and the grant form. */
export function ProjectAccessPanel({ projectId }: { projectId: string }) {
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [ttlHours, setTtlHours] = useState(24);
  const [selectedUser, setSelectedUser] = useState<DirectoryUser | null>(null);
  const [createdLink, setCreatedLink] = useState<{ path: string; expiresAt: string } | null>(null);

  const grants = useQuery({
    ...orpc.grants.list.queryOptions({ input: { projectId } }),
    retry: false,
  });
  const groups = useQuery({
    ...orpc.groups.list.queryOptions({ input: {} }),
    retry: false,
  });
  const roles = useQuery({
    ...orpc.roles.list.queryOptions({ input: {} }),
    retry: false,
  });

  const form = useForm<GrantValues>({
    resolver: zodResolver(grantSchema),
    defaultValues: { subjectType: 'user', subjectId: '', roleId: '' },
  });
  const subjectType = form.watch('subjectType');

  // reset subject when type changes.
  useEffect(() => {
    form.setValue('subjectId', '');
    setSelectedUser(null);
  }, [subjectType, form]);

  const create = useMutation({
    ...orpc.grants.create.mutationOptions(),
    onSuccess: (grant) => {
      setError(null);
      setNotice(`${grant.subjectName} now holds the ${grant.roleName} role on this project.`);
      form.reset({ subjectType: grant.subjectType, subjectId: '', roleId: '' });
      setSelectedUser(null);
      invalidateGrants();
    },
    onError: (createError) => setError(messageOf(createError)),
  });

  const shareLinks = useQuery({
    ...orpc.shares.list.queryOptions({ input: { projectId } }),
    retry: false,
  });
  const createLink = useMutation({
    mutationFn: () => client.shares.create({ projectId, ttlHours }),
    onSuccess: (link) => {
      setError(null);
      setCreatedLink({ path: link.path, expiresAt: link.expiresAt });
      setNotice('Share link created. Copy it now; it is only shown once.');
      toast.success('Share link created.');
      void queryClient.invalidateQueries({ queryKey: orpc.shares.list.key() });
    },
    onError: (linkError) => setError(messageOf(linkError)),
  });
  const revokeLink = useMutation({
    mutationFn: (id: string) => client.shares.revoke({ id, projectId }),
    onSuccess: () => {
      setError(null);
      setNotice('Share link revoked.');
      toast.success('Share link revoked.');
      void queryClient.invalidateQueries({ queryKey: orpc.shares.list.key() });
    },
    onError: (revokeError) => setError(messageOf(revokeError)),
  });

  async function copyShareLink() {
    if (!createdLink) return;
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${createdLink.path}`);
      setNotice('Share link copied to the clipboard.');
    } catch {
      setNotice('Copy failed; select the link and copy it manually.');
    }
  }

  const changeRole = useMutation({
    ...orpc.grants.create.mutationOptions(),
    onSuccess: (grant) => {
      setError(null);
      setNotice(`${grant.subjectName} now holds the ${grant.roleName} role on this project.`);
      toast.success(`${grant.subjectName} is now ${grant.roleName}.`);
      invalidateGrants();
    },
    onError: (changeError) => setError(messageOf(changeError)),
  });

  const remove = useMutation({
    ...orpc.grants.delete.mutationOptions(),
    onSuccess: () => {
      setError(null);
      setNotice('Grant removed.');
      toast.success('Grant removed.');
      invalidateGrants();
    },
    onError: (removeError) => setError(messageOf(removeError)),
  });

  function submit(values: GrantValues) {
    setNotice(null);
    create.mutate({
      projectId,
      subjectType: values.subjectType,
      subjectId: values.subjectId,
      roleId: values.roleId,
    });
  }

  const grantRows = grants.data ?? [];
  const assignableRoles = (roles.data ?? []).filter((role) =>
    (PROJECT_ROLE_NAMES as readonly string[]).includes(role.name),
  );
  const projectRoleOrder = PROJECT_ROLE_NAMES as readonly string[];
  assignableRoles.sort((left, right) => {
    const leftIndex = projectRoleOrder.indexOf(left.name);
    const rightIndex = projectRoleOrder.indexOf(right.name);
    if (leftIndex === -1 && rightIndex === -1) return left.name.localeCompare(right.name);
    if (leftIndex === -1) return 1;
    if (rightIndex === -1) return -1;
    return leftIndex - rightIndex;
  });
  const subjectOptions =
    subjectType === 'group'
      ? (groups.data ?? []).map((group) => ({ id: group.id, label: group.name }))
      : [];

  const pending = create.isPending || remove.isPending || changeRole.isPending;
  const linkPending = createLink.isPending || revokeLink.isPending;

  return (
    <div className="flex flex-col gap-4">
      {error ? <Notice tone="error">{error}</Notice> : null}
      {notice ? <Notice tone="success">{notice}</Notice> : null}

      <div
        className="flex flex-col gap-2 border-b pb-4"
        style={{ borderColor: 'var(--color-rule)' }}
      >
        <div className="flex items-center gap-1.5 text-[12px] font-medium">
          <Link2 size={13} aria-hidden /> Read-only link
        </div>
        <p className="text-[11px]" style={{ color: 'var(--color-ink-dim)' }}>
          Anyone with the link opens this project as a guest with the viewer role. The link expires
          on its own, and redeeming it replaces whatever session that browser had.
        </p>
        <div className="flex items-end gap-2">
          <Field label="Expires after" htmlFor="share-ttl">
            <Select
              id="share-ttl"
              value={ttlHours}
              onChange={(event) => setTtlHours(Number(event.target.value))}
            >
              <option value={1}>1 hour</option>
              <option value={24}>24 hours</option>
              <option value={72}>3 days</option>
              <option value={168}>7 days</option>
            </Select>
          </Field>
          <Button
            type="button"
            disabled={createLink.isPending}
            onClick={() => createLink.mutate()}
            variant="default"
            size="xs"
          >
            {createLink.isPending ? (
              <>
                <Spinner size={11} /> Creating…
              </>
            ) : (
              'Create link'
            )}
          </Button>
        </div>
        {createdLink ? (
          <div className="flex items-center gap-2">
            <Input
              readOnly
              aria-label="Share link"
              value={`${window.location.origin}${createdLink.path}`}
              onFocus={(event) => event.currentTarget.select()}
            />
            <Button type="button" onClick={copyShareLink} variant="outline" size="xs">
              <Copy size={12} aria-hidden /> Copy
            </Button>
          </div>
        ) : null}
        {shareLinks.isError ? (
          <Notice tone="error">{messageOf(shareLinks.error)}</Notice>
        ) : (shareLinks.data ?? []).length > 0 ? (
          <ul className="flex flex-col gap-1">
            {(shareLinks.data ?? []).map((link) => (
              <li key={link.id} className="flex items-center gap-2 text-[11px]">
                <span className="tabular" style={{ color: 'var(--color-ink-faint)' }}>
                  expires {new Date(link.expiresAt).toLocaleString()}
                </span>
                <span style={{ color: 'var(--color-ink-faint)' }}>
                  · {link.createdByName ?? 'unknown'}
                </span>
                <Button
                  type="button"
                  disabled={linkPending}
                  onClick={() => revokeLink.mutate(link.id)}
                  className="ml-auto"
                  variant="ghost"
                  size="xs"
                >
                  {revokeLink.isPending ? (
                    <>
                      <Spinner size={11} /> Revoking…
                    </>
                  ) : (
                    <>
                      <Trash2 size={12} aria-hidden /> Revoke
                    </>
                  )}
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      {grants.isPending ? (
        <Loading label="Reading grants…" />
      ) : grants.isError ? (
        <Notice tone="error">{messageOf(grants.error)}</Notice>
      ) : grantRows.length === 0 ? (
        <p className="text-[12px]" style={{ color: 'var(--color-ink-dim)' }}>
          Only the project owner and administrators can reach this project. Add a grant to invite
          someone else.
        </p>
      ) : (
        <Table label="Project grants">
          <THead>
            <Th>Member</Th>
            <Th>Type</Th>
            <Th>Role</Th>
            <Th align="right">Action</Th>
          </THead>
          <TBody>
            {grantRows.map((grant) => (
              <Tr key={grant.id}>
                <Td>
                  <span className="flex items-center gap-2">
                    <span
                      aria-hidden
                      className="flex size-6 shrink-0 items-center justify-center rounded-full border text-[9px] font-medium"
                      style={{
                        borderColor: 'var(--color-rule-strong)',
                        background: 'var(--color-panel-sunken)',
                      }}
                    >
                      {grant.subjectName.slice(0, 2).toUpperCase()}
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate text-[12px]">{grant.subjectName}</span>
                      <span
                        className="block text-[10px]"
                        style={{ color: 'var(--color-ink-faint)' }}
                      >
                        {grant.lastActiveAt
                          ? `last active ${formatStamp(grant.lastActiveAt)}`
                          : grant.subjectType === 'user'
                            ? 'never signed in'
                            : 'group'}
                      </span>
                    </span>
                  </span>
                </Td>
                <Td>
                  <span className="nb-rule-label">{grant.subjectType}</span>
                </Td>
                <Td>
                  <Select
                    aria-label={`Role for ${grant.subjectName}`}
                    title={
                      assignableRoles.find((role) => role.id === grant.roleId)?.description ?? ''
                    }
                    value={grant.roleId}
                    disabled={pending}
                    onChange={(event) =>
                      changeRole.mutate({
                        projectId,
                        subjectType: grant.subjectType,
                        subjectId: grant.subjectId,
                        roleId: event.target.value,
                      })
                    }
                  >
                    {assignableRoles.map((role) => (
                      <option key={role.id} value={role.id}>
                        {role.name}
                      </option>
                    ))}
                  </Select>
                  <span
                    className="mt-0.5 block text-[10px]"
                    style={{ color: 'var(--color-ink-faint)' }}
                  >
                    {assignableRoles.find((role) => role.id === grant.roleId)?.description ?? ''}
                  </span>
                </Td>
                <Td align="right">
                  <Button
                    type="button"
                    disabled={pending}
                    aria-label={`Remove grant for ${grant.subjectName}`}
                    title={`Remove ${grant.subjectName}`}
                    onClick={() => remove.mutate({ id: grant.id, projectId })}
                    variant="ghost"
                    size="xs"
                  >
                    {remove.isPending ? (
                      <>
                        <Spinner size={11} /> Removing…
                      </>
                    ) : (
                      <>
                        <Trash2 size={13} aria-hidden /> Remove
                      </>
                    )}
                  </Button>
                  {changeRole.isPending && changeRole.variables?.subjectId === grant.subjectId ? (
                    <Spinner size={12} />
                  ) : null}
                </Td>
              </Tr>
            ))}
          </TBody>
        </Table>
      )}

      <form
        className="flex flex-col gap-3 border-t pt-3"
        style={{ borderColor: 'var(--color-rule)' }}
        onSubmit={form.handleSubmit(submit)}
      >
        <div className="flex items-center gap-1.5 text-[12px] font-medium">
          <UserPlus size={13} aria-hidden /> Grant access
        </div>
        {subjectType === 'user' ? (
          <div className="flex flex-col gap-1.5">
            <input type="hidden" {...form.register('subjectId')} />
            {selectedUser ? (
              <div className="flex items-center gap-2">
                <span
                  className="inline-flex items-center gap-1 rounded-sm border px-2 py-0.5 text-[11px]"
                  style={{ borderColor: 'var(--color-rule)' }}
                >
                  {selectedUser.displayName ?? selectedUser.username}
                  <span style={{ color: 'var(--color-ink-faint)' }}>@{selectedUser.username}</span>
                  <button
                    type="button"
                    aria-label={`Remove ${selectedUser.username}`}
                    onClick={() => {
                      setSelectedUser(null);
                      form.setValue('subjectId', '', { shouldDirty: true });
                    }}
                  >
                    <X size={10} aria-hidden />
                  </button>
                </span>
              </div>
            ) : (
              <UserPicker
                id="grant-user-search"
                label="Invite people"
                onSelect={(user) => {
                  setSelectedUser(user);
                  form.setValue('subjectId', user.id, { shouldDirty: true, shouldValidate: true });
                }}
              />
            )}
            {form.formState.errors.subjectId?.message ? (
              <p className="text-[11px] text-destructive" role="alert">
                {form.formState.errors.subjectId.message}
              </p>
            ) : null}
          </div>
        ) : null}
        <div className="grid grid-cols-[120px_1fr_170px] gap-2">
          <Field label="Member type" htmlFor="grant-subject-type">
            <Select id="grant-subject-type" disabled={pending} {...form.register('subjectType')}>
              <option value="user">User</option>
              <option value="group">Group</option>
            </Select>
          </Field>
          {subjectType === 'group' ? (
            <Field
              label="Group"
              htmlFor="grant-subject-id"
              error={form.formState.errors.subjectId?.message}
            >
              <Select id="grant-subject-id" disabled={pending} {...form.register('subjectId')}>
                <option value="">Choose a group</option>
                {subjectOptions.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </Select>
            </Field>
          ) : (
            <div
              className="flex flex-col justify-end pb-1 text-[11px]"
              style={{ color: 'var(--color-ink-faint)' }}
            >
              {selectedUser ? 'Selected above' : 'Search for a person to invite above'}
            </div>
          )}
          <Field label="Role" htmlFor="grant-role" error={form.formState.errors.roleId?.message}>
            <Select id="grant-role" disabled={pending} {...form.register('roleId')}>
              <option value="">Choose a role</option>
              {assignableRoles.map((role) => (
                <option key={role.id} value={role.id}>
                  {role.name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <div className="flex items-center justify-end gap-2">
          <Button type="submit" disabled={pending} variant="default" size="xs">
            {create.isPending ? (
              <>
                <Spinner size={11} /> Granting…
              </>
            ) : (
              'Add grant'
            )}
          </Button>
        </div>
      </form>
    </div>
  );
}
