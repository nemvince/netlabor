/** Running-config capture and extraction for console-driven devices. */

import { AppError, type NodeRow } from '@netlabor/contract';

type ConfigNode = Pick<NodeRow, 'nodeType' | 'consoleType'>;

/** File name used for the captured config on each supported node type. */
export function runningConfigTarget(node: ConfigNode): string {
  if (node.consoleType !== 'telnet') {
    throw new AppError('BAD_REQUEST', 'saving a running config needs a telnet or serial console');
  }
  if (node.nodeType === 'iou') return 'startup-config.cfg';
  if (node.nodeType === 'dynamips') return 'startup-config';
  if (node.nodeType === 'qemu') return 'running-config.txt';
  throw new AppError(
    'BAD_REQUEST',
    'saving a running config is supported on IOU, Dynamips, and serial QEMU nodes',
  );
}

/** Clean console noise and return the IOS `show running-config` body. */
export function extractRunningConfig(transcript: string): string {
  let text = transcript.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  text = text.replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, '');
  text = text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
  let cleaned = '';
  for (const char of text) {
    if (char === '\x08') cleaned = cleaned.slice(0, -1);
    else if (char !== '\x07') cleaned += char;
  }
  const lines = cleaned.split('\n').map((line) => line.replace(/[ \t]+$/, ''));
  const isHeader = (line: string): boolean =>
    /^(Building configuration\.\.\.|Current configuration\s*:)/i.test(line.trim());
  let start = lines.findIndex(isHeader);
  if (start === -1) {
    throw new AppError('BAD_REQUEST', 'the device did not return an IOS running configuration');
  }
  while (start < lines.length && (isHeader(lines[start] ?? '') || (lines[start] ?? '').trim() === '')) {
    start++;
  }
  let end = -1;
  for (let index = lines.length - 1; index >= start; index--) {
    if ((lines[index] ?? '').trim() === 'end') {
      end = index;
      break;
    }
  }
  if (end === -1) {
    let last = lines.length - 1;
    while (last >= start) {
      const trimmed = (lines[last] ?? '').trim();
      if (
        trimmed === '' ||
        /^[\w.-]+[#>]\s*$/.test(trimmed) ||
        /^--More--/i.test(trimmed)
      ) {
        last--;
        continue;
      }
      break;
    }
    end = last;
  }
  const body = lines.slice(start, end + 1);
  while (body.length > 0 && (body[0] ?? '').trim() === '') body.shift();
  while (body.length > 0 && (body[body.length - 1] ?? '').trim() === '') body.pop();
  if (body.length === 0) {
    throw new AppError('BAD_REQUEST', 'the running configuration was empty');
  }
  return `${body.join('\n')}\n`;
}
