/** Background jobs: progress tracking with event notifications. */

import { AppError, type JobRow, type JobsListInput } from '@netlabor/contract';
import { parseJsonColumn } from '@netlabor/db';
import type { Logger } from '@netlabor/shared';
import { newId } from '@netlabor/shared';
import type { SQL } from 'bun';
import type { EventBus } from '../realtime/events.ts';

/** Concurrent job caps keep a burst from exhausting the compute fleet. */
const JOB_KIND_LIMITS: Record<string, number> = {
  'appliance.build': 2,
  'appliance.install': 2,
  'os.download': 2,
  'image.sync': 4,
  'project.import': 2,
  'project.duplicate': 2,
  'project.export': 4,
  'snapshot.create': 2,
  'snapshot.restore': 2,
  'docker.pull': 4,
};
const DEFAULT_JOB_LIMIT = 8;

/** How many jobs of this kind may run at once. */
export function runningJobLimit(kind: string): number {
  return JOB_KIND_LIMITS[kind] ?? DEFAULT_JOB_LIMIT;
}

interface JobRecord {
  id: string;
  kind: string;
  state: 'running' | 'completed' | 'failed' | 'cancelled';
  progress: number;
  payload: Record<string, unknown>;
  result: Record<string, unknown> | null;
  error: string | null;
  created_at: Date;
  updated_at: Date;
}

function toRow(record: JobRecord): JobRow {
  return {
    id: record.id,
    kind: record.kind,
    state: record.state,
    progress: Number(record.progress),
    payload: parseJsonColumn(record.payload, {}),
    result: record.result === null ? null : parseJsonColumn(record.result, {}),
    error: record.error,
    createdAt: record.created_at.toISOString(),
    updatedAt: record.updated_at.toISOString(),
  };
}

export class JobService {
  constructor(
    private readonly db: SQL,
    private readonly events: EventBus,
    private readonly logger: Logger,
  ) {}

  async create(kind: string, payload: Record<string, unknown> = {}): Promise<JobRow> {
    const id = newId();
    const limit = runningJobLimit(kind);
    const rows = await this.db.begin(async (tx) => {
      const sql = tx as SQL;
      // Serialize the count and insert per kind so two callers cannot both
      // pass the quota check.
      await sql.unsafe('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', [`jobs:${kind}`]);
      const counts = await sql.unsafe<{ count: string }[]>(
        "SELECT count(*)::text AS count FROM jobs WHERE state = 'running' AND kind = $1",
        [kind],
      );
      if (Number(counts[0]?.count ?? '0') >= limit) {
        throw new AppError(
          'TOO_MANY_REQUESTS',
          `too many ${kind} jobs are already running; wait for one to finish`,
          { details: { limit }, retryable: true },
        );
      }
      return sql.unsafe<JobRecord[]>(
        `INSERT INTO jobs (id, kind, state, progress, payload) VALUES ($1, $2, 'running', 0, $3::jsonb)
         RETURNING id, kind, state, progress, payload, result, error, created_at, updated_at`,
        [id, kind, payload],
      );
    });
    const job = toRow(rows[0] as JobRecord);
    await this.publish(job);
    return job;
  }

  async progress(id: string, progress: number, message?: string): Promise<void> {
    await this.db.unsafe('UPDATE jobs SET progress = $2, updated_at = now() WHERE id = $1', [
      id,
      Math.max(0, Math.min(100, progress)),
    ]);
    await this.publish(await this.get(id));
    if (message) this.logger.debug('job progress', { jobId: id, progress, message });
  }

  async complete(id: string, result: Record<string, unknown> = {}): Promise<JobRow> {
    await this.db.unsafe(
      `UPDATE jobs SET state = 'completed', progress = 100, result = $2::jsonb, updated_at = now() WHERE id = $1`,
      [id, result],
    );
    const job = await this.get(id);
    await this.publish(job);
    return job;
  }

  async fail(id: string, error: string): Promise<JobRow> {
    await this.db.unsafe(
      `UPDATE jobs SET state = 'failed', error = $2, updated_at = now() WHERE id = $1`,
      [id, error],
    );
    const job = await this.get(id);
    await this.publish(job);
    return job;
  }

  async cancel(id: string): Promise<JobRow> {
    const job = await this.get(id);
    if (job.state !== 'running') throw new AppError('CONFLICT', 'job is not running');
    await this.db.unsafe(`UPDATE jobs SET state = 'cancelled', updated_at = now() WHERE id = $1`, [
      id,
    ]);
    const cancelled = await this.get(id);
    await this.publish(cancelled);
    return cancelled;
  }

  async get(id: string): Promise<JobRow> {
    const rows = await this.db.unsafe<JobRecord[]>(
      'SELECT id, kind, state, progress, payload, result, error, created_at, updated_at FROM jobs WHERE id = $1',
      [id],
    );
    const record = rows[0];
    if (!record) throw new AppError('NOT_FOUND', 'job not found');
    return toRow(record);
  }

  async list(
    input: JobsListInput,
    scope?: { visible: 'all' | string[]; userId: string; includeGlobal?: boolean },
  ): Promise<JobRow[]> {
    const visible = scope?.visible ?? 'all';
    const scoped = visible !== 'all';
    const rows = await this.db.unsafe<JobRecord[]>(
      `SELECT id, kind, state, progress, payload, result, error, created_at, updated_at
         FROM jobs
        WHERE ($1::text IS NULL OR kind = $1)
          AND ($2::text IS NULL OR state = $2)
          AND ($3::uuid IS NULL OR payload->>'projectId' = $3::text)
          AND (NOT $6::boolean
               OR payload->>'projectId' = ANY($4::text[])
               OR payload->>'userId' = $5
               OR ($8::boolean
                   AND payload->>'projectId' IS NULL
                   AND payload->>'userId' IS NULL))
        ORDER BY created_at DESC LIMIT $7 OFFSET $9`,
      [
        input.kind ?? null,
        input.state ?? null,
        input.projectId ?? null,
        scoped ? (visible as string[]) : [],
        scope?.userId ?? '',
        scoped,
        input.limit,
        scope?.includeGlobal === true,
        input.offset,
      ],
    );
    return rows.map(toRow);
  }

  private async publish(job: JobRow): Promise<void> {
    const projectId = typeof job.payload.projectId === 'string' ? job.payload.projectId : null;
    await this.events.publish({
      type: 'job.updated',
      projectId,
      payload: {
        jobId: job.id,
        kind: job.kind,
        state: job.state,
        progress: job.progress,
        error: job.error,
      },
    });
  }
}
