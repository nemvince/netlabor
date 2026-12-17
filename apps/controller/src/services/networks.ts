/** Shared IPv4 network inventory (the Networks tool). */

import {
  AppError,
  type SavedNetworkCreateInput,
  type SavedNetworkRow,
  type SavedNetworkUpdateInput,
} from '@netlabor/contract';
import { newId } from '@netlabor/shared';
import type { SQL } from 'bun';

interface NetworkRecord {
  id: string;
  project_id: string;
  name: string;
  cidr: string;
  comment: string;
  created_by: string | null;
  created_by_name: string | null;
  created_at: Date;
  updated_at: Date;
}

const NETWORK_SELECT = `
  SELECT n.id, n.project_id, n.name, n.cidr, n.comment, n.created_by,
         COALESCE(u.display_name, u.username) AS created_by_name,
         n.created_at, n.updated_at
    FROM saved_networks n
    LEFT JOIN users u ON u.id = n.created_by`;

function toRow(record: NetworkRecord): SavedNetworkRow {
  return {
    id: record.id,
    projectId: record.project_id,
    name: record.name,
    cidr: record.cidr,
    comment: record.comment,
    createdBy: record.created_by,
    createdByName: record.created_by_name,
    createdAt: record.created_at.toISOString(),
    updatedAt: record.updated_at.toISOString(),
  };
}

/** Parse an IPv4 CIDR and return its canonical network address/prefix. */
export function canonicalCidr(value: string): string {
  const match = /^\s*(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})\s*$/.exec(value);
  if (!match)
    throw new AppError('BAD_REQUEST', 'Enter a network as address/prefix, e.g. 10.0.0.0/24.');
  const octets = match.slice(1, 5).map(Number);
  if (octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
    throw new AppError('BAD_REQUEST', 'IPv4 octets must be between 0 and 255.');
  }
  const prefix = Number(match[5]);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) {
    throw new AppError('BAD_REQUEST', 'Prefix length must be between 0 and 32.');
  }
  const address = ((octets[0]! << 24) | (octets[1]! << 16) | (octets[2]! << 8) | octets[3]!) >>> 0;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  const network = (address & mask) >>> 0;
  return `${[network >>> 24, (network >>> 16) & 255, (network >>> 8) & 255, network & 255].join('.')}/${prefix}`;
}

export async function listNetworks(db: SQL, projectId: string): Promise<SavedNetworkRow[]> {
  const rows = await db.unsafe<NetworkRecord[]>(
    `${NETWORK_SELECT} WHERE n.project_id = $1 ORDER BY n.created_at ASC, n.name ASC`,
    [projectId],
  );
  return rows.map(toRow);
}

async function getNetwork(db: SQL, id: string, projectId: string): Promise<SavedNetworkRow> {
  const rows = await db.unsafe<NetworkRecord[]>(
    `${NETWORK_SELECT} WHERE n.id = $1 AND n.project_id = $2`,
    [id, projectId],
  );
  const record = rows[0];
  if (!record) throw new AppError('NOT_FOUND', 'saved network not found');
  return toRow(record);
}

function cleanName(value: string | undefined, fallback: string): string {
  const name = value?.trim() ?? '';
  if (name.length > 128) throw new AppError('BAD_REQUEST', 'Network name is too long.');
  return name === '' ? fallback : name;
}

export async function createNetwork(
  db: SQL,
  userId: string,
  input: SavedNetworkCreateInput,
): Promise<SavedNetworkRow> {
  const cidr = canonicalCidr(input.cidr);
  const name = cleanName(input.name, cidr);
  const comment = input.comment?.trim() ?? '';
  if (comment.length > 2000) throw new AppError('BAD_REQUEST', 'Comment is too long.');
  const existing = await db.unsafe<{ id: string }[]>(
    'SELECT id FROM saved_networks WHERE project_id = $1 AND cidr = $2',
    [input.projectId, cidr],
  );
  if (existing[0]) throw new AppError('CONFLICT', `${cidr} is already saved in this project.`);
  const id = newId();
  await db.unsafe(
    `INSERT INTO saved_networks (id, project_id, name, cidr, comment, created_by)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [id, input.projectId, name, cidr, comment, userId],
  );
  return getNetwork(db, id, input.projectId);
}

export async function updateNetwork(
  db: SQL,
  input: SavedNetworkUpdateInput,
): Promise<SavedNetworkRow> {
  const existing = await getNetwork(db, input.id, input.projectId);
  const cidr = input.cidr === undefined ? existing.cidr : canonicalCidr(input.cidr);
  const name = input.name === undefined ? existing.name : cleanName(input.name, cidr);
  const comment = input.comment === undefined ? existing.comment : input.comment.trim();
  if (comment.length > 2000) throw new AppError('BAD_REQUEST', 'Comment is too long.');
  if (cidr !== existing.cidr) {
    const duplicate = await db.unsafe<{ id: string }[]>(
      'SELECT id FROM saved_networks WHERE project_id = $1 AND cidr = $2 AND id <> $3',
      [existing.projectId, cidr, input.id],
    );
    if (duplicate[0]) throw new AppError('CONFLICT', `${cidr} is already saved in this project.`);
  }
  await db.unsafe(
    `UPDATE saved_networks SET name = $2, cidr = $3, comment = $4, updated_at = now()
      WHERE id = $1 AND project_id = $5`,
    [input.id, name, cidr, comment, input.projectId],
  );
  return getNetwork(db, input.id, input.projectId);
}

export async function deleteNetwork(db: SQL, id: string, projectId: string): Promise<void> {
  const rows = await db.unsafe<{ id: string }[]>(
    'DELETE FROM saved_networks WHERE id = $1 AND project_id = $2 RETURNING id',
    [id, projectId],
  );
  if (!rows[0]) throw new AppError('NOT_FOUND', 'saved network not found');
}
