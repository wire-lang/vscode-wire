// Downloads `wire` from the latest release into a storage directory, one
// directory per release: `wire-<version>/wire-<target>/wire`.

import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { accessSync, chmodSync, constants, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:https';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { archiveName, binaryPath, newest, parseSums, releaseDir, REPOSITORY } from './release.ts';

/** How long another window's unpacking directory is left alone. */
const PARTIAL_LIFETIME_MS = 60 * 60 * 1000;
const PARTIAL = '.partial-';
const MAX_REDIRECTS = 5;
const REQUEST_TIMEOUT_MS = 60 * 1000;

export interface Reporter {
  /** Says what the download is doing now. */
  step(message: string): void;
}

/** An HTTP response, read whole. */
export interface Reply {
  status: number;
  statusText: string;
  location?: string;
  body: Buffer;
}

/** Sends a GET request without following redirects. Tests pass their own. */
export type Get = (url: string) => Promise<Reply>;

export interface Options {
  storage: string;
  target: string;
  reporter: Reporter;
  get?: Get;
}

/** The result of `ensureLatest`: the `wire` to run, and the error that kept
 * it from being the latest release's, if one did. */
export interface Downloaded {
  binary: string;
  error?: Error;
}

/**
 * Returns the latest release's `wire` for the target, downloading it if it is
 * not in storage yet, and deletes every other download. If the lookup or the
 * download fails, returns the newest `wire` downloaded before, with the error,
 * or throws when there is none.
 */
export async function ensureLatest(options: Options): Promise<Downloaded> {
  try {
    return { binary: await latest(options) };
  } catch (error) {
    const previous = downloaded(options.storage, options.target);
    if (previous) {
      return { binary: previous, error: asError(error) };
    }
    throw error;
  }
}

async function latest({ storage, target, reporter, get = httpsGet }: Options): Promise<string> {
  reporter.step('Looking up the latest release of `wire`');
  const tag = await latestTag(get);
  const dir = join(storage, releaseDir(tag));
  const binary = binaryPath(dir, target);

  if (!isFile(binary)) {
    reporter.step(`Downloading \`wire\` ${tag}`);
    const base = `https://github.com/${REPOSITORY}/releases/download/${tag}`;
    const name = archiveName(target);
    const [archive, sums] = await Promise.all([
      fetchBytes(get, `${base}/${name}`, `downloading ${base}/${name}`),
      fetchBytes(get, `${base}/SHA256SUMS`, `downloading ${base}/SHA256SUMS`),
    ]);

    const expected = parseSums(sums.toString('utf8')).get(name);
    if (!expected) {
      throw new Error(`the \`SHA256SUMS\` of release ${tag} of \`wire\` lists no \`${name}\``);
    }
    const actual = createHash('sha256').update(archive).digest('hex');
    if (actual !== expected) {
      throw new Error(`the SHA-256 sum of \`${name}\` of release ${tag} is ${actual}, but its \`SHA256SUMS\` lists ${expected}`);
    }

    await unpack(archive, dir, binary);
  }

  removeAllBut(storage, releaseDir(tag));
  return binary;
}

/** Reads the tag of the latest release from where `releases/latest`
 * redirects, `.../releases/tag/v1.2.3`. Unlike GitHub's API, that has no
 * rate limit. */
async function latestTag(get: Get): Promise<string> {
  const what = 'looking up the latest release of `wire`';
  const url = `https://github.com/${REPOSITORY}/releases/latest`;
  const reply = await send(get, url, what);
  const match = /\/releases\/tag\/([^/?#]+)$/.exec(reply.location ?? '');
  if (reply.status < 300 || reply.status >= 400 || !match) {
    throw new Error(`${what}: ${url} did not redirect to a release`);
  }
  return decodeURIComponent(match[1]);
}

/** Downloads `url`, following redirects. */
async function fetchBytes(get: Get, url: string, what: string): Promise<Buffer> {
  let current = url;
  for (let redirects = 0; ; redirects++) {
    const reply = await send(get, current, what);
    if (reply.status >= 300 && reply.status < 400 && reply.location) {
      if (redirects === MAX_REDIRECTS) {
        throw new Error(`${what}: too many redirects`);
      }
      current = new URL(reply.location, current).toString();
      continue;
    }
    if (reply.status < 200 || reply.status >= 300) {
      throw new Error(`${what}: HTTP ${reply.status} ${reply.statusText}`.trimEnd());
    }
    return reply.body;
  }
}

async function send(get: Get, url: string, what: string): Promise<Reply> {
  try {
    return await get(url);
  } catch (error) {
    throw new Error(`${what}: ${asError(error).message}`);
  }
}

/** GET with Node's `https`, which VS Code routes through its proxy settings. */
export function httpsGet(url: string): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(url, { headers: { 'User-Agent': 'vscode-wire' }, timeout: REQUEST_TIMEOUT_MS }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () =>
        resolve({
          status: res.statusCode ?? 0,
          statusText: res.statusMessage ?? '',
          location: res.headers.location,
          body: Buffer.concat(chunks),
        }),
      );
    });
    req.on('timeout', () => req.destroy(new Error(`no answer within ${REQUEST_TIMEOUT_MS / 1000} s`)));
    req.on('error', reject);
    req.end();
  });
}

/** Unpacks a `.tar.gz` into `dir`. It unpacks into a directory of its own
 * first and renames that into place, so neither a failure nor another window
 * unpacking the same release leaves `dir` half written. */
async function unpack(archive: Buffer, dir: string, binary: string): Promise<void> {
  const partial = `${dir}${PARTIAL}${process.pid}-${randomBytes(4).toString('hex')}`;
  mkdirSync(partial, { recursive: true });
  try {
    const file = join(partial, 'archive.tar.gz');
    writeFileSync(file, archive);
    try {
      await promisify(execFile)('tar', ['-xzf', file, '-C', partial]);
    } catch (error) {
      throw new Error(`unpacking the archive with \`tar\`: ${asError(error).message}`);
    }
    remove(file);
    chmodSync(join(partial, binary.slice(dir.length + 1)), 0o755);
    if (!isFile(binary)) {
      remove(dir);
      renameSync(partial, dir);
    }
  } finally {
    remove(partial);
  }
}

/** Returns the `wire` for `target` of the newest release downloaded before. */
export function downloaded(storage: string, target: string): string | undefined {
  const names = list(storage).filter((name) => isFile(binaryPath(join(storage, name), target)));
  const dir = newest(names);
  return dir === undefined ? undefined : binaryPath(join(storage, dir), target);
}

/** Deletes every download but `keep`. Leaves another window's unpacking
 * directory alone until it is an hour old. */
function removeAllBut(storage: string, keep: string): void {
  for (const name of list(storage)) {
    const path = join(storage, name);
    if (name === keep || (name.includes(PARTIAL) && age(path) < PARTIAL_LIFETIME_MS)) {
      continue;
    }
    remove(path);
  }
}

function age(path: string): number {
  try {
    return Date.now() - statSync(path).mtimeMs;
  } catch {
    return Infinity;
  }
}

function list(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function remove(path: string): void {
  rmSync(path, { recursive: true, force: true });
}

export function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export function isExecutable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return isFile(path);
  } catch {
    return false;
  }
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
