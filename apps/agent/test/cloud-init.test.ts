import { describe, expect, test } from 'bun:test';
import { cloudInitSeed } from '../src/emulators/cloud-init.ts';

function context(properties: Record<string, unknown>) {
  return {
    spec: { name: 'snh-lg', nodeId: 'node-1', properties },
  } as Parameters<typeof cloudInitSeed>[0];
}

describe('cloud-init seed content', () => {
  test('generates a seed from the basic fields', () => {
    const seed = cloudInitSeed(context({ cloudInitUser: 'railink' }));
    expect(seed.userData.startsWith('#cloud-config\n')).toBe(true);
    expect(seed.userData).toContain('name: "railink"');
    expect(seed.networkConfig).toContain('dhcp4: true');
    expect(seed.networkConfig).toContain('optional: true');
    expect(seed.metaData).toMatch(/^instance-id: node-1-[0-9a-f]{12}\n/);
  });

  test('defaults the login to the base image family, not always debian', () => {
    const seed = cloudInitSeed(context({ osFamily: 'alpine' }));
    expect(seed.userData).toContain('name: "alpine"');
  });

  test('uses the node name as hostname so machines differ', () => {
    const seed = cloudInitSeed(context({ osFamily: 'debian' }));
    expect(seed.userData).toContain('hostname: "snh-lg"');
    expect(seed.metaData).toContain('local-hostname: snh-lg');
  });

  test('verbatim user-data and network-config override the generated files', () => {
    const seed = cloudInitSeed(
      context({
        cloudInitUserData: '#cloud-config\nhostname: custom\n',
        cloudInitNetworkConfig: 'version: 2\nethernets:\n  eth1:\n    dhcp4: true\n',
      }),
    );
    expect(seed.userData).toBe('#cloud-config\nhostname: custom\n');
    expect(seed.networkConfig).toContain('eth1:');
    expect(seed.metaData).toMatch(/^instance-id: node-1-[0-9a-f]{12}\n/);
  });

  test('a changed custom user-data changes the instance-id', () => {
    const first = cloudInitSeed(context({ cloudInitUserData: '#cloud-config\na: 1\n' }));
    const second = cloudInitSeed(context({ cloudInitUserData: '#cloud-config\na: 2\n' }));
    expect(first.metaData).not.toBe(second.metaData);
  });

  test('desktop seeds bound apt retries so offline first boot can finish', () => {
    const seed = cloudInitSeed(context({ cloudInitVariant: 'desktop' }));
    expect(seed.userData).toContain('99-netlabor-timeouts');
    expect(seed.userData).toContain('Acquire::Retries "0";');
  });

  test('static network config stays non-blocking and keeps its route', () => {
    const seed = cloudInitSeed(
      context({
        cloudInitNetworkMode: 'static',
        cloudInitIpAddress: '10.0.0.10/24',
        cloudInitGateway: '10.0.0.1',
      }),
    );
    expect(seed.networkConfig).toContain('optional: true');
    expect(seed.networkConfig).toContain('10.0.0.10/24');
    expect(seed.networkConfig).toContain('via: "10.0.0.1"');
  });

  test('custom meta-data is used without synthesising an instance-id', () => {
    const seed = cloudInitSeed(
      context({ cloudInitUserData: '#cloud-config\n', cloudInitMetaData: 'instance-id: fixed\n' }),
    );
    expect(seed.metaData).toBe('instance-id: fixed\n');
  });
});
