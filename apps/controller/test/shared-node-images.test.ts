import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AppDeps } from '../src/implementer.ts';
import { ensureNodeImages, resolveCompute } from '../src/services/nodes.ts';

const sha = 'a'.repeat(64);
const root = await mkdtemp(path.join(tmpdir(), 'netlabor-node-images-'));
afterAll(() => rm(root, { recursive: true, force: true }));

function fakeDeps(options: {
  storageDriver: 'local' | 'nfs';
  replicaPresent: boolean;
  calls: unknown[];
  stagingDir?: string;
}): AppDeps {
  return {
    config: {
      storageDriver: options.storageDriver,
      nfsImageDir: '/images',
      stagingDir: options.stagingDir ?? root,
      publicUrl: 'http://controller:8080',
    },
    db: {
      unsafe: async (sql: string) => {
        if (sql.includes('SELECT image_id FROM image_replicas')) {
          return options.replicaPresent ? [{ image_id: 'img-1' }] : [];
        }
        if (sql.includes('FROM image_replicas r JOIN computes')) return [];
        if (sql.includes('FROM images')) {
          return [{ id: 'img-1', sha256: sha, filename: 'disk.img' }];
        }
        return [];
      },
    },
    agents: {
      agentToken: async () => 'token',
      callLong: async (_computeId: string, callback: (agent: unknown) => Promise<unknown>) =>
        callback({
          image: {
            ensure: async (input: unknown) => {
              options.calls.push(input);
              return { path: `/images/${sha}/disk.img`, sha256: sha, sizeBytes: 5 };
            },
          },
        }),
    },
    events: { publish: async () => undefined },
  } as unknown as AppDeps;
}

const node = { computeId: 'compute-1', properties: { imageId: 'img-1' } } as never;

describe('ensureNodeImages', () => {
  test('verifies the shared image on a compute that has no replica row yet', async () => {
    const calls: unknown[] = [];
    await ensureNodeImages(fakeDeps({ storageDriver: 'nfs', replicaPresent: false, calls }), node);
    expect(calls).toEqual([{ sha256: sha, filename: 'disk.img', source: { type: 'nfs' } }]);
  });

  test('fetches a locally stored image from the controller when the node starts elsewhere', async () => {
    const stagingDir = path.join(root, 'staging');
    const blob = path.join(stagingDir, 'blobs', sha, 'disk.img');
    await mkdir(path.dirname(blob), { recursive: true });
    await writeFile(blob, 'image');
    const calls: unknown[] = [];
    await ensureNodeImages(
      fakeDeps({ storageDriver: 'local', replicaPresent: false, calls, stagingDir }),
      node,
    );
    expect(calls).toEqual([
      {
        sha256: sha,
        filename: 'disk.img',
        source: {
          type: 'controller',
          url: `http://controller:8080/agent/blobs/${sha}/disk.img`,
          token: 'token',
        },
      },
    ]);
  });

  test('does nothing when the compute already has the replica', async () => {
    const calls: unknown[] = [];
    await ensureNodeImages(fakeDeps({ storageDriver: 'nfs', replicaPresent: true, calls }), node);
    expect(calls).toEqual([]);
  });
});

describe('resolveCompute', () => {
  test('balances auto-placed nodes across multiple online computes', async () => {
    const deps = {
      db: {
        unsafe: async (sql: string) => {
          if (sql.includes('FROM computes c')) {
            return [
              { id: 'least-loaded', name: 'worker1' },
              { id: 'busier', name: 'worker2' },
            ];
          }
          return [];
        },
      },
    } as unknown as AppDeps;
    await expect(resolveCompute(deps, 'project-1', undefined, null)).resolves.toBe('least-loaded');
  });
});
