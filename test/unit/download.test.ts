import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { downloaded, ensureLatest, type Get, type Reply } from '../../src/download.ts';

const TARGET = 'x86_64-unknown-linux-musl';
const ARCHIVE = `wire-${TARGET}.tar.gz`;

/** A release archive whose `wire` is a script that prints `text`. */
function archive(text: string): Buffer {
  const dir = mkdtempSync(join(tmpdir(), 'wire-archive-'));
  mkdirSync(join(dir, `wire-${TARGET}`));
  writeFileSync(join(dir, `wire-${TARGET}`, 'wire'), `#!/bin/sh\necho ${text}\n`);
  execFileSync('tar', ['-czf', join(dir, ARCHIVE), '-C', dir, `wire-${TARGET}`]);
  return readFileSync(join(dir, ARCHIVE));
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** A GitHub whose latest release is `tag`, holding `files`, and the URLs it
 * was asked for. Downloads redirect to a CDN, as GitHub's do. */
function github(tag: string | Error, files: Record<string, Buffer | string>): { get: Get; asked: string[] } {
  const asked: string[] = [];
  const reply = (status: number, statusText: string, body: Buffer | string = '', location?: string): Reply => ({
    status,
    statusText,
    location,
    body: Buffer.from(body),
  });
  const get: Get = async (url) => {
    asked.push(url);
    if (url === 'https://github.com/wire-lang/wire/releases/latest') {
      if (tag instanceof Error) {
        throw tag;
      }
      return reply(302, 'Found', '', `https://github.com/wire-lang/wire/releases/tag/${tag}`);
    }
    const prefix = `https://github.com/wire-lang/wire/releases/download/${tag}/`;
    if (url.startsWith(prefix)) {
      return reply(302, 'Found', '', `https://cdn.example/${url.slice(prefix.length)}`);
    }
    const file = url.startsWith('https://cdn.example/') ? files[url.slice('https://cdn.example/'.length)] : undefined;
    return file === undefined ? reply(404, 'Not Found') : reply(200, 'OK', file);
  };
  return { get, asked };
}

function release(tag: string, text = tag) {
  const bytes = archive(text);
  return github(tag, { [ARCHIVE]: bytes, SHA256SUMS: `${sha256(bytes)}  ${ARCHIVE}\n` });
}

const reporter = { step: () => undefined };

test('downloads the latest release and runs its wire', async () => {
  const storage = mkdtempSync(join(tmpdir(), 'wire-storage-'));
  const { get } = release('v0.6.0', 'hello');
  const result = await ensureLatest({ storage, target: TARGET, reporter, get });
  assert.equal(result.binary, join(storage, 'wire-0.6.0', `wire-${TARGET}`, 'wire'));
  assert.equal(result.error, undefined);
  assert.equal(execFileSync(result.binary, { encoding: 'utf8' }), 'hello\n');
  assert.deepEqual(readdirSync(storage), ['wire-0.6.0']);
});

test('a release already downloaded is not downloaded again', async () => {
  const storage = mkdtempSync(join(tmpdir(), 'wire-storage-'));
  await ensureLatest({ storage, target: TARGET, reporter, get: release('v0.6.0').get });
  const { get, asked } = release('v0.6.0');
  await ensureLatest({ storage, target: TARGET, reporter, get });
  assert.deepEqual(asked, ['https://github.com/wire-lang/wire/releases/latest']);
});

test('a newer release replaces the downloaded one', async () => {
  const storage = mkdtempSync(join(tmpdir(), 'wire-storage-'));
  await ensureLatest({ storage, target: TARGET, reporter, get: release('v0.6.0').get });
  const result = await ensureLatest({ storage, target: TARGET, reporter, get: release('v0.7.0', 'newer').get });
  assert.equal(execFileSync(result.binary, { encoding: 'utf8' }), 'newer\n');
  assert.deepEqual(readdirSync(storage), ['wire-0.7.0']);
});

test('a failed lookup falls back to the downloaded wire', async () => {
  const storage = mkdtempSync(join(tmpdir(), 'wire-storage-'));
  const first = await ensureLatest({ storage, target: TARGET, reporter, get: release('v0.6.0').get });
  const offline = github(new Error('getaddrinfo ENOTFOUND github.com'), {});
  const result = await ensureLatest({ storage, target: TARGET, reporter, get: offline.get });
  assert.equal(result.binary, first.binary);
  assert.equal(result.error?.message, 'looking up the latest release of `wire`: getaddrinfo ENOTFOUND github.com');
});

test('a sum that differs is an error and keeps the downloaded wire', async () => {
  const storage = mkdtempSync(join(tmpdir(), 'wire-storage-'));
  const first = await ensureLatest({ storage, target: TARGET, reporter, get: release('v0.6.0').get });
  const { get } = github('v0.7.0', { [ARCHIVE]: archive('evil'), SHA256SUMS: `${'0'.repeat(64)}  ${ARCHIVE}\n` });
  const result = await ensureLatest({ storage, target: TARGET, reporter, get });
  assert.equal(result.binary, first.binary);
  assert.match(result.error?.message ?? '', /^the SHA-256 sum of `wire-x86_64-unknown-linux-musl\.tar\.gz` of release v0\.7\.0 is [0-9a-f]{64}, but its `SHA256SUMS` lists 0{64}$/);
  assert.deepEqual(readdirSync(storage), ['wire-0.6.0']);
});

test('with nothing downloaded, a failure is thrown', async () => {
  const storage = mkdtempSync(join(tmpdir(), 'wire-storage-'));
  const { get } = github('v0.7.0', {});
  await assert.rejects(ensureLatest({ storage, target: TARGET, reporter, get }), {
    message: `downloading https://github.com/wire-lang/wire/releases/download/v0.7.0/${ARCHIVE}: HTTP 404 Not Found`,
  });
  assert.equal(existsSync(join(storage, 'wire-0.7.0')), false);
});

test('sums that leave out the archive are an error', async () => {
  const storage = mkdtempSync(join(tmpdir(), 'wire-storage-'));
  const { get } = github('v0.7.0', { [ARCHIVE]: archive('x'), SHA256SUMS: '' });
  await assert.rejects(ensureLatest({ storage, target: TARGET, reporter, get }), {
    message: `the \`SHA256SUMS\` of release v0.7.0 of \`wire\` lists no \`${ARCHIVE}\``,
  });
});

test('downloaded finds the newest release of the target', async () => {
  const storage = mkdtempSync(join(tmpdir(), 'wire-storage-'));
  for (const version of ['0.9.0', '0.10.0']) {
    mkdirSync(join(storage, `wire-${version}`, `wire-${TARGET}`), { recursive: true });
    writeFileSync(join(storage, `wire-${version}`, `wire-${TARGET}`, 'wire'), '');
  }
  mkdirSync(join(storage, 'wire-0.11.0'));
  assert.equal(downloaded(storage, TARGET), join(storage, 'wire-0.10.0', `wire-${TARGET}`, 'wire'));
  assert.equal(downloaded(join(storage, 'missing'), TARGET), undefined);
});

test('two windows downloading at once both get a whole wire', async () => {
  for (let run = 0; run < 5; run++) {
    const storage = mkdtempSync(join(tmpdir(), 'wire-storage-'));
    const { get } = release('v0.6.0', 'both');
    const results = await Promise.all([
      ensureLatest({ storage, target: TARGET, reporter, get }),
      ensureLatest({ storage, target: TARGET, reporter, get }),
    ]);
    for (const result of results) {
      assert.equal(result.error, undefined);
      assert.equal(execFileSync(result.binary, { encoding: 'utf8' }), 'both\n');
    }
    assert.deepEqual(readdirSync(storage), ['wire-0.6.0']);
  }
});

test('a lookup that does not redirect to a release is an error', async () => {
  const storage = mkdtempSync(join(tmpdir(), 'wire-storage-'));
  const get: Get = async () => ({ status: 200, statusText: 'OK', body: Buffer.from('') });
  await assert.rejects(ensureLatest({ storage, target: TARGET, reporter, get }), {
    message: 'looking up the latest release of `wire`: https://github.com/wire-lang/wire/releases/latest did not redirect to a release',
  });
});
