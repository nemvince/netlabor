/** Builtin nodes: Ethernet switch, hub, Cloud, and NAT. */

import { anchorHash } from '@netlabor/catalog/anchors';
import { type AgentPortSpec, AppError } from '@netlabor/contract';
import { createLogger } from '@netlabor/shared';
import type { AgentConfig } from '../config.ts';
import {
  type NodeAdapter,
  type NodeContext,
  type NodeStartResult,
  registerAdapter,
} from '../dataplane/node.ts';
import { ubridgeClientFor } from '../dataplane/project.ts';
import { installNftRules } from '../netns/netns.ts';
import type { ProjectRegistry } from '../state.ts';
import { run, runInNetns } from '../sys.ts';
import { UbridgeError } from '../ubridge/client.ts';

const logger = createLogger({ service: 'agent-builtin' });

interface CloudUdpTunnel {
  bridge: string;
  tap: string;
  localPort: number;
}

interface BuiltinRuntime {
  bridge: string;
  interfaces: string[];
  udpTunnels?: CloudUdpTunnel[];
}

const runtime = new WeakMap<ProjectRegistry, Map<string, BuiltinRuntime>>();

function runtimes(registry: ProjectRegistry): Map<string, BuiltinRuntime> {
  let map = runtime.get(registry);
  if (!map) {
    map = new Map();
    runtime.set(registry, map);
  }
  return map;
}

function bridgeNameFor(nodeType: string, nodeId: string): string {
  // Hash the node ID: UUIDv7 prefixes collide for nodes created together.
  const prefix = nodeType === 'ethernet_hub' ? 'hb' : 'sw';
  const hash = new Bun.CryptoHasher('sha256').update(nodeId).digest('hex').slice(0, 10);
  return `${prefix}${hash}`;
}

function mappingFor(ctx: NodeContext, port: AgentPortSpec): Record<string, unknown> {
  const mapping = ctx.spec.properties.portsMapping;
  if (!Array.isArray(mapping)) return {};
  const entry = mapping.find((item, index) => {
    if (!item || typeof item !== 'object') return false;
    const portNumber = 'portNumber' in item ? Number(item.portNumber) : index;
    return portNumber === port.port;
  });
  return entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : {};
}

async function createBridge(ctx: NodeContext, name: string): Promise<void> {
  const client = ubridgeClientFor(ctx.registry, ctx.spec.projectId);
  if (!client) throw new AppError('AGENT_ERROR', 'project ubridge is not running');
  // ubridge's brctl creates the kernel bridge itself.
  try {
    await client.send(`brctl create ${name}`);
  } catch (error) {
    const text = error instanceof UbridgeError ? error.payload.join(' ') : String(error);
    if (!/File exists/i.test(text)) {
      logger.error('builtin bridge creation failed', {
        bridge: name,
        nodeId: ctx.spec.nodeId,
        code: error instanceof UbridgeError ? error.code : null,
        payload: error instanceof UbridgeError ? error.payload : null,
        err: error,
      });
      throw error;
    }
    logger.debug('builtin bridge already exists', { bridge: name, nodeId: ctx.spec.nodeId });
  }
  await runInNetns(ctx.netns, ['ip', 'link', 'set', name, 'up']);
}

async function createPortPair(
  ctx: NodeContext,
  port: AgentPortSpec,
  bridge: string,
): Promise<string> {
  const hash = anchorHash(ctx.spec.nodeId, port.adapter, port.port);
  const hostEnd = `sp${hash}p`;
  const peerEnd = `sp${hash}l`;
  await runInNetns(ctx.netns, [
    'ip',
    'link',
    'add',
    hostEnd,
    'type',
    'veth',
    'peer',
    'name',
    peerEnd,
  ]);
  await runInNetns(ctx.netns, ['ip', 'link', 'set', hostEnd, 'master', bridge]);
  await runInNetns(ctx.netns, ['ip', 'link', 'set', hostEnd, 'up']);
  await runInNetns(ctx.netns, ['ip', 'link', 'set', peerEnd, 'up']);
  return peerEnd;
}

async function configureSwitchVlans(ctx: NodeContext, bridge: string): Promise<void> {
  const client = ubridgeClientFor(ctx.registry, ctx.spec.projectId);
  if (!client) return;
  try {
    await configureSwitchVlanCommands(ctx, bridge, client);
  } catch (error) {
    if (error instanceof UbridgeError) {
      throw new AppError('AGENT_ERROR', `switch VLAN configuration failed: ${error.message}`, {
        details: error.payload.join(' '),
      });
    }
    throw error;
  }
}

async function configureSwitchVlanCommands(
  ctx: NodeContext,
  bridge: string,
  client: NonNullable<ReturnType<typeof ubridgeClientFor>>,
): Promise<void> {
  const ports = ctx.spec.ports;
  const anyVlan = ports.some((port) => {
    const mapping = mappingFor(ctx, port);
    return mapping.type === 'access' || mapping.type === 'dot1q' || mapping.type === 'qinq';
  });
  if (!anyVlan) return;

  await client.send(`brctl vlanfiltering ${bridge} on`).catch(() => undefined);
  for (const port of ports) {
    const index = `sp${anchorHash(ctx.spec.nodeId, port.adapter, port.port)}p`;
    const mapping = mappingFor(ctx, port);
    // The default PVID 1 is not cleaned automatically by brctl.
    await client.send(`brctl vlan_del ${bridge} ${index} 1`).catch(() => undefined);
    const type = typeof mapping.type === 'string' ? mapping.type : 'access';
    if (type === 'access') {
      const vlan = Number(mapping.vlan ?? 1);
      await client.send(`brctl vlan_add ${bridge} ${index} ${vlan} pvid untagged`);
      continue;
    }
    if (type === 'dot1q') {
      const native =
        mapping.nativeVlan === null || mapping.nativeVlan === undefined
          ? null
          : Number(mapping.nativeVlan);
      const tagged = Array.isArray(mapping.taggedVlans)
        ? (mapping.taggedVlans as unknown[]).map((value) => Number(value))
        : [];
      for (const vlan of tagged) {
        await client.send(`brctl vlan_add ${bridge} ${index} ${vlan}`);
      }
      if (native !== null)
        await client.send(`brctl vlan_add ${bridge} ${index} ${native} pvid untagged`);
      continue;
    }
    // qinq: outer S-VLAN tagged, only 0x8100/0x88a8 supported.
    const ethertype = typeof mapping.ethertype === 'string' ? mapping.ethertype : '0x88a8';
    if (ethertype !== '0x8100' && ethertype !== '0x88a8') {
      throw new AppError('CAPABILITY_UNSUPPORTED', `ethertype ${ethertype} is not supported`);
    }
    await client.send(`brctl setvlanproto ${bridge} ${ethertype}`).catch(() => undefined);
    const outer = Number(mapping.vlan ?? 1);
    await client.send(`brctl vlan_add ${bridge} ${index} ${outer}`);
  }
}

const switchAdapter: NodeAdapter = {
  nodeType: 'ethernet_switch',

  async create(): Promise<void> {},

  async start(ctx: NodeContext): Promise<NodeStartResult> {
    const bridge = bridgeNameFor('ethernet_switch', ctx.spec.nodeId);
    await createBridge(ctx, bridge);
    const interfaces: string[] = [];
    for (const port of ctx.spec.ports) {
      interfaces.push(await createPortPair(ctx, port, bridge));
    }
    await configureSwitchVlans(ctx, bridge);
    runtimes(ctx.registry).set(ctx.spec.nodeId, { bridge, interfaces });
    return { pid: null, internalConsolePort: null, internalVncPort: null };
  },

  async stop(ctx: NodeContext): Promise<void> {
    const state = runtimes(ctx.registry).get(ctx.spec.nodeId);
    if (!state) return;
    for (const iface of state.interfaces) {
      await runInNetns(ctx.netns, ['ip', 'link', 'delete', iface], { allowFailure: true });
    }
    await runInNetns(ctx.netns, ['ip', 'link', 'delete', state.bridge], { allowFailure: true });
    runtimes(ctx.registry).delete(ctx.spec.nodeId);
  },
};

const hubAdapter: NodeAdapter = {
  nodeType: 'ethernet_hub',

  async create(): Promise<void> {},

  async start(ctx: NodeContext): Promise<NodeStartResult> {
    const bridge = bridgeNameFor('ethernet_hub', ctx.spec.nodeId);
    await createBridge(ctx, bridge);
    await runInNetns(
      ctx.netns,
      ['ip', 'link', 'set', bridge, 'type', 'bridge', 'ageing_time', '0'],
      {
        allowFailure: true,
      },
    );
    const interfaces: string[] = [];
    for (const port of ctx.spec.ports) {
      const peer = await createPortPair(ctx, port, bridge);
      const host = `sp${anchorHash(ctx.spec.nodeId, port.adapter, port.port)}p`;
      const result = await runInNetns(
        ctx.netns,
        ['ip', 'link', 'set', host, 'type', 'bridge_slave', 'learning', 'off'],
        { allowFailure: true },
      );
      if (result.code !== 0) {
        throw new AppError(
          'CAPABILITY_UNSUPPORTED',
          'kernel bridge ports cannot disable learning',
          {
            details: result.stderr.trim(),
          },
        );
      }
      interfaces.push(peer);
    }
    runtimes(ctx.registry).set(ctx.spec.nodeId, { bridge, interfaces });
    return { pid: null, internalConsolePort: null, internalVncPort: null };
  },

  async stop(ctx: NodeContext): Promise<void> {
    const state = runtimes(ctx.registry).get(ctx.spec.nodeId);
    if (!state) return;
    for (const iface of state.interfaces) {
      await runInNetns(ctx.netns, ['ip', 'link', 'delete', iface], { allowFailure: true });
    }
    await runInNetns(ctx.netns, ['ip', 'link', 'delete', state.bridge], { allowFailure: true });
    runtimes(ctx.registry).delete(ctx.spec.nodeId);
  },
};

async function isHostBridge(name: string): Promise<boolean> {
  const result = await run(['ls', `/sys/class/net/${name}/bridge`], { allowFailure: true });
  return result.code === 0;
}

async function connectCloudPort(
  config: AgentConfig,
  ctx: NodeContext,
  port: AgentPortSpec,
  mapping: Record<string, unknown>,
): Promise<string | null> {
  const hostInterface = typeof mapping.interface === 'string' ? mapping.interface : null;
  if (!hostInterface) return null;
  if (config.cloudInterfaces.length > 0 && !config.cloudInterfaces.includes(hostInterface)) {
    throw new AppError('FORBIDDEN', `interface ${hostInterface} is not in NB_CLOUD_INTERFACES`);
  }
  const hash = anchorHash(ctx.spec.nodeId, port.adapter, port.port);
  const nsName = `c${hash}`;

  if (await isHostBridge(hostInterface)) {
    const hostEnd = `cl${hash}h`;
    const peerEnd = `cl${hash}p`;
    await run(['ip', 'link', 'add', hostEnd, 'type', 'veth', 'peer', 'name', peerEnd]);
    await run(['ip', 'link', 'set', hostEnd, 'master', hostInterface]);
    await run(['ip', 'link', 'set', hostEnd, 'up']);
    await run(['ip', 'link', 'set', peerEnd, 'netns', ctx.netns]);
    await runInNetns(ctx.netns, ['ip', 'link', 'set', peerEnd, 'name', nsName]);
    await runInNetns(ctx.netns, ['ip', 'link', 'set', nsName, 'up']);
    return nsName;
  }

  // Physical interface: bridge through a macvlan in the namespace.
  const temp = `cl${hash}m`;
  await run([
    'ip',
    'link',
    'add',
    'link',
    hostInterface,
    'name',
    temp,
    'type',
    'macvlan',
    'mode',
    'bridge',
  ]);
  await run(['ip', 'link', 'set', temp, 'netns', ctx.netns]);
  await runInNetns(ctx.netns, ['ip', 'link', 'set', temp, 'name', nsName]);
  await runInNetns(ctx.netns, ['ip', 'link', 'set', nsName, 'up']);
  return nsName;
}

export interface CloudUdpEndpoint {
  localPort: number;
  remoteHost: string;
  remotePort: number;
}

/** Parse `remoteHost:remotePort` or `localPort:remoteHost:remotePort`. */
export function parseCloudUdpEndpoint(raw: string | null | undefined): CloudUdpEndpoint {
  const value = (raw ?? '').trim();
  const parts = value.split(':');
  let localRaw: string;
  let host: string;
  let remoteRaw: string;
  if (parts.length === 2) {
    host = parts[0] ?? '';
    remoteRaw = parts[1] ?? '';
    localRaw = remoteRaw;
  } else if (parts.length === 3) {
    localRaw = parts[0] ?? '';
    host = parts[1] ?? '';
    remoteRaw = parts[2] ?? '';
  } else {
    throw new AppError(
      'BAD_REQUEST',
      'cloud UDP endpoint must be remoteHost:remotePort or localPort:remoteHost:remotePort',
    );
  }
  const localPort = Number(localRaw);
  const remotePort = Number(remoteRaw);
  if (!Number.isInteger(localPort) || localPort < 1 || localPort > 65535) {
    throw new AppError('BAD_REQUEST', `invalid cloud UDP local port: ${localRaw || '(empty)'}`);
  }
  if (!Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535) {
    throw new AppError('BAD_REQUEST', `invalid cloud UDP remote port: ${remoteRaw || '(empty)'}`);
  }
  if (host === '' || /\s/.test(host)) {
    throw new AppError('BAD_REQUEST', `invalid cloud UDP remote host: ${host || '(empty)'}`);
  }
  return { localPort, remoteHost: host, remotePort };
}

function releaseCloudUdpPort(registry: ProjectRegistry, port: number): void {
  const count = registry.cloudUdpPorts.get(port) ?? 0;
  if (count <= 1) registry.cloudUdpPorts.delete(port);
  else registry.cloudUdpPorts.set(port, count - 1);
}

async function removeCloudUdpTunnel(ctx: NodeContext, tunnel: CloudUdpTunnel): Promise<void> {
  const client = ubridgeClientFor(ctx.registry, ctx.spec.projectId);
  if (client) {
    await client.send(`bridge stop ${tunnel.bridge}`).catch(() => undefined);
    await client.send(`bridge delete ${tunnel.bridge}`).catch(() => undefined);
    await client.send(`tap delete ${tunnel.tap}`).catch(() => undefined);
  }
  await runInNetns(ctx.netns, ['ip', 'link', 'delete', tunnel.tap], { allowFailure: true });
  releaseCloudUdpPort(ctx.registry, tunnel.localPort);
}

const cloudAdapter: NodeAdapter = {
  nodeType: 'cloud',

  async create(): Promise<void> {},

  async start(ctx: NodeContext): Promise<NodeStartResult> {
    const client = ubridgeClientFor(ctx.registry, ctx.spec.projectId);
    if (!client) throw new AppError('AGENT_ERROR', 'project ubridge is not running');
    const interfaces: string[] = [];
    const udpTunnels: CloudUdpTunnel[] = [];
    try {
      for (const port of ctx.spec.ports) {
        const mapping = mappingFor(ctx, port);
        if (mapping.type === 'udp') {
          const endpoint = parseCloudUdpEndpoint(
            typeof mapping.udp === 'string' ? mapping.udp : null,
          );
          const hash = anchorHash(ctx.spec.nodeId, port.adapter, port.port);
          const tap = `c${hash}`;
          const bridge = `cu${hash}`;
          try {
            await client.send(`bridge stop ${bridge}`).catch(() => undefined);
            await client.send(`bridge delete ${bridge}`).catch(() => undefined);
            await client.send(`tap delete ${tap}`).catch(() => undefined);
            await client.send(`bridge create ${bridge}`);
            await client.send(`tap create ${tap}`);
            await client.send(
              `bridge add_nio_udp ${bridge} ${endpoint.localPort} ${endpoint.remoteHost} ${endpoint.remotePort}`,
            );
            await client.send(`bridge add_nio_tap ${bridge} ${tap}`);
            await client.send(`bridge start ${bridge}`);
            await runInNetns(ctx.netns, ['ip', 'link', 'set', tap, 'up']);
          } catch (error) {
            await client.send(`bridge stop ${bridge}`).catch(() => undefined);
            await client.send(`bridge delete ${bridge}`).catch(() => undefined);
            await client.send(`tap delete ${tap}`).catch(() => undefined);
            await runInNetns(ctx.netns, ['ip', 'link', 'delete', tap], { allowFailure: true });
            throw new AppError(
              'AGENT_ERROR',
              `failed to start cloud UDP tunnel ${endpoint.localPort}:${endpoint.remoteHost}:${endpoint.remotePort}`,
              { details: error instanceof Error ? error.message : String(error) },
            );
          }
          const tunnel = { bridge, tap, localPort: endpoint.localPort };
          udpTunnels.push(tunnel);
          ctx.registry.cloudUdpPorts.set(
            tunnel.localPort,
            (ctx.registry.cloudUdpPorts.get(tunnel.localPort) ?? 0) + 1,
          );
          interfaces.push(tap);
          continue;
        }
        const iface = await connectCloudPort(ctx.config, ctx, port, mapping);
        if (iface) interfaces.push(iface);
      }
      if (udpTunnels.length > 0) {
        await installNftRules(ctx.config.underlayInterface, [...ctx.registry.cloudUdpPorts.keys()]);
      }
      runtimes(ctx.registry).set(ctx.spec.nodeId, { bridge: '', interfaces, udpTunnels });
      return { pid: null, internalConsolePort: null, internalVncPort: null };
    } catch (error) {
      for (const tunnel of udpTunnels) await removeCloudUdpTunnel(ctx, tunnel);
      const tunnelTaps = new Set(udpTunnels.map((tunnel) => tunnel.tap));
      for (const iface of interfaces) {
        if (tunnelTaps.has(iface)) continue;
        await runInNetns(ctx.netns, ['ip', 'link', 'delete', iface], { allowFailure: true });
      }
      if (udpTunnels.length > 0) {
        await installNftRules(ctx.config.underlayInterface, [
          ...ctx.registry.cloudUdpPorts.keys(),
        ]).catch(() => undefined);
      }
      throw error;
    }
  },

  async stop(ctx: NodeContext): Promise<void> {
    const state = runtimes(ctx.registry).get(ctx.spec.nodeId);
    if (!state) return;
    const tunnels = state.udpTunnels ?? [];
    const tunnelTaps = new Set(tunnels.map((tunnel) => tunnel.tap));
    for (const tunnel of tunnels) await removeCloudUdpTunnel(ctx, tunnel);
    for (const iface of state.interfaces) {
      if (tunnelTaps.has(iface)) continue;
      await runInNetns(ctx.netns, ['ip', 'link', 'delete', iface], { allowFailure: true });
    }
    if (tunnels.length > 0) {
      await installNftRules(ctx.config.underlayInterface, [
        ...ctx.registry.cloudUdpPorts.keys(),
      ]).catch(() => undefined);
    }
    runtimes(ctx.registry).delete(ctx.spec.nodeId);
  },
};

const natAdapter: NodeAdapter = {
  nodeType: 'nat',

  async create(): Promise<void> {},

  async start(ctx: NodeContext): Promise<NodeStartResult> {
    const bridgeCheck = await run(['ip', 'link', 'show', ctx.config.natBridge], {
      allowFailure: true,
    });
    if (bridgeCheck.code !== 0) {
      throw new AppError(
        'CAPABILITY_UNSUPPORTED',
        `NAT bridge ${ctx.config.natBridge} is missing; provision it on the compute or set NB_NAT_BRIDGE`,
        {
          details:
            'Re-run the installer with --with-nat, or run /usr/local/sbin/netlabor-nat-bridge on the compute.',
        },
      );
    }
    const interfaces: string[] = [];
    for (const port of ctx.spec.ports) {
      const hash = anchorHash(ctx.spec.nodeId, port.adapter, port.port);
      const hostEnd = `nt${hash}h`;
      const peerEnd = `nt${hash}p`;
      const nsName = `c${hash}`;
      await run(['ip', 'link', 'add', hostEnd, 'type', 'veth', 'peer', 'name', peerEnd]);
      await run(['ip', 'link', 'set', hostEnd, 'master', ctx.config.natBridge]);
      await run(['ip', 'link', 'set', hostEnd, 'up']);
      await run(['ip', 'link', 'set', peerEnd, 'netns', ctx.netns]);
      await runInNetns(ctx.netns, ['ip', 'link', 'set', peerEnd, 'name', nsName]);
      await runInNetns(ctx.netns, ['ip', 'link', 'set', nsName, 'up']);
      interfaces.push(nsName);
    }
    runtimes(ctx.registry).set(ctx.spec.nodeId, { bridge: ctx.config.natBridge, interfaces });
    return { pid: null, internalConsolePort: null, internalVncPort: null };
  },

  async stop(ctx: NodeContext): Promise<void> {
    const state = runtimes(ctx.registry).get(ctx.spec.nodeId);
    if (!state) return;
    for (const iface of state.interfaces) {
      await runInNetns(ctx.netns, ['ip', 'link', 'delete', iface], { allowFailure: true });
    }
    runtimes(ctx.registry).delete(ctx.spec.nodeId);
  },
};

export function registerBuiltinAdapters(): void {
  registerAdapter(switchAdapter);
  registerAdapter(hubAdapter);
  registerAdapter(cloudAdapter);
  registerAdapter(natAdapter);
}

export function builtinInterfaces(registry: ProjectRegistry, nodeId: string): string[] {
  return runtimes(registry).get(nodeId)?.interfaces ?? [];
}
