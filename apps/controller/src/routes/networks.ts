/** Shared network inventory routes. */

import type { Implementer } from '../implementer.ts';
import { createNetwork, deleteNetwork, listNetworks, updateNetwork } from '../services/networks.ts';

export function networkRoutes(os: Implementer) {
  return {
    networks: {
      list: os.networks.list.handler(async ({ input, context }) =>
        listNetworks(context.db, input.projectId),
      ),
      create: os.networks.create.handler(async ({ input, context }) =>
        createNetwork(context.db, context.auth.user?.id ?? '', input),
      ),
      update: os.networks.update.handler(async ({ input, context }) =>
        updateNetwork(context.db, input),
      ),
      delete: os.networks.delete.handler(async ({ input, context }) => {
        await deleteNetwork(context.db, input.id, input.projectId);
        return { ok: true as const };
      }),
    },
  };
}
