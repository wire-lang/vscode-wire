import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { shellArgs, shellEnvironment, which } from '../../src/shell.ts';

function withShell<T>(shell: string, run: () => Promise<T>): Promise<T> {
  const saved = process.env.SHELL;
  process.env.SHELL = shell;
  return run().finally(() => {
    process.env.SHELL = saved;
  });
}

function script(text: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'wire-shell-'));
  const path = join(dir, 'shell');
  writeFileSync(path, `#!/bin/sh\n${text}\n`);
  chmodSync(path, 0o755);
  return path;
}

test('the environment the shell sets up in the directory', { skip: process.platform === 'win32' }, async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wire-project-')));
  // A shell whose startup prints noise and sets a variable from its directory,
  // as a hook like mise's does.
  const shell = script('echo noise; export PROJECT_DIR="$(pwd)"; exec /bin/sh "$@"');
  const env = await withShell(shell, () => shellEnvironment(dir));
  assert.equal(env.PROJECT_DIR, dir);
  assert.equal(env.ELECTRON_RUN_AS_NODE, undefined);
  assert.ok(env.PATH);
});

test('a shell that does not answer in time', { skip: process.platform === 'win32' }, async () => {
  const shell = script('sleep 10');
  await withShell(shell, () =>
    assert.rejects(shellEnvironment(tmpdir(), 200), { message: `\`${shell}\` did not answer within 0.2 s` }),
  );
});

test('a shell that fails', { skip: process.platform === 'win32' }, async () => {
  const shell = script('echo broken config >&2; exit 3');
  await withShell(shell, () =>
    assert.rejects(shellEnvironment(tmpdir()), {
      message: `\`${shell}\` exited with status 3 without printing its environment: broken config`,
    }),
  );
});

test('which finds the first executable on the path', { skip: process.platform === 'win32' }, () => {
  const root = mkdtempSync(join(tmpdir(), 'wire-path-'));
  for (const dir of ['a', 'b', 'c']) {
    mkdirSync(join(root, dir));
  }
  writeFileSync(join(root, 'a', 'wire'), 'not executable');
  writeFileSync(join(root, 'b', 'wire'), '#!/bin/sh\n');
  chmodSync(join(root, 'b', 'wire'), 0o755);
  writeFileSync(join(root, 'c', 'wire'), '#!/bin/sh\n');
  chmodSync(join(root, 'c', 'wire'), 0o755);
  const path = ['', join(root, 'a'), join(root, 'b'), join(root, 'c')].join(delimiter);
  assert.equal(which('wire', path), join(root, 'b', 'wire'));
  assert.equal(which('wire', join(root, 'a')), undefined);
  assert.equal(which('wire', undefined), undefined);
});

test('the answer counts once printed, though the shell keeps running', { skip: process.platform === 'win32' }, async () => {
  // A login script that leaves a job running, which holds the shell open.
  const shell = script('sleep 20 & exec /bin/sh "$@"');
  const started = Date.now();
  const env = await withShell(shell, () => shellEnvironment(tmpdir(), 3000));
  assert.ok(env.PATH);
  assert.ok(Date.now() - started < 2000, `answered after ${Date.now() - started} ms`);
});

test('the command line of each kind of shell', () => {
  const script = `'"M" + JSON.stringify(process.env) + "M"'`;
  assert.deepEqual(shellArgs('fish', '/node', 'M'), ['-i', '-l', '-c', `'/node' -p ${script}`]);
  assert.deepEqual(shellArgs('tcsh', '/node', 'M'), ['-ic', `'/node' -p ${script}`]);
  assert.deepEqual(shellArgs('nu', '/node', 'M'), ['-i', '-l', '-c', `^'/node' -p ${script}`]);
  assert.deepEqual(shellArgs('pwsh', '/node', 'M'), ['-Login', '-Command', `& '/node' -p ${script}`]);
});
