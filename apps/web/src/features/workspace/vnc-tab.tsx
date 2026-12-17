import type { ConsoleTicketOutput } from '@netlabor/contract';
import RFB from '@novnc/novnc';
import {
  CaretDownIcon as ChevronDown,
  ClipboardTextIcon as ClipboardText,
  EyeIcon as Eye,
  EyeSlashIcon as EyeSlash,
  KeyboardIcon as Keyboard,
  MonitorIcon as Monitor,
} from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import type { z } from 'zod';
import { client } from '../../lib/api.ts';
import { messageOf } from '../../lib/errors.ts';
import { Spinner } from '../../components/page.tsx';
import { Select } from '../../components/field.tsx';
import { Button } from '@netlabor/ui/components/button';
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from '@netlabor/ui/components/popover';
import { Textarea } from '@netlabor/ui/components/textarea';

function socketUrl(wsUrl: string): string {
  // The controller ticket endpoint reports the console path for both purposes;
  // the VNC ticket is only accepted by the /ws/vnc upgrade.
  const path = wsUrl.replace('/ws/console/', '/ws/vnc/');
  if (path.startsWith('/')) {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${protocol}//${window.location.host}${path}`;
  }
  return path;
}

type ConnectionState = 'connecting' | 'open' | 'closed' | 'error';
type ConsoleTicket = z.infer<typeof ConsoleTicketOutput>;
type ScaleMode = 'local' | 'remote' | 'both' | 'none' | 'clip';

const SCALE_MODES: { value: ScaleMode; label: string }[] = [
  { value: 'local', label: 'Fit to window' },
  { value: 'remote', label: 'Resize remote' },
  { value: 'both', label: 'Fit + resize remote' },
  { value: 'none', label: 'Actual size' },
  { value: 'clip', label: 'Clip + drag' },
];

/** Apply a scaling mode through noVNC's supported properties. */
function applyScaleMode(rfb: RFB, mode: ScaleMode): void {
  rfb.scaleViewport = mode === 'local' || mode === 'both';
  rfb.resizeSession = mode === 'remote' || mode === 'both';
  rfb.clipViewport = mode === 'clip';
  rfb.dragViewport = mode === 'clip';
}

interface KeyDef {
  keysym: number;
  code: string;
}

const KEYS: Record<string, KeyDef> = {
  ctrl: { keysym: 0xffe3, code: 'ControlLeft' },
  alt: { keysym: 0xffe9, code: 'AltLeft' },
  shift: { keysym: 0xffe1, code: 'ShiftLeft' },
  meta: { keysym: 0xffe7, code: 'MetaLeft' },
  escape: { keysym: 0xff1b, code: 'Escape' },
  tab: { keysym: 0xff09, code: 'Tab' },
  backspace: { keysym: 0xff08, code: 'Backspace' },
  enter: { keysym: 0xff0d, code: 'Enter' },
  delete: { keysym: 0xffff, code: 'Delete' },
  insert: { keysym: 0xff63, code: 'Insert' },
  home: { keysym: 0xff50, code: 'Home' },
  end: { keysym: 0xff57, code: 'End' },
  pageUp: { keysym: 0xff55, code: 'PageUp' },
  pageDown: { keysym: 0xff56, code: 'PageDown' },
  print: { keysym: 0xff61, code: 'PrintScreen' },
  arrowUp: { keysym: 0xff52, code: 'ArrowUp' },
  arrowDown: { keysym: 0xff54, code: 'ArrowDown' },
  arrowLeft: { keysym: 0xff51, code: 'ArrowLeft' },
  arrowRight: { keysym: 0xff53, code: 'ArrowRight' },
};

const FUNCTION_KEYS: { label: string; def: KeyDef }[] = Array.from({ length: 12 }, (_, index) => ({
  label: `F${index + 1}`,
  def: { keysym: 0xffbe + index, code: `F${index + 1}` },
}));

const SPECIAL_KEYS: { label: string; def: KeyDef }[] = [
  { label: 'Esc', def: KEYS.escape as KeyDef },
  { label: 'Tab', def: KEYS.tab as KeyDef },
  { label: 'Backspace', def: KEYS.backspace as KeyDef },
  { label: 'Enter', def: KEYS.enter as KeyDef },
  { label: 'Delete', def: KEYS.delete as KeyDef },
  { label: 'Insert', def: KEYS.insert as KeyDef },
  { label: 'Home', def: KEYS.home as KeyDef },
  { label: 'End', def: KEYS.end as KeyDef },
  { label: 'PgUp', def: KEYS.pageUp as KeyDef },
  { label: 'PgDn', def: KEYS.pageDown as KeyDef },
  { label: 'Print', def: KEYS.print as KeyDef },
  { label: '↑', def: KEYS.arrowUp as KeyDef },
  { label: '↓', def: KEYS.arrowDown as KeyDef },
  { label: '←', def: KEYS.arrowLeft as KeyDef },
  { label: '→', def: KEYS.arrowRight as KeyDef },
];

function sendKeyChord(rfb: RFB, keys: KeyDef[]): void {
  for (const key of keys) rfb.sendKey(key.keysym, key.code, true);
  for (const key of [...keys].reverse()) rfb.sendKey(key.keysym, key.code, false);
}

interface RfbCursor {
  change(rgba: Uint8Array, hotx: number, hoty: number, w: number, h: number): void;
}

interface RfbDisplay {
  scale: number;
  _rescale(factor: number): void;
}

/**
 * noVNC draws the server cursor at framebuffer size even when the framebuffer
 * is scaled to fit, so its hotspot drifts from the pointer (novnc/noVNC#1128).
 * Redraw the cursor, hotspot included, at the current display scale and return
 * a redraw hook for layout changes.
 */
function scaleCursorWithViewport(rfb: RFB): () => void {
  const internals = rfb as unknown as { _display?: RfbDisplay; _cursor?: RfbCursor };
  const display = internals._display;
  const cursor = internals._cursor;
  if (!display || !cursor) return () => undefined;

  const originalChange = cursor.change.bind(cursor);
  let last: { rgba: Uint8Array; hotx: number; hoty: number; w: number; h: number } | null = null;

  const draw = () => {
    if (!last) return;
    const { rgba, hotx, hoty, w, h } = last;
    const scale = display.scale;
    if (!Number.isFinite(scale) || scale <= 0 || scale === 1 || w === 0 || h === 0) {
      originalChange(rgba, hotx, hoty, w, h);
      return;
    }
    const width = Math.max(1, Math.round(w * scale));
    const height = Math.max(1, Math.round(h * scale));
    const source = document.createElement('canvas');
    source.width = w;
    source.height = h;
    source.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(rgba), w, h), 0, 0);
    const scaled = document.createElement('canvas');
    scaled.width = width;
    scaled.height = height;
    const context = scaled.getContext('2d');
    if (!context) {
      originalChange(rgba, hotx, hoty, w, h);
      return;
    }
    context.imageSmoothingEnabled = false;
    context.drawImage(source, 0, 0, width, height);
    const image = context.getImageData(0, 0, width, height);
    const clampHotspot = (value: number, limit: number) =>
      Math.min(Math.max(0, Math.round(value)), Math.max(0, limit - 1));
    originalChange(
      new Uint8Array(image.data.buffer),
      clampHotspot(hotx * scale, width),
      clampHotspot(hoty * scale, height),
      width,
      height,
    );
  };

  cursor.change = (rgba, hotx, hoty, w, h) => {
    last = { rgba, hotx, hoty, w, h };
    draw();
  };
  if (typeof display._rescale === 'function') {
    const rescale = display._rescale.bind(display);
    display._rescale = (factor) => {
      rescale(factor);
      draw();
    };
  }
  return draw;
}

interface RfbDetail {
  clean?: boolean;
  name?: string;
  reason?: string;
  status?: string;
  text?: string;
}

function rfbDetail(event: Event): RfbDetail {
  if (!(event instanceof CustomEvent)) return {};
  const detail: unknown = event.detail;
  if (typeof detail !== 'object' || detail === null) return {};
  const result: RfbDetail = {};
  if ('clean' in detail && typeof detail.clean === 'boolean') result.clean = detail.clean;
  if ('name' in detail && typeof detail.name === 'string') result.name = detail.name;
  if ('reason' in detail && typeof detail.reason === 'string') result.reason = detail.reason;
  if ('status' in detail && typeof detail.status === 'string') result.status = detail.status;
  if ('text' in detail && typeof detail.text === 'string') result.text = detail.text;
  return result;
}

/**
 * noVNC surface over the controller VNC WebSocket. Tickets are single-use, so
 * every reconnect buys a fresh one before handing the URL to noVNC.
 */
export function VncTab({ nodeId, label }: { nodeId: string; label: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const rfbRef = useRef<RFB | null>(null);
  const scaleModeRef = useRef<ScaleMode>('local');
  const viewOnlyRef = useRef(false);
  const [state, setState] = useState<ConnectionState>('connecting');
  const [notice, setNotice] = useState<string | null>(null);
  const [desktop, setDesktop] = useState<string | null>(null);
  const [scaleMode, setScaleMode] = useState<ScaleMode>('local');
  const [viewOnly, setViewOnly] = useState(false);
  const [keysOpen, setKeysOpen] = useState(false);
  const [clipboardOpen, setClipboardOpen] = useState(false);
  const [clipboardText, setClipboardText] = useState('');
  const [remoteClipboard, setRemoteClipboard] = useState('');

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let disposed = false;
    let rfb: RFB | null = null;
    let retryTimer: number | undefined;
    let attempt = 0;
    let layoutObserver: ResizeObserver | null = null;

    const stopLayoutObserver = () => {
      layoutObserver?.disconnect();
      layoutObserver = null;
    };

    const scheduleReconnect = () => {
      if (disposed) return;
      const delay = Math.min(800 * 2 ** attempt, 10_000);
      attempt += 1;
      setState('closed');
      retryTimer = window.setTimeout(() => void connect(), delay);
    };

    const connect = async () => {
      if (disposed) return;
      stopLayoutObserver();
      rfbRef.current = null;
      setState('connecting');
      setNotice(null);
      let ticket: ConsoleTicket;
      try {
        ticket = await client.nodes.consoleTicket({ id: nodeId, purpose: 'vnc' });
      } catch (error) {
        if (disposed) return;
        setState('error');
        setNotice(messageOf(error));
        scheduleReconnect();
        return;
      }
      if (disposed) return;

      try {
        rfb = new RFB(container, socketUrl(ticket.wsUrl), { shared: true });
      } catch (error) {
        setState('error');
        setNotice(messageOf(error));
        scheduleReconnect();
        return;
      }

      const surface = rfb;
      rfbRef.current = surface;
      surface.background = '#111417';
      surface.focusOnClick = true;
      surface.showDotCursor = true;
      surface.viewOnly = viewOnlyRef.current;
      applyScaleMode(surface, scaleModeRef.current);
      const redrawCursor = scaleCursorWithViewport(surface);
      layoutObserver = new ResizeObserver(() => {
        window.requestAnimationFrame(() => redrawCursor());
      });
      layoutObserver.observe(container);

      surface.addEventListener('connect', () => {
        if (disposed) return;
        attempt = 0;
        setState('open');
        setNotice(null);
        surface.focus({ preventScroll: true });
      });
      surface.addEventListener('desktopname', (event) => {
        const detail = rfbDetail(event);
        if (detail.name) setDesktop(detail.name);
      });
      surface.addEventListener('clipboard', (event) => {
        const detail = rfbDetail(event);
        if (detail.text !== undefined) setRemoteClipboard(detail.text);
      });
      surface.addEventListener('credentialsrequired', () => {
        if (disposed) return;
        setNotice('The VNC server requested credentials. Set the node console password.');
      });
      surface.addEventListener('securityfailure', (event) => {
        const detail = rfbDetail(event);
        setState('error');
        setNotice(`VNC security failure: ${detail.reason ?? detail.status ?? 'unknown'}`);
      });
      surface.addEventListener('disconnect', (event) => {
        if (disposed) return;
        if (rfbRef.current === surface) rfbRef.current = null;
        stopLayoutObserver();
        if (rfbDetail(event).clean === true) setNotice('The VNC server closed the session.');
        scheduleReconnect();
      });
    };

    void connect();

    return () => {
      disposed = true;
      window.clearTimeout(retryTimer);
      stopLayoutObserver();
      if (rfb) {
        const surface = rfb;
        rfb = null;
        if (rfbRef.current === surface) rfbRef.current = null;
        try {
          surface.disconnect();
        } catch {
          // The RFB connection can already be gone.
        }
      }
    };
  }, [nodeId]);

  const connected = state === 'open';
  const canInput = connected && !viewOnly;

  function focusGuest() {
    window.requestAnimationFrame(() => rfbRef.current?.focus({ preventScroll: true }));
  }

  function changeScaleMode(mode: ScaleMode) {
    scaleModeRef.current = mode;
    setScaleMode(mode);
    if (rfbRef.current) applyScaleMode(rfbRef.current, mode);
    focusGuest();
  }

  function toggleViewOnly() {
    const next = !viewOnlyRef.current;
    viewOnlyRef.current = next;
    setViewOnly(next);
    if (rfbRef.current) rfbRef.current.viewOnly = next;
    focusGuest();
  }

  function runKeyAction(action: (surface: RFB) => void) {
    const surface = rfbRef.current;
    if (!surface || !canInput) return;
    action(surface);
    setKeysOpen(false);
    focusGuest();
  }

  function sendPastedText() {
    const surface = rfbRef.current;
    if (!surface || !canInput || clipboardText.length === 0) return;
    surface.clipboardPasteFrom(clipboardText);
    setClipboardOpen(false);
    focusGuest();
  }

  async function copyRemoteClipboard() {
    if (remoteClipboard === '' || !navigator.clipboard) return;
    await navigator.clipboard.writeText(remoteClipboard).catch(() => undefined);
  }

  return (
    <section
      className="relative flex h-full w-full flex-col"
      aria-label={`VNC console for ${label}`}
    >
      <div
        role="toolbar"
        aria-label={`VNC controls for ${label}`}
        className="flex h-[28px] shrink-0 items-center gap-1 overflow-x-auto border-b px-1.5"
        style={{ borderColor: 'var(--color-rule)', background: 'var(--color-panel)' }}
      >
        <Select
          aria-label="VNC scaling mode"
          title="VNC scaling mode"
          value={scaleMode}
          disabled={!connected}
          onChange={(event) => changeScaleMode(event.target.value as ScaleMode)}
          className="h-6 w-auto min-w-[9.5rem] shrink-0 py-0 text-[11px]"
        >
          {SCALE_MODES.map((mode) => (
            <option key={mode.value} value={mode.value}>
              {mode.label}
            </option>
          ))}
        </Select>
        <Popover open={keysOpen} onOpenChange={setKeysOpen}>
          <PopoverTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={!canInput}
                aria-label="Send keys"
                title="Send keyboard input to the guest"
              />
            }
          >
            <Keyboard size={13} aria-hidden /> Keys <ChevronDown size={11} aria-hidden />
          </PopoverTrigger>
          <PopoverContent side="top" align="start" className="max-h-[65vh] w-80 overflow-y-auto">
            <PopoverHeader>
              <PopoverTitle>Send keys</PopoverTitle>
              <PopoverDescription>Special keyboard combinations for the guest.</PopoverDescription>
            </PopoverHeader>
            <Button
              type="button"
              variant="outline"
              size="xs"
              className="justify-center"
              onClick={() =>
                runKeyAction((surface) => {
                  surface.sendCtrlAltDel();
                })
              }
            >
              Ctrl+Alt+Del
            </Button>
            <div>
              <div className="mb-1 text-[10px] text-muted-foreground">Ctrl+Alt+F1–F12</div>
              <div className="grid grid-cols-6 gap-1">
                {FUNCTION_KEYS.map(({ label, def }) => (
                  <Button
                    key={`ctrl-alt-${label}`}
                    type="button"
                    variant="outline"
                    size="xs"
                    className="justify-center px-1"
                    onClick={() =>
                      runKeyAction((surface) =>
                        sendKeyChord(surface, [KEYS.ctrl as KeyDef, KEYS.alt as KeyDef, def]),
                      )
                    }
                  >
                    {label}
                  </Button>
                ))}
              </div>
            </div>
            <div>
              <div className="mb-1 text-[10px] text-muted-foreground">Function keys</div>
              <div className="grid grid-cols-6 gap-1">
                {FUNCTION_KEYS.map(({ label, def }) => (
                  <Button
                    key={label}
                    type="button"
                    variant="outline"
                    size="xs"
                    className="justify-center px-1"
                    onClick={() => runKeyAction((surface) => surface.sendKey(def.keysym, def.code))}
                  >
                    {label}
                  </Button>
                ))}
              </div>
            </div>
            <div>
              <div className="mb-1 text-[10px] text-muted-foreground">Special keys</div>
              <div className="grid grid-cols-4 gap-1">
                {SPECIAL_KEYS.map(({ label: keyLabel, def }) => (
                  <Button
                    key={keyLabel}
                    type="button"
                    variant="outline"
                    size="xs"
                    className="justify-center px-1"
                    onClick={() => runKeyAction((surface) => surface.sendKey(def.keysym, def.code))}
                  >
                    {keyLabel}
                  </Button>
                ))}
              </div>
            </div>
          </PopoverContent>
        </Popover>
        <Popover open={clipboardOpen} onOpenChange={setClipboardOpen}>
          <PopoverTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={!connected}
                aria-label="Clipboard"
                title="Send or receive clipboard text"
              />
            }
          >
            <ClipboardText size={13} aria-hidden /> Clipboard <ChevronDown size={11} aria-hidden />
          </PopoverTrigger>
          <PopoverContent side="top" align="start" className="w-80">
            <PopoverHeader>
              <PopoverTitle>Clipboard</PopoverTitle>
              <PopoverDescription>
                Send text to the guest clipboard, then paste it inside the guest.
              </PopoverDescription>
            </PopoverHeader>
            <Textarea
              aria-label="Text to send to the guest clipboard"
              rows={3}
              value={clipboardText}
              disabled={!canInput}
              onChange={(event) => setClipboardText(event.target.value)}
              placeholder="Text to paste in the guest…"
              spellCheck={false}
            />
            <div className="flex justify-end">
              <Button
                type="button"
                size="xs"
                disabled={!canInput || clipboardText.length === 0}
                onClick={sendPastedText}
              >
                Send to guest
              </Button>
            </div>
            <div className="border-t pt-2" style={{ borderColor: 'var(--color-rule)' }}>
              <div className="mb-1 text-[10px] text-muted-foreground">Guest clipboard</div>
              {remoteClipboard ? (
                <>
                  <Textarea
                    aria-label="Text copied in the guest"
                    readOnly
                    rows={2}
                    value={remoteClipboard}
                    className="text-[11px]"
                    spellCheck={false}
                  />
                  <div className="mt-1 flex justify-end">
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => void copyRemoteClipboard()}
                    >
                      Copy
                    </Button>
                  </div>
                </>
              ) : (
                <p className="text-[11px] text-muted-foreground">
                  No text clipboard received from the guest yet.
                </p>
              )}
            </div>
          </PopoverContent>
        </Popover>
        <Button
          type="button"
          variant={viewOnly ? 'default' : 'ghost'}
          size="xs"
          disabled={!connected}
          aria-pressed={viewOnly}
          aria-label="View only"
          title={
            viewOnly
              ? 'Enable mouse and keyboard input'
              : 'View only — block mouse and keyboard input'
          }
          onClick={toggleViewOnly}
        >
          {viewOnly ? <EyeSlash size={13} aria-hidden /> : <Eye size={13} aria-hidden />} View only
        </Button>
        <div className="ml-auto flex min-w-0 items-center gap-2 pl-2">
          <span
            className="inline-block size-1.5 shrink-0 rounded-full"
            title={state === 'open' ? 'Connected' : state}
            style={{
              background:
                state === 'open'
                  ? 'var(--color-signal-up)'
                  : state === 'error'
                    ? 'var(--color-signal-down)'
                    : 'var(--color-signal-warn)',
            }}
          />
          {desktop ? (
            <span
              className="max-w-[180px] truncate text-[10px]"
              style={{ color: 'var(--color-ink-faint)' }}
              title={desktop}
            >
              {desktop}
            </span>
          ) : null}
        </div>
      </div>
      <div className="relative min-h-0 flex-1">
        <div
          ref={containerRef}
          className="h-full w-full"
          style={{ background: 'var(--color-panel-sunken)' }}
        />
        {state !== 'open' ? (
          <div
            className="pointer-events-none absolute inset-0 flex items-center justify-center"
            style={{
              background: 'color-mix(in oklab, var(--color-panel-sunken) 78%, transparent)',
            }}
            role="status"
          >
            <div className="flex items-center gap-2 text-[12px]">
              <Monitor size={14} aria-hidden style={{ color: 'var(--color-ink-faint)' }} />
              {!notice ? <Spinner size={12} /> : null}
              <span
                style={{
                  color: state === 'error' ? 'var(--color-signal-down)' : 'var(--color-ink-dim)',
                }}
              >
                {notice ?? (state === 'connecting' ? 'connecting to VNC…' : 'reconnecting…')}
              </span>
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}
