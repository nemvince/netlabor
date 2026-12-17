import { KeyboardIcon as Keyboard } from '@phosphor-icons/react';
import { Dialog } from '../../components/dialog.tsx';

const GROUPS: { title: string; shortcuts: { keys: string[]; label: string }[] }[] = [
  {
    title: 'Canvas',
    shortcuts: [
      { keys: ['L'], label: 'Toggle connect mode' },
      { keys: ['P'], label: 'Show or hide the device palette' },
      { keys: ['Delete'], label: 'Delete the selected nodes, links, or drawings' },
      { keys: ['Backspace'], label: 'Delete the selection' },
      { keys: ['Esc'], label: 'Cancel connect mode or close menus' },
    ],
  },
  {
    title: 'Editing',
    shortcuts: [
      { keys: ['Ctrl', 'C'], label: 'Copy selected nodes' },
      { keys: ['Ctrl', 'V'], label: 'Paste copied nodes' },
      { keys: ['Ctrl', 'Z'], label: 'Undo' },
      { keys: ['Ctrl', 'Shift', 'Z'], label: 'Redo' },
    ],
  },
  {
    title: 'Help',
    shortcuts: [{ keys: ['?'], label: 'Open this keyboard shortcut sheet' }],
  },
];

function Key({ children }: { children: string }) {
  return (
    <kbd
      className="inline-flex min-w-5 items-center justify-center rounded-[3px] border px-1.5 py-0.5 font-mono text-[10px]"
      style={{
        borderColor: 'var(--color-rule-strong)',
        background: 'var(--color-panel-sunken)',
        color: 'var(--color-ink-dim)',
      }}
    >
      {children}
    </kbd>
  );
}

/** Cheat sheet for the workspace shortcuts handled by the canvas and page. */
export function KeyboardShortcutsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Keyboard shortcuts"
      description="On macOS use Cmd instead of Ctrl."
      width={460}
    >
      <div className="flex flex-col gap-4">
        <p
          className="flex items-center gap-1.5 text-[11px]"
          style={{ color: 'var(--color-ink-faint)' }}
        >
          <Keyboard size={13} aria-hidden /> Shortcuts are ignored while typing in a field.
        </p>
        {GROUPS.map((group) => (
          <section key={group.title} aria-label={group.title}>
            <div className="nb-rule-label mb-1.5">{group.title}</div>
            <div className="flex flex-col gap-1.5">
              {group.shortcuts.map((shortcut) => (
                <div
                  key={`${group.title}:${shortcut.label}:${shortcut.keys.join('+')}`}
                  className="flex items-center justify-between gap-3 text-[12px]"
                >
                  <span style={{ color: 'var(--color-ink-dim)' }}>{shortcut.label}</span>
                  <span className="flex shrink-0 items-center gap-1">
                    {shortcut.keys.map((key) => (
                      <Key key={key}>{key}</Key>
                    ))}
                  </span>
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>
    </Dialog>
  );
}
