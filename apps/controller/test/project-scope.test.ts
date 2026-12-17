import { describe, expect, test } from 'bun:test';
import { BUILTIN_ROLES, GLOBAL_ROLE_NAMES, type Privilege } from '@netlabor/contract';
import { hasPrivilege } from '../src/auth/principal.ts';
import type { AuthInfo } from '../src/context.ts';

function auth(
  global: Privilege[],
  projects: Record<string, Privilege[]> = {},
  isAdmin = false,
): AuthInfo {
  return {
    type: 'session',
    user: { id: 'user-1', username: 'student', displayName: null, isActive: true },
    globalPrivileges: new Set(global),
    projectPrivileges: new Map(
      Object.entries(projects).map(([id, privileges]) => [id, new Set(privileges)]),
    ),
    isAdmin,
    pending: false,
    sessionId: 'session-1',
    apiKey: null,
  };
}

describe('project-scoped privileges', () => {
  test('global project privileges never grant access to other projects', () => {
    const editor = auth(['project.read', 'project.write', 'node.read', 'node.update']);
    expect(hasPrivilege(editor, 'project.read', 'project-other')).toBe(false);
    expect(hasPrivilege(editor, 'project.write', 'project-other')).toBe(false);
    expect(hasPrivilege(editor, 'node.update', 'project-other')).toBe(false);
    expect(hasPrivilege(editor, 'node.update', null)).toBe(true);
  });

  test('ownership or a grant grants project privileges only on that project', () => {
    const owner = auth([], { 'project-a': ['project.read', 'project.write', 'project.members'] });
    expect(hasPrivilege(owner, 'project.members', 'project-a')).toBe(true);
    expect(hasPrivilege(owner, 'project.members', 'project-b')).toBe(false);
    expect(hasPrivilege(owner, 'project.write', null)).toBe(false);
  });

  test('auditor reads every project without write access', () => {
    const auditor = auth(['audit.read']);
    expect(hasPrivilege(auditor, 'project.read', 'project-other')).toBe(true);
    expect(hasPrivilege(auditor, 'node.read', 'project-other')).toBe(true);
    expect(hasPrivilege(auditor, 'project.write', 'project-other')).toBe(false);
  });

  test('student role can create projects but has no implicit project access', () => {
    expect(GLOBAL_ROLE_NAMES).toContain('student');
    const privileges = BUILTIN_ROLES.student;
    expect(privileges).toContain('project.create');
    expect(privileges).not.toContain('project.write');
    const student = auth([...privileges]);
    expect(hasPrivilege(student, 'project.create', null)).toBe(true);
    expect(hasPrivilege(student, 'project.read', 'project-other')).toBe(false);
    expect(hasPrivilege(student, 'project.write', 'project-other')).toBe(false);
  });
});
