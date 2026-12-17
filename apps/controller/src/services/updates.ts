/** Controller self-update through GitHub release channels. */

import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { access, chmod, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { AppError, type UpdateChannel, type UpdateStatus } from '@netlabor/contract';
import type { AppDeps } from '../implementer.ts';
import { getSettings } from './rbac.ts';

const REPO = 'nemvince/netlabor';
const API = `https://api.github.com/repos/${REPO}`;
const NIGHTLY_TAG = 'nightly';
const HEADERS = {
  accept: 'application/vnd.github+json',
  'user-agent': 'netlabor-controller',
};

const PLATFORMS: Record<string, string> = { x64: 'x64', arm64: 'arm64' };

interface ReleaseAsset {
  name: string;
  browser_download_url: string;
}

export interface Release {
  tag_name: string;
  published_at: string | null;
  assets: ReleaseAsset[];
}

export interface CheckResult {
  status: UpdateStatus;
  release: Release | null;
}

/** Numeric semver comparison; a non-semver current version counts as older. */
export function newerVersion(latest: string, current: string): boolean {
  const parse = (value: string) => /^v?(\d+)\.(\d+)\.(\d+)/.exec(value)?.slice(1, 4).map(Number);
  const next = parse(latest);
  const now = parse(current);
  if (!next) return false;
  if (!now) return true;
  for (let index = 0; index < 3; index += 1) {
    const a = next[index] ?? 0;
    const b = now[index] ?? 0;
    if (a !== b) return a > b;
  }
  return false;
}

export function parseChecksums(text: string): Map<string, string> {
  const sums = new Map<string, string>();
  for (const line of text.split('\n')) {
    const match = /^([0-9a-f]{64})\s+\*?(.+)$/.exec(line.trim());
    if (match?.[1] && match[2]) sums.set(match[2], match[1]);
  }
  return sums;
}

async function github<T>(endpoint: string): Promise<T | null> {
  let response: Response;
  try {
    response = await fetch(`${API}${endpoint}`, {
      headers: HEADERS,
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    throw new AppError('INTERNAL', 'could not reach GitHub', { details: String(error) });
  }
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new AppError('INTERNAL', `GitHub returned ${response.status}`, {
      details: (await response.text()).slice(0, 500),
    });
  }
  return (await response.json()) as T;
}

export async function checkUpdate(deps: AppDeps): Promise<CheckResult> {
  const settings = await getSettings(deps.db);
  const channel: UpdateChannel = settings['update.channel'] === 'nightly' ? 'nightly' : 'stable';
  const currentVersion = deps.config.version;
  const blocked = (reason: string): CheckResult => ({
    status: {
      channel,
      currentVersion,
      latestVersion: null,
      available: false,
      installable: false,
      reason,
      publishedAt: null,
    },
    release: null,
  });

  if (currentVersion === 'development') {
    return blocked('This controller runs from source; install a release build to use updates.');
  }
  if (!PLATFORMS[process.arch]) {
    return blocked(`Updates are not published for ${process.arch}.`);
  }

  const release = await github<Release>(
    channel === 'nightly' ? `/releases/tags/${NIGHTLY_TAG}` : '/releases/latest',
  );
  if (!release) {
    return {
      status: {
        channel,
        currentVersion,
        latestVersion: null,
        available: false,
        installable: true,
        reason: null,
        publishedAt: null,
      },
      release: null,
    };
  }

  let latestVersion = release.tag_name.replace(/^v/, '');
  if (channel === 'nightly') {
    const ref = await github<{ object: { sha: string } }>(`/git/ref/tags/${NIGHTLY_TAG}`);
    if (ref) latestVersion = ref.object.sha.slice(0, 7);
  }

  const available =
    channel === 'nightly'
      ? currentVersion !== latestVersion
      : newerVersion(latestVersion, currentVersion);

  return {
    status: {
      channel,
      currentVersion,
      latestVersion,
      available,
      installable: true,
      reason: null,
      publishedAt: release.published_at,
    },
    release,
  };
}

/** Agent release assets for the currently selected update channel. */
export async function agentRelease(deps: AppDeps): Promise<{
  version: string;
  assets: Record<'x64' | 'arm64', { url: string; sha256: string }>;
}> {
  const settings = await getSettings(deps.db);
  const channel: UpdateChannel = settings['update.channel'] === 'nightly' ? 'nightly' : 'stable';
  const release = await github<Release>(
    channel === 'nightly' ? `/releases/tags/${NIGHTLY_TAG}` : '/releases/latest',
  );
  if (!release) throw new AppError('BAD_REQUEST', 'no agent release is published');
  const assetUrl = new Map(release.assets.map((asset) => [asset.name, asset.browser_download_url]));
  const sumsUrl = assetUrl.get('SHA256SUMS');
  if (!sumsUrl) throw new AppError('INTERNAL', `release ${release.tag_name} has no SHA256SUMS`);
  const sums = parseChecksums(new TextDecoder().decode(await download(sumsUrl)));
  const pick = (arch: 'x64' | 'arm64') => {
    const name = `netlabor-agent-linux-${arch}`;
    const url = assetUrl.get(name);
    const sha256 = sums.get(name);
    if (!url || !sha256) {
      throw new AppError('INTERNAL', `release ${release.tag_name} has no ${name}`);
    }
    return { url, sha256 };
  };
  return {
    version: release.tag_name.replace(/^v/, ''),
    assets: { x64: pick('x64'), arm64: pick('arm64') },
  };
}

async function download(url: string): Promise<Uint8Array> {
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { 'user-agent': HEADERS['user-agent'] },
      signal: AbortSignal.timeout(300_000),
    });
  } catch (error) {
    throw new AppError('INTERNAL', 'could not download the update', { details: String(error) });
  }
  if (!response.ok) {
    throw new AppError('INTERNAL', `update download returned ${response.status}`);
  }
  return new Uint8Array(await response.arrayBuffer());
}

function sha256(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

async function writable(directory: string): Promise<void> {
  try {
    await access(directory, constants.W_OK);
  } catch {
    throw new AppError(
      'INTERNAL',
      `${directory} is not writable; re-run the installer to enable controller updates`,
    );
  }
}

/** Download, verify, and install the available release, then restart. */
export async function applyUpdate(deps: AppDeps): Promise<UpdateStatus> {
  const { status, release } = await checkUpdate(deps);
  if (!status.installable) {
    throw new AppError('BAD_REQUEST', status.reason ?? 'updates are unavailable');
  }
  if (!release || !status.available) {
    throw new AppError('BAD_REQUEST', 'the controller is already up to date');
  }

  const platform = PLATFORMS[process.arch];
  if (!platform) {
    throw new AppError('INTERNAL', `updates are not published for ${process.arch}`);
  }
  const binaryName = `netlabor-controller-linux-${platform}`;
  const sumsName = 'SHA256SUMS';
  const assets = new Map(release.assets.map((asset) => [asset.name, asset.browser_download_url]));
  for (const name of [binaryName, sumsName]) {
    if (!assets.has(name)) {
      throw new AppError('INTERNAL', `release ${release.tag_name} has no ${name}`);
    }
  }

  const [binary, sums] = await Promise.all([
    download(assets.get(binaryName)!),
    download(assets.get(sumsName)!),
  ]);
  const expected = parseChecksums(new TextDecoder().decode(sums));
  if (expected.get(binaryName) !== sha256(binary)) {
    throw new AppError('INTERNAL', 'the downloaded update does not match SHA256SUMS');
  }

  const execPath = process.execPath;
  await writable(path.dirname(execPath));

  const binaryNext = `${execPath}.new`;
  await rm(binaryNext, { force: true });
  await writeFile(binaryNext, binary, { mode: 0o755 });
  await chmod(binaryNext, 0o755);

  try {
    await rename(binaryNext, execPath);
  } catch (error) {
    throw new AppError('INTERNAL', 'could not install the update', { details: String(error) });
  }

  // The reply goes out first; systemd restarts the controller from the new binary.
  setTimeout(() => process.kill(process.pid, 'SIGTERM'), 1000);
  return {
    ...status,
    currentVersion: status.latestVersion ?? status.currentVersion,
    available: false,
  };
}
