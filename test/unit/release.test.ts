import assert from 'node:assert/strict';
import { test } from 'node:test';
import { archiveName, binaryPath, newest, parseSums, releaseDir, target } from '../../src/release.ts';

test('targets of supported platforms', () => {
  assert.equal(target('darwin', 'arm64'), 'aarch64-apple-darwin');
  assert.equal(target('darwin', 'x64'), 'x86_64-apple-darwin');
  assert.equal(target('linux', 'arm64'), 'aarch64-unknown-linux-musl');
  assert.equal(target('linux', 'x64'), 'x86_64-unknown-linux-musl');
});

test('an unsupported platform is named, with the targets', () => {
  assert.throws(() => target('win32', 'x64'), {
    message:
      '`wire` has no release for Windows on x86-64. Releases are built for aarch64-apple-darwin, ' +
      'x86_64-apple-darwin, aarch64-unknown-linux-musl, x86_64-unknown-linux-musl. ' +
      "Put a `wire` on your login shell's `PATH`, or set `wire.server.path`.",
  });
  assert.throws(() => target('linux', 'ia32'), /no release for Linux on 32-bit x86/);
});

test('paths of a release', () => {
  const dir = releaseDir('v0.2.0');
  assert.equal(dir, 'wire-0.2.0');
  assert.equal(binaryPath(dir, 'x86_64-unknown-linux-musl'), 'wire-0.2.0/wire-x86_64-unknown-linux-musl/wire');
  assert.equal(archiveName('aarch64-apple-darwin'), 'wire-aarch64-apple-darwin.tar.gz');
});

test('newest compares versions by number', () => {
  assert.equal(newest(['wire-0.9.0', 'wire-0.10.0', 'wire-0.2.1']), 'wire-0.10.0');
});

test('newest ignores other entries', () => {
  assert.equal(newest(['wire-0.3.0.partial', 'wire-0.2.0', 'notes', 'wire-']), 'wire-0.2.0');
  assert.equal(newest([]), undefined);
});

test('sums as sha256sum prints them', () => {
  const a = 'a'.repeat(64);
  const b = 'B'.repeat(64);
  const sums = parseSums(`${a}  wire-x86_64-unknown-linux-musl.tar.gz\n${b} *wire-aarch64-apple-darwin.tar.gz\nnoise\n`);
  assert.equal(sums.get('wire-x86_64-unknown-linux-musl.tar.gz'), a);
  assert.equal(sums.get('wire-aarch64-apple-darwin.tar.gz'), 'b'.repeat(64));
  assert.equal(sums.size, 2);
});
