/** Project-scoped network inventory used by the network tools. */

import { z } from 'zod';
import { Id, Timestamp } from './common.ts';

export const SavedNetworkRow = z.object({
  id: Id,
  projectId: Id,
  name: z.string(),
  cidr: z.string(),
  comment: z.string(),
  createdBy: Id.nullable(),
  createdByName: z.string().nullable(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type SavedNetworkRow = z.infer<typeof SavedNetworkRow>;

export const SavedNetworkCreateInput = z.object({
  projectId: Id,
  cidr: z.string().min(1).max(64),
  name: z.string().max(128).optional(),
  comment: z.string().max(2000).optional(),
});
export type SavedNetworkCreateInput = z.infer<typeof SavedNetworkCreateInput>;

export const SavedNetworkUpdateInput = z.object({
  id: Id,
  projectId: Id,
  cidr: z.string().min(1).max(64).optional(),
  name: z.string().max(128).optional(),
  comment: z.string().max(2000).optional(),
});
export type SavedNetworkUpdateInput = z.infer<typeof SavedNetworkUpdateInput>;
