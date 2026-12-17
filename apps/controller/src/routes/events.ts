/** Event subscription and job routes. */

import { AppError } from '@netlabor/contract';
import { hasPrivilege } from '../auth/principal.ts';
import type { Context } from '../context.ts';
import type { Implementer } from '../implementer.ts';
import type { JobService } from '../services/jobs.ts';
import { visibleProjectIds } from '../services/projects.ts';

function projectIdOfJob(payload: Record<string, unknown>): string | null {
  return typeof payload.projectId === 'string' ? payload.projectId : null;
}

async function assertJobVisible(
  context: Context,
  job: Awaited<ReturnType<JobService['get']>>,
): Promise<void> {
  const user = context.auth.user;
  if (!user) throw new AppError('UNAUTHORIZED', 'authentication required');
  if (context.auth.isAdmin) return;
  const projectId = projectIdOfJob(job.payload);
  if (projectId && hasPrivilege(context.auth, 'project.read', projectId)) return;
  if (job.payload.userId === user.id) return;
  if (!projectId && hasPrivilege(context.auth, 'image.write', null)) return;
  throw new AppError('FORBIDDEN', 'missing privilege project.read');
}

export function eventRoutes(os: Implementer, jobs: JobService) {
  return {
    events: {
      subscribe: os.events.subscribe.handler(async function* ({ input, context, signal }) {
        const user = context.auth.user;
        if (!user) return;
        const visible = await visibleProjectIds(context.db, context.auth);
        const canSeeGlobalEvents =
          hasPrivilege(context.auth, 'image.write', null) ||
          hasPrivilege(context.auth, 'settings.write', null) ||
          hasPrivilege(context.auth, 'compute.write', null);
        yield* context.events.stream({
          lastEventId: input.lastEventId,
          signal,
          filter: (event) => {
            if (visible === 'all') return true;
            if (event.userId === user.id) return true;
            if (event.projectId && visible.includes(event.projectId)) return true;
            return canSeeGlobalEvents && event.projectId === null && event.userId === null;
          },
        });
      }),
    },
    jobs: {
      list: os.jobs.list.handler(async ({ input, context }) => {
        const user = context.auth.user;
        if (!user) throw new AppError('UNAUTHORIZED', 'authentication required');
        const visible = await visibleProjectIds(context.db, context.auth);
        const includeGlobal = hasPrivilege(context.auth, 'image.write', null);
        return jobs.list(input, { visible, userId: user.id, includeGlobal });
      }),
      get: os.jobs.get.handler(async ({ input, context }) => {
        const job = await jobs.get(input.id);
        await assertJobVisible(context, job);
        return job;
      }),
      cancel: os.jobs.cancel.handler(async ({ input, context }) => {
        const job = await jobs.get(input.id);
        const user = context.auth.user;
        if (!user) throw new AppError('UNAUTHORIZED', 'authentication required');
        const projectId = projectIdOfJob(job.payload);
        const allowed =
          context.auth.isAdmin ||
          (projectId
            ? hasPrivilege(context.auth, 'project.write', projectId)
            : job.payload.userId === user.id || hasPrivilege(context.auth, 'image.write', null));
        if (!allowed) throw new AppError('FORBIDDEN', 'missing privilege project.write');
        return jobs.cancel(input.id);
      }),
    },
  };
}
