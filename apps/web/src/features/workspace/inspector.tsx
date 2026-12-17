import { zodResolver } from '@hookform/resolvers/zod';
import type { DrawingRow, LinkRow, NodeRow, ProjectRow, SymbolRow } from '@netlabor/contract';
import { FloppyDiskIcon as Save } from '@phosphor-icons/react';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { Badge } from '../../components/badge.tsx';
import { Field, Input, Select, Textarea } from '../../components/field.tsx';
import { Notice } from '../../components/notice.tsx';
import { Table, TBody, Td, THead, Th, Tr } from '../../components/table.tsx';
import { useMe } from '../../features/auth/use-me.ts';
import { formatStamp } from '../../lib/format.ts';
import { Spinner } from '../../components/page.tsx';
import { orpc } from '../../lib/api.ts';
import {
  GroupedPropertyFields,
  PROPERTY_FIELDS,
  type PropertyField,
  PropertyFieldInput,
  parseTemplateProperties,
  withProperty,
} from '../templates/template-property-fields.tsx';
import { DynamipsIdlepcPanel } from './dynamips-idlepc-panel.tsx';
import { ProjectStatsPanel } from './inspector-stats.tsx';

import { NodeFilesPanel } from './node-files-panel.tsx';
import { QemuDisksPanel } from './qemu-disks-panel.tsx';
import type { NodeUpdateInput } from './schema-types.ts';
import { Button } from '@netlabor/ui/components/button';

type NodeTab = 'properties' | 'ports' | 'files';

const nodeSchema = z.object({
  name: z.string().min(1, 'enter a node name').max(128, 'use at most 128 characters'),
  symbol: z.string().min(1),
  locked: z.boolean(),
  consoleAutoStart: z.boolean(),
  x: z.number({ error: 'enter a number' }).finite('enter a number'),
  y: z.number({ error: 'enter a number' }).finite('enter a number'),
});

type NodeValues = z.infer<typeof nodeSchema>;

/** Image references a node's properties carry (same keys the agent resolves). */
function nodeImageIds(properties: Record<string, unknown>): string[] {
  const ids = new Set<string>();
  const disks = properties.disks;
  if (disks && typeof disks === 'object') {
    for (const value of Object.values(disks as Record<string, unknown>)) {
      if (value && typeof value === 'object' && 'imageId' in value) {
        const imageId = value.imageId;
        if (typeof imageId === 'string' && imageId !== '') ids.add(imageId);
      }
    }
  }
  for (const key of ['cdromImageId', 'biosImageId', 'kernelImageId', 'initrdImageId', 'imageId']) {
    const value = properties[key];
    if (typeof value === 'string' && value !== '') ids.add(value);
  }
  return [...ids];
}

const IMAGE_STATE: Record<string, { tone: 'up' | 'warn' | 'down'; label: string; hint: string }> = {
  present: {
    tone: 'up',
    label: 'present',
    hint: 'The image is present on this compute and the node can start.',
  },
  syncing: {
    tone: 'warn',
    label: 'syncing',
    hint: 'The image is still being replicated to this compute.',
  },
  missing: {
    tone: 'down',
    label: 'missing',
    hint: 'The image is not present on this compute; replicate it from Library → Images.',
  },
};

interface InspectorProps {
  project: ProjectRow;
  node: NodeRow | null;
  link: LinkRow | null;
  drawing: DrawingRow | null;
  symbols: SymbolRow[];
  onUpdateNode: (id: string, patch: NodeUpdateInput, label: string) => Promise<void>;
  onOpenLink: (linkId: string) => void;
  onDeleteLink: (link: LinkRow) => void;
  onDeleteDrawing: (drawing: DrawingRow) => void;
  onUpdateDrawing: (drawing: DrawingRow, text: string) => Promise<void>;
}

/** Right-hand inspector: node properties, ports, files, console, link and drawing detail. */
export function Inspector({
  project,
  node,
  link,
  drawing,
  symbols,
  onUpdateNode,
  onOpenLink,
  onDeleteLink,
  onDeleteDrawing,
  onUpdateDrawing,
}: InspectorProps) {
  const { can } = useMe();
  const canReadImages = can('image.read');
  const canReadComputes = can('compute.read');
  const images = useQuery({
    ...orpc.images.list.queryOptions({ input: { limit: 500, offset: 0 } }),
    enabled: canReadImages,
    retry: false,
  });
  const computes = useQuery({
    ...orpc.computes.list.queryOptions({ input: {} }),
    enabled: canReadComputes,
    retry: false,
  });
  const [tab, setTab] = useState<NodeTab>('properties');
  const [advanced, setAdvanced] = useState('{}');
  const [advancedError, setAdvancedError] = useState<string | null>(null);
  const [props, setProps] = useState<Record<string, unknown>>({});
  const [portFirst, setPortFirst] = useState('');
  const [portFormat, setPortFormat] = useState('');
  const [portMapping, setPortMapping] = useState<unknown>([]);
  const [portsError, setPortsError] = useState<string | null>(null);
  const [saving, setSaving] = useState<'properties' | 'ports' | 'advanced' | null>(null);

  const form = useForm<NodeValues>({
    resolver: zodResolver(nodeSchema),
    defaultValues: {
      name: '',
      symbol: 'router',
      locked: false,
      consoleAutoStart: true,
      x: 0,
      y: 0,
    },
  });

  useEffect(() => {
    setTab('properties');
    setAdvancedError(null);
  }, []);

  useEffect(() => {
    if (!node) return;
    form.reset({
      name: node.name,
      symbol: node.symbol,
      locked: node.locked,
      consoleAutoStart: node.consoleAutoStart,
      x: Math.round(node.x),
      y: Math.round(node.y),
    });
  }, [
    node?.id,
    node?.name,
    node?.symbol,
    node?.locked,
    node?.consoleAutoStart,
    node?.x,
    node?.y,
    form,
    node,
  ]);

  useEffect(() => {
    if (!node) return;
    setAdvanced(JSON.stringify(node.properties, null, 2));
    setProps(node.properties);
    setPortFirst(
      typeof node.properties.firstPortName === 'string' ? node.properties.firstPortName : '',
    );
    setPortFormat(
      typeof node.properties.portNameFormat === 'string' ? node.properties.portNameFormat : '',
    );
    setPortMapping(node.properties.portsMapping ?? []);
    setPortsError(null);
  }, [node]);

  const projectLocked = project.locked;
  const canUpdate = can('node.update') && !projectLocked && saving === null;
  const canFiles = can('node.files');
  const canLinkWrite = can('link.write') && !projectLocked;
  const portsKind: PropertyField['portsKind'] =
    node?.nodeType === 'cloud'
      ? 'cloud'
      : node?.nodeType === 'ethernet_switch'
        ? 'switch'
        : node?.nodeType === 'ethernet_hub'
          ? 'hub'
          : undefined;
  const mappingField: PropertyField = {
    key: 'portsMapping',
    label: 'Port mapping',
    kind: 'ports',
    portsKind: portsKind ?? 'cloud',
    hint: 'Ports are positional: name, port number, and lane mapping.',
  };

  /** Save port labels and the structured port map without touching other fields. */
  async function savePorts() {
    if (!node || saving !== null) return;
    const next: Record<string, unknown> = {
      ...props,
      firstPortName: portFirst.trim() === '' ? undefined : portFirst.trim(),
      portNameFormat: portFormat.trim() === '' ? undefined : portFormat.trim(),
    };
    if (portsKind) next.portsMapping = portMapping;
    const validated = parseTemplateProperties(node.nodeType, next);
    if (!validated.ok) {
      setPortsError(validated.message);
      return;
    }
    setPortsError(null);
    setProps(validated.value);
    setSaving('ports');
    try {
      await onUpdateNode(node.id, { properties: validated.value }, 'ports');
    } finally {
      setSaving(null);
    }
  }

  /** One save for identity, placement, and validated runtime properties. */
  async function saveAll(values: NodeValues) {
    if (!node || saving !== null) return;
    let nextProperties = props;
    if (node.nodeType === 'iou') {
      const validated = parseTemplateProperties('iou', props);
      if (!validated.ok) {
        setAdvancedError(validated.message);
        return;
      }
      nextProperties = validated.value;
    } else if (
      node.nodeType === 'cloud' ||
      node.nodeType === 'ethernet_switch' ||
      node.nodeType === 'ethernet_hub'
    ) {
      const validated = parseTemplateProperties(node.nodeType, {
        portsMapping: props.portsMapping ?? [],
      });
      if (!validated.ok) {
        setAdvancedError(`portsMapping: ${validated.message}`);
        return;
      }
      nextProperties = { ...props, portsMapping: validated.value.portsMapping };
    }
    setAdvancedError(null);
    setSaving('properties');
    try {
      await onUpdateNode(
        node.id,
        {
          name: values.name.trim(),
          symbol: values.symbol,
          locked: values.locked,
          consoleAutoStart: values.consoleAutoStart,
          x: values.x,
          y: values.y,
          properties: nextProperties,
        },
        'properties',
      );
    } finally {
      setSaving(null);
    }
  }

  const compute = node ? computes.data?.find((row) => row.id === node.computeId) : undefined;
  const nodeImages = node ? nodeImageIds(node.properties) : [];
  const imageRows = node
    ? nodeImages.map((imageId) => {
        const image = images.data?.find((row) => row.id === imageId);
        const replica = image?.replicas.find((row) => row.computeId === node.computeId);
        return {
          id: imageId,
          name: image?.name ?? 'Unknown image',
          state: replica?.state ?? 'missing',
        };
      })
    : [];
  const imageNeeded = node
    ? node.nodeType === 'qemu' || node.nodeType === 'iou' || node.nodeType === 'dynamips'
    : false;
  const saveDisabledReason = projectLocked
    ? 'The project is locked; unlock it to edit nodes.'
    : !can('node.update')
      ? 'Requires the node.update privilege.'
      : saving !== null
        ? 'Saving changes…'
        : undefined;

  return (
    <aside
      className="flex h-full min-h-0 flex-col border-l"
      style={{ borderColor: 'var(--color-rule)', background: 'var(--color-panel)' }}
      aria-label="Inspector"
    >
      <div className="border-b px-3 py-2" style={{ borderColor: 'var(--color-rule)' }}>
        <div className="nb-rule-label">Inspector</div>
        <div className="mt-0.5 flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-[13px] font-medium">
            {node?.name ?? link?.nodeAName ?? drawing?.type ?? project.name}
          </span>
          {node ? (
            <Badge
              tone={
                node.status === 'started'
                  ? 'up'
                  : node.status === 'error'
                    ? 'down'
                    : node.status === 'suspended'
                      ? 'warn'
                      : 'neutral'
              }
            >
              {node.status}
            </Badge>
          ) : link ? (
            <Badge
              tone={
                link.status === 'active'
                  ? 'up'
                  : link.status === 'error'
                    ? 'down'
                    : link.status === 'suspended'
                      ? 'warn'
                      : 'neutral'
              }
            >
              {link.status}
            </Badge>
          ) : null}
        </div>
        {node ? (
          <div
            className="tabular mt-1 truncate text-[10px]"
            style={{ color: 'var(--color-ink-faint)' }}
            title={`Node ${node.id}`}
          >
            {node.nodeType} · {node.computeName} · updated {formatStamp(node.updatedAt)}
          </div>
        ) : null}
      </div>

      {projectLocked ? (
        <div className="px-3 pt-2">
          <Notice tone="warn">The project is locked. Topology editing is disabled.</Notice>
        </div>
      ) : null}

      {node ? (
        <>
          <div
            className="flex shrink-0 border-b px-1"
            style={{ borderColor: 'var(--color-rule)' }}
            role="tablist"
            aria-label="Node inspector tabs"
          >
            {(
              [
                ['properties', 'Properties'],
                ['ports', 'Ports'],
                ['files', 'Files'],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                role="tab"
                aria-selected={tab === value}
                className="px-2 py-1.5 text-[11px]"
                style={{
                  color: tab === value ? 'var(--color-ink)' : 'var(--color-ink-dim)',
                  borderBottom:
                    tab === value ? '2px solid var(--color-copper)' : '2px solid transparent',
                }}
                onClick={() => setTab(value)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
            {tab === 'properties' ? (
              <form
                className="flex flex-col gap-2.5"
                onSubmit={(event) => {
                  void form.handleSubmit((values) => saveAll(values))(event);
                }}
              >
                <section
                  className="rounded-[3px] border px-2 py-2"
                  style={{ borderColor: 'var(--color-rule)' }}
                  aria-label="Compute allocation and image sync"
                >
                  <div className="mb-1.5">
                    <span className="nb-rule-label">Allocation &amp; image sync</span>
                  </div>
                  <div className="flex flex-col gap-2 text-[11px]">
                    <div className="flex items-center justify-between gap-2">
                      <span style={{ color: 'var(--color-ink-faint)' }}>Compute</span>
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate" title={node.computeId}>
                          {node.computeName}
                        </span>
                        {compute ? (
                          <Badge
                            tone={
                              compute.status === 'online'
                                ? 'up'
                                : compute.status === 'error'
                                  ? 'down'
                                  : 'neutral'
                            }
                            title={
                              compute.status === 'online'
                                ? `Online · underlay #${compute.underlayIndex} · ${compute.underlayHost}`
                                : `Compute is ${compute.status}`
                            }
                          >
                            {compute.status}
                          </Badge>
                        ) : computes.isPending && canReadComputes ? (
                          <Spinner size={10} />
                        ) : null}
                      </span>
                    </div>
                    {compute ? (
                      <div className="flex items-center justify-between gap-2">
                        <span style={{ color: 'var(--color-ink-faint)' }}>Underlay</span>
                        <span className="tabular truncate" title={`${compute.url} · ${compute.id}`}>
                          #{compute.underlayIndex} · {compute.underlayHost}
                        </span>
                      </div>
                    ) : null}
                    <div className="border-t pt-1.5" style={{ borderColor: 'var(--color-rule)' }}>
                      <div className="mb-1" style={{ color: 'var(--color-ink-faint)' }}>
                        Images
                      </div>
                      {!canReadImages ? (
                        <p style={{ color: 'var(--color-ink-faint)' }}>
                          Requires the image.read privilege to show image sync state.
                        </p>
                      ) : images.isPending ? (
                        <p
                          className="flex items-center gap-1"
                          style={{ color: 'var(--color-ink-faint)' }}
                        >
                          <Spinner size={10} /> Reading image state…
                        </p>
                      ) : images.isError ? (
                        <p style={{ color: 'var(--color-signal-down)' }}>
                          Image sync state is unavailable.
                        </p>
                      ) : imageRows.length === 0 ? (
                        <p style={{ color: 'var(--color-ink-faint)' }}>
                          {imageNeeded
                            ? 'No image selected for this node.'
                            : 'No image required for this device.'}
                        </p>
                      ) : (
                        <ul className="flex flex-col gap-1">
                          {imageRows.map((row) => {
                            const state = IMAGE_STATE[row.state] ?? IMAGE_STATE.missing!;
                            return (
                              <li
                                key={row.id}
                                className="flex items-center justify-between gap-2"
                                title={state.hint}
                              >
                                <span className="truncate" title={row.id}>
                                  {row.name}
                                </span>
                                <Badge tone={state.tone} title={state.hint}>
                                  {state.label}
                                </Badge>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </div>
                  </div>
                </section>
                <Field label="Name" htmlFor="node-name" error={form.formState.errors.name?.message}>
                  <Input
                    id="node-name"
                    className="py-1 text-[12px]"
                    disabled={!canUpdate}
                    title={!canUpdate ? saveDisabledReason : undefined}
                    {...form.register('name')}
                  />
                </Field>
                <Field label="Symbol" htmlFor="node-symbol">
                  <Select
                    id="node-symbol"
                    className="py-1 text-[12px]"
                    disabled={!canUpdate}
                    title={!canUpdate ? saveDisabledReason : undefined}
                    {...form.register('symbol')}
                  >
                    {symbols.map((symbol) => (
                      <option key={symbol.id} value={symbol.id}>
                        {symbol.name}
                      </option>
                    ))}
                  </Select>
                </Field>
                <details className="border-t pt-2" style={{ borderColor: 'var(--color-rule)' }}>
                  <summary
                    className="cursor-pointer text-[11px]"
                    style={{ color: 'var(--color-ink-dim)' }}
                  >
                    Placement &amp; startup
                  </summary>
                  <div className="mt-1.5 flex flex-col gap-2">
                    <div className="grid grid-cols-2 gap-2">
                      <Field label="X" htmlFor="node-x" error={form.formState.errors.x?.message}>
                        <Input
                          id="node-x"
                          type="number"
                          className="py-1 text-[12px]"
                          disabled={!canUpdate}
                          {...form.register('x', { valueAsNumber: true })}
                        />
                      </Field>
                      <Field label="Y" htmlFor="node-y" error={form.formState.errors.y?.message}>
                        <Input
                          id="node-y"
                          type="number"
                          className="py-1 text-[12px]"
                          disabled={!canUpdate}
                          {...form.register('y', { valueAsNumber: true })}
                        />
                      </Field>
                    </div>
                    <label className="flex items-center gap-2 text-[12px]">
                      <input
                        type="checkbox"
                        className="size-3.5"
                        style={{ accentColor: 'var(--color-copper)' }}
                        disabled={!canUpdate}
                        {...form.register('locked')}
                      />
                      Lock node position
                    </label>
                    <label className="flex items-center gap-2 text-[12px]">
                      <input
                        type="checkbox"
                        className="size-3.5"
                        style={{ accentColor: 'var(--color-copper)' }}
                        disabled={!canUpdate}
                        {...form.register('consoleAutoStart')}
                      />
                      Auto-open console on start
                    </label>
                  </div>
                </details>
                {PROPERTY_FIELDS[node.nodeType]?.length ? (
                  <section className="border-t pt-2" style={{ borderColor: 'var(--color-rule)' }}>
                    <div className="mb-1.5">
                      <span className="nb-rule-label">
                        {node.nodeType === 'vpcs' ? 'PC specs' : 'Runtime'}
                      </span>
                    </div>
                    <GroupedPropertyFields
                      fields={PROPERTY_FIELDS[node.nodeType] ?? []}
                      values={props}
                      disabled={!canUpdate}
                      onChange={(key, value) => {
                        const next = withProperty(
                          props,
                          key,
                          value === '' || value === undefined ? undefined : value,
                        );
                        setProps(next);
                        setAdvanced(JSON.stringify(next, null, 2));
                        setAdvancedError(null);
                      }}
                    />
                  </section>
                ) : null}
                {node.nodeType === 'qemu' ? (
                  <details className="border-t pt-2" style={{ borderColor: 'var(--color-rule)' }}>
                    <summary
                      className="cursor-pointer text-[11px]"
                      style={{ color: 'var(--color-ink-dim)' }}
                    >
                      Storage
                    </summary>
                    <div className="mt-1.5">
                      <QemuDisksPanel
                        key={node.id}
                        node={node}
                        canUpdate={canUpdate}
                        canListFiles={canFiles}
                      />
                    </div>
                  </details>
                ) : null}
                {node.nodeType === 'dynamips' ? (
                  <details className="border-t pt-2" style={{ borderColor: 'var(--color-rule)' }}>
                    <summary
                      className="cursor-pointer text-[11px]"
                      style={{ color: 'var(--color-ink-dim)' }}
                    >
                      Idle-PC
                    </summary>
                    <div className="mt-1.5">
                      <DynamipsIdlepcPanel
                        key={node.id}
                        node={node}
                        canUpdate={canUpdate}
                        canProbe={can('compute.read')}
                      />
                    </div>
                  </details>
                ) : null}
                <details
                  className="mt-1 border-t pt-2"
                  style={{ borderColor: 'var(--color-rule)' }}
                >
                  <summary
                    className="cursor-pointer text-[11px]"
                    style={{ color: 'var(--color-ink-dim)' }}
                  >
                    Advanced properties (JSON)
                  </summary>
                  <Textarea
                    aria-label="Node properties JSON"
                    className="tabular mt-1 min-h-40 resize-y font-mono text-[11px] leading-[1.5]"
                    value={advanced}
                    spellCheck={false}
                    disabled={!canUpdate}
                    onChange={(event) => {
                      setAdvanced(event.target.value);
                      setAdvancedError(null);
                    }}
                  />
                  {advancedError ? (
                    <p
                      className="mt-1 text-[11px]"
                      role="alert"
                      style={{ color: 'var(--color-signal-down)' }}
                    >
                      {advancedError}
                    </p>
                  ) : null}
                  <Button
                    type="button"
                    disabled={!canUpdate || saving !== null}
                    title={!canUpdate || saving !== null ? saveDisabledReason : undefined}
                    onClick={() => {
                      if (saving !== null) return;
                      let parsed: unknown;
                      try {
                        parsed = JSON.parse(advanced);
                      } catch {
                        setAdvancedError('The properties are not valid JSON.');
                        return;
                      }
                      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
                        setAdvancedError('The properties must be a JSON object.');
                        return;
                      }
                      setAdvancedError(null);
                      setProps(parsed as Record<string, unknown>);
                      setSaving('advanced');
                      void onUpdateNode(
                        node.id,
                        { properties: parsed as Record<string, unknown> },
                        'advanced JSON',
                      ).finally(() => setSaving(null));
                    }}
                    className="mt-1"
                    variant="outline"
                    size="xs"
                  >
                    {saving === 'advanced' ? (
                      <>
                        <Spinner size={11} /> Saving…
                      </>
                    ) : (
                      'Save advanced JSON'
                    )}
                  </Button>
                </details>
                <div
                  className="sticky bottom-0 -mx-3 mt-1 border-t px-3 py-2"
                  style={{
                    borderColor: 'var(--color-rule)',
                    background: 'var(--color-panel)',
                  }}
                >
                  <Button
                    type="submit"
                    disabled={!canUpdate || saving !== null}
                    title={!canUpdate || saving !== null ? saveDisabledReason : undefined}
                    className="w-full"
                    variant="default"
                    size="xs"
                  >
                    {saving === 'properties' ? (
                      <>
                        <Spinner size={11} /> Saving…
                      </>
                    ) : (
                      <>
                        <Save size={12} aria-hidden /> Save changes
                      </>
                    )}
                  </Button>
                </div>
              </form>
            ) : tab === 'ports' ? (
              <div className="flex flex-col gap-2">
                <section
                  className="rounded-[3px] border px-2 py-2"
                  style={{ borderColor: 'var(--color-rule)' }}
                >
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <span className="nb-rule-label">Port settings</span>
                    <Button
                      type="button"
                      disabled={!canUpdate || saving !== null}
                      title={!canUpdate || saving !== null ? saveDisabledReason : undefined}
                      onClick={() => void savePorts()}
                      variant="outline"
                      size="xs"
                    >
                      {saving === 'ports' ? (
                        <>
                          <Spinner size={11} /> Saving…
                        </>
                      ) : (
                        <>
                          <Save size={12} aria-hidden /> Save ports
                        </>
                      )}
                    </Button>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <Field label="First port name" htmlFor="port-first-name">
                      <Input
                        id="port-first-name"
                        className="py-1 text-[11px]"
                        placeholder="Ethernet"
                        value={portFirst}
                        disabled={!canUpdate}
                        onChange={(event) => setPortFirst(event.target.value)}
                      />
                    </Field>
                    <Field
                      label="Name format"
                      htmlFor="port-name-format"
                      hint="{0} or %d is the port index"
                    >
                      <Input
                        id="port-name-format"
                        className="tabular py-1 text-[11px]"
                        placeholder="Ethernet{0}"
                        value={portFormat}
                        disabled={!canUpdate}
                        onChange={(event) => setPortFormat(event.target.value)}
                      />
                    </Field>
                  </div>
                  {portsKind ? (
                    <div className="mt-2">
                      <PropertyFieldInput
                        field={mappingField}
                        value={portMapping}
                        disabled={!canUpdate}
                        onChange={(value) => setPortMapping(value)}
                      />
                    </div>
                  ) : null}
                  {portsError ? (
                    <p
                      className="mt-1 text-[11px]"
                      role="alert"
                      style={{ color: 'var(--color-signal-down)' }}
                    >
                      {portsError}
                    </p>
                  ) : null}
                </section>
                <Table label="Node ports">
                  <THead>
                    <Th>Port</Th>
                    <Th align="right">Adapter</Th>
                    <Th align="right">Port</Th>
                    <Th>Type</Th>
                  </THead>
                  <TBody>
                    {node.ports.map((port) => (
                      <Tr key={`${port.adapter}:${port.port}`}>
                        <Td mono>{port.name}</Td>
                        <Td mono align="right">
                          {port.adapter}
                        </Td>
                        <Td mono align="right">
                          {port.port}
                        </Td>
                        <Td mono>{port.type}</Td>
                      </Tr>
                    ))}
                  </TBody>
                </Table>
                {node.ports.length === 0 ? (
                  <p className="text-[11px]" style={{ color: 'var(--color-ink-faint)' }}>
                    This node has no linkable ports.
                  </p>
                ) : null}
              </div>
            ) : tab === 'files' ? (
              canFiles ? (
                <NodeFilesPanel key={node.id} node={node} />
              ) : (
                <Notice tone="warn">Reading node files requires the node.files privilege.</Notice>
              )
            ) : null}
          </div>
        </>
      ) : link ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-1">
              <Badge tone="copper">{link.linkType}</Badge>
              {link.suspend ? <Badge tone="warn">suspended</Badge> : null}
              {link.capture?.active ? <Badge tone="down">capturing</Badge> : null}
            </div>
            <div className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1 text-[11px]">
              <span className="nb-rule-label">Endpoints</span>
              <span className="tabular">
                {link.nodeAName}:{link.adapterA}/{link.portA} ↔ {link.nodeBName}:{link.adapterB}/
                {link.portB}
              </span>
              <span className="nb-rule-label">Dataplane</span>
              <span className="tabular">{link.dataplane?.mode ?? 'inactive'}</span>
              <span className="nb-rule-label">Capture</span>
              <span className="tabular">
                {link.capture
                  ? `${link.capture.active ? 'active' : 'stopped'} · ${link.capture.sizeBytes} bytes · ${link.capture.dlt}`
                  : 'none'}
              </span>
              <span className="nb-rule-label">Updated</span>
              <span className="tabular">{formatStamp(link.updatedAt)}</span>
            </div>
            <div>
              <div className="nb-rule-label mb-1">Filters</div>
              {Object.keys(link.filters).length === 0 ? (
                <p className="text-[11px]" style={{ color: 'var(--color-ink-faint)' }}>
                  No impairment or BPF filter.
                </p>
              ) : (
                <ul className="tabular flex flex-wrap gap-1 text-[10px]">
                  {Object.entries(link.filters).map(([key, value]) => (
                    <li
                      key={key}
                      className="rounded-[2px] border px-1"
                      style={{ borderColor: 'var(--color-rule)' }}
                    >
                      {key}={String(value)}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="flex flex-wrap gap-1">
              <Button type="button" onClick={() => onOpenLink(link.id)} variant="default" size="xs">
                Filters &amp; capture
              </Button>
              {canLinkWrite ? (
                <Button
                  type="button"
                  onClick={() => onDeleteLink(link)}
                  variant="destructive"
                  size="xs"
                >
                  Delete link
                </Button>
              ) : null}
            </div>
            <p className="text-[10px]" style={{ color: 'var(--color-ink-faint)' }}>
              Click a link on the canvas to reopen the filter and capture dialog.
            </p>
          </div>
        </div>
      ) : drawing ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
          <div className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1 text-[11px]">
            <span className="nb-rule-label">Type</span>
            <span>{drawing.type}</span>
            <span className="nb-rule-label">Layer</span>
            <span>{drawing.layer}</span>
            <span className="nb-rule-label">Position</span>
            <span className="tabular">
              {drawing.x}, {drawing.y}
            </span>
            <span className="nb-rule-label">Size</span>
            <span className="tabular">
              {drawing.width} × {drawing.height}
            </span>
            <span className="nb-rule-label">Locked</span>
            <span>{drawing.locked ? 'yes' : 'no'}</span>
          </div>
          {drawing.text !== null ? (
            <DrawingTextEditor
              drawing={drawing}
              editable={can('drawing.write') && !projectLocked}
              onSave={(text) => onUpdateDrawing(drawing, text)}
            />
          ) : null}
          {can('drawing.write') && !projectLocked ? (
            <Button
              type="button"
              onClick={() => onDeleteDrawing(drawing)}
              className="mt-2"
              variant="destructive"
              size="xs"
            >
              Delete drawing
            </Button>
          ) : null}
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
          <div className="flex flex-col gap-3">
            <ProjectStatsPanel projectId={project.id} />
            <div>
              <div className="nb-rule-label mb-1">Variables</div>
              {Object.keys(project.variables).length === 0 ? (
                <p className="text-[11px]" style={{ color: 'var(--color-ink-faint)' }}>
                  No project variables.
                </p>
              ) : (
                <Table label="Project variables">
                  <THead>
                    <Th>Key</Th>
                    <Th>Value</Th>
                  </THead>
                  <TBody>
                    {Object.entries(project.variables).map(([key, value]) => (
                      <Tr key={key}>
                        <Td mono>{key}</Td>
                        <Td mono>{value}</Td>
                      </Tr>
                    ))}
                  </TBody>
                </Table>
              )}
            </div>
            <p className="text-[10px]" style={{ color: 'var(--color-ink-faint)' }}>
              Select a node to edit its properties, ports, and files.
            </p>
          </div>
        </div>
      )}
    </aside>
  );
}

/** Editable text for text and note drawings; solves the read-only canvas gap. */
function DrawingTextEditor({
  drawing,
  editable,
  onSave,
}: {
  drawing: DrawingRow;
  editable: boolean;
  onSave: (text: string) => Promise<void>;
}) {
  const [text, setText] = useState(drawing.text ?? '');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    setText(drawing.text ?? '');
  }, [drawing.id, drawing.text]);
  if (!editable) {
    return <Textarea className="mt-2 min-h-24 text-[12px]" readOnly value={text} />;
  }
  const dirty = text !== (drawing.text ?? '');
  async function save() {
    if (saving) return;
    setSaving(true);
    try {
      await onSave(text);
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="mt-2 flex flex-col gap-1.5">
      <Textarea
        aria-label="Drawing text"
        className="min-h-24 text-[12px]"
        value={text}
        disabled={saving}
        onChange={(event) => setText(event.target.value)}
      />
      <Button
        type="button"
        disabled={!dirty || saving}
        onClick={() => void save()}
        className="self-end"
        variant="default"
        size="xs"
      >
        {saving ? (
          <>
            <Spinner size={11} /> Saving…
          </>
        ) : (
          <>
            <Save size={12} aria-hidden /> Save text
          </>
        )}
      </Button>
    </div>
  );
}
