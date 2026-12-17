import type { NodeFileEntry, NodeRow } from '@netlabor/contract';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  DownloadSimpleIcon as Download,
  FileIcon as File,
  FolderIcon as Folder,
  ArrowsClockwiseIcon as RefreshCw,
  FloppyDiskIcon as Save,
  TrashIcon as Trash2,
} from '@phosphor-icons/react';
import { memo, useCallback, useDeferredValue, useEffect, useRef, useState } from 'react';
import { ConfirmDialog } from '../../components/confirm-dialog.tsx';
import { Input } from '../../components/field.tsx';
import { Notice } from '../../components/notice.tsx';
import { Loading, Spinner } from '../../components/page.tsx';
import { client, orpc } from '../../lib/api.ts';
import { formatBytes } from '../../lib/bytes.ts';
import { messageOf } from '../../lib/errors.ts';
import { formatStamp } from '../../lib/format.ts';
import { triggerDownload } from '../../lib/jobs.ts';
import { queryClient } from '../../lib/query-client.ts';
import { Button } from '@netlabor/ui/components/button';
import { Textarea } from '@netlabor/ui/components/textarea';

type NoticeState = { text: string; tone: 'success' | 'error' } | null;

/** Memoized file list: selecting a file updates the list highlight only. */
const FileList = memo(function FileList({
  files,
  isPending,
  isFetching,
  error,
  directory,
  onDirectoryChange,
  onReload,
  onSelect,
  onDirectory,
  syncPath,
  syncSeq,
}: {
  files: NodeFileEntry[] | undefined;
  isPending: boolean;
  isFetching: boolean;
  error: string | null;
  directory: string;
  onDirectoryChange: (value: string) => void;
  onReload: () => void;
  onSelect: (path: string) => void;
  onDirectory: (path: string) => void;
  syncPath: string;
  syncSeq: number;
}) {
  const [selected, setSelected] = useState('');

  useEffect(() => {
    if (syncSeq > 0) setSelected(syncPath);
  }, [syncSeq, syncPath]);

  function chooseFile(path: string) {
    setSelected(path);
    onSelect(path);
  }

  function openDirectory(path: string) {
    setSelected('');
    onDirectory(path);
  }

  return (
    <>
      <div className="flex items-center gap-1.5">
        <Input
          aria-label="Directory path"
          placeholder="."
          value={directory}
          onChange={(event) => onDirectoryChange(event.target.value)}
          className="py-1 text-[11px]"
        />
        <Button
          type="button"
          aria-label="Reload files"
          title="Reload files"
          disabled={isFetching}
          onClick={onReload}
          variant="outline"
          size="xs"
        >
          {isFetching ? <Spinner size={12} /> : <RefreshCw size={12} aria-hidden />}
        </Button>
      </div>
      {isPending ? (
        <Loading label="Reading files…" />
      ) : error ? (
        <Notice tone="error">{error}</Notice>
      ) : !files || files.length === 0 ? (
        <p className="text-[11px]" style={{ color: 'var(--color-ink-faint)' }}>
          This directory is empty.
        </p>
      ) : (
        <ul
          className="max-h-40 overflow-y-auto rounded-[2px] border"
          style={{ borderColor: 'var(--color-rule)' }}
        >
          {files.map((entry) => (
            <li key={entry.path}>
              <button
                type="button"
                className="flex w-full items-center gap-1.5 px-1.5 py-1 text-left text-[11px] hover:bg-white/[0.03]"
                style={{
                  color: selected === entry.path ? 'var(--color-copper)' : 'var(--color-ink)',
                  background: selected === entry.path ? 'var(--color-panel-sunken)' : 'transparent',
                }}
                title={`${entry.path} · ${formatStamp(entry.mtime)}`}
                onClick={() => {
                  if (entry.directory) {
                    openDirectory(entry.path);
                    return;
                  }
                  chooseFile(entry.path);
                }}
              >
                {entry.directory ? (
                  <Folder size={12} aria-hidden style={{ color: 'var(--color-signal-info)' }} />
                ) : (
                  <File size={12} aria-hidden style={{ color: 'var(--color-ink-faint)' }} />
                )}
                <span className="tabular min-w-0 flex-1 truncate">{entry.path}</span>
                <span className="tabular shrink-0" style={{ color: 'var(--color-ink-faint)' }}>
                  {entry.directory ? '' : formatBytes(entry.sizeBytes)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
});

/** Memoized editor: typing or loading a file never rerenders the file list. */
const FileEditor = memo(function FileEditor({
  nodeId,
  path,
  onNotice,
  onDeleted,
}: {
  nodeId: string;
  path: string;
  onNotice: (notice: NoticeState) => void;
  onDeleted: (path: string) => void;
}) {
  const [draft, setDraft] = useState('');
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [downloading, setDownloading] = useState(false);

  const content = useQuery({
    ...orpc.nodes.files.read.queryOptions({ input: { nodeId, path } }),
    retry: false,
  });

  useEffect(() => {
    if (content.data) setDraft(content.data.content);
  }, [content.data]);

  const writeFile = useMutation({
    ...orpc.nodes.files.write.mutationOptions(),
    onSuccess: (result) => {
      onNotice({
        text: `Saved ${result.path} · ${formatBytes(result.sizeBytes)}`,
        tone: 'success',
      });
      void queryClient.invalidateQueries({ queryKey: orpc.nodes.files.read.key() });
    },
    onError: (error) => onNotice({ text: messageOf(error), tone: 'error' }),
  });

  const deleteFile = useMutation({
    ...orpc.nodes.files.delete.mutationOptions(),
    onSuccess: () => {
      onNotice({ text: `Deleted ${path}`, tone: 'success' });
      setDeleteOpen(false);
      void queryClient.invalidateQueries({ queryKey: orpc.nodes.files.list.key() });
      onDeleted(path);
    },
    onError: (error) => onNotice({ text: messageOf(error), tone: 'error' }),
  });

  async function downloadFile() {
    setDownloading(true);
    onNotice(null);
    try {
      const file = await client.nodes.files.download({ nodeId, path });
      const url = URL.createObjectURL(file);
      triggerDownload(url);
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      onNotice({ text: `Downloaded ${path}`, tone: 'success' });
    } catch (error) {
      onNotice({ text: messageOf(error), tone: 'error' });
    } finally {
      setDownloading(false);
    }
  }

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <span
          className="tabular min-w-0 truncate text-[11px]"
          style={{ color: 'var(--color-ink-dim)' }}
        >
          {path}
        </span>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            disabled={downloading}
            onClick={() => void downloadFile()}
            variant="outline"
            size="xs"
          >
            <Download size={12} aria-hidden /> {downloading ? 'Downloading…' : 'Download'}
          </Button>
          <Button
            type="button"
            disabled={deleteFile.isPending}
            onClick={() => setDeleteOpen(true)}
            variant="destructive"
            size="xs"
          >
            <Trash2 size={12} aria-hidden /> Delete
          </Button>
          <Button
            type="button"
            disabled={writeFile.isPending || content.isPending}
            onClick={() => {
              onNotice(null);
              writeFile.mutate({ nodeId, path, content: draft });
            }}
            variant="default"
            size="xs"
          >
            <Save size={12} aria-hidden /> {writeFile.isPending ? 'Saving…' : 'Save'}
          </Button>
        </div>
      </div>
      {content.isPending ? (
        <Loading label="Reading file…" />
      ) : content.isError ? (
        <Notice tone="error">{messageOf(content.error)}</Notice>
      ) : (
        <Textarea
          aria-label={`Contents of ${path}`}
          className="tabular min-h-40 resize-y font-mono text-[11px] leading-[1.55]"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          spellCheck={false}
        />
      )}
      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={`Delete ${path}?`}
        description="The file is removed from the node's working directory. Stop a started node first."
        confirmLabel="Delete file"
        pending={deleteFile.isPending}
        onConfirm={() => deleteFile.mutate({ nodeId, path })}
      />
    </div>
  );
});

/** Node working-directory browser with an in-place text editor. */
export function NodeFilesPanel({ node }: { node: NodeRow }) {
  const [directory, setDirectory] = useState('');
  const [selected, setSelected] = useState('');
  const [notice, setNotice] = useState<NoticeState>(null);
  const [sync, setSync] = useState({ path: '', seq: 0 });
  const deferredDirectory = useDeferredValue(directory);

  const files = useQuery({
    ...orpc.nodes.files.list.queryOptions({
      input: { nodeId: node.id, path: deferredDirectory },
    }),
    retry: false,
  });

  const saveConfig = useMutation({
    ...orpc.nodes.files.saveConfig.mutationOptions(),
    onSuccess: (result) => {
      setDirectory('');
      setSelected(result.path);
      setSync((current) => ({ path: result.path, seq: current.seq + 1 }));
      setNotice({
        text: `Saved running config to ${result.path} · ${formatBytes(result.sizeBytes)}`,
        tone: 'success',
      });
      void queryClient.invalidateQueries({ queryKey: orpc.nodes.files.list.key() });
      void queryClient.invalidateQueries({ queryKey: orpc.nodes.files.read.key() });
    },
    onError: (error) => setNotice({ text: messageOf(error), tone: 'error' }),
  });

  const canSaveConfig =
    node.nodeType === 'iou' ||
    node.nodeType === 'dynamips' ||
    (node.nodeType === 'qemu' && node.consoleType === 'telnet');

  const filesRef = useRef(files);
  filesRef.current = files;
  const activeSelection = useCallback((path: string) => setSelected(path), []);
  const openDirectory = useCallback((path: string) => {
    setDirectory(path);
    setSelected('');
  }, []);
  const reloadFiles = useCallback(() => void filesRef.current.refetch(), []);
  const deletedSelection = useCallback((path: string) => {
    setSelected((current) => (current === path ? '' : current));
    setSync((current) => ({ path: '', seq: current.seq + 1 }));
  }, []);

  return (
    <div className="flex flex-col gap-2">
      {notice ? <Notice tone={notice.tone}>{notice.text}</Notice> : null}
      <FileList
        files={files.data}
        isPending={files.isPending}
        isFetching={files.isFetching}
        error={files.isError ? messageOf(files.error) : null}
        directory={directory}
        onDirectoryChange={setDirectory}
        onReload={reloadFiles}
        onSelect={activeSelection}
        onDirectory={openDirectory}
        syncPath={sync.path}
        syncSeq={sync.seq}
      />
      {canSaveConfig ? (
        <Button
          type="button"
          title={
            node.status === 'started'
              ? 'Read show running-config and save it to node files'
              : 'Start the node before saving its running config'
          }
          disabled={node.status !== 'started' || saveConfig.isPending}
          onClick={() => {
            setNotice(null);
            saveConfig.mutate({ nodeId: node.id });
          }}
          variant="outline"
          size="xs"
          className="shrink-0 self-start"
        >
          <Save size={12} aria-hidden /> {saveConfig.isPending ? 'Saving…' : 'Save running config'}
        </Button>
      ) : null}
      {selected !== '' ? (
        <FileEditor
          key={`${node.id}:${selected}`}
          nodeId={node.id}
          path={selected}
          onNotice={setNotice}
          onDeleted={deletedSelection}
        />
      ) : null}
    </div>
  );
}
