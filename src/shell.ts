// The environment the user's login shell sets up in a directory, so that a
// `wire` that mise or another shell hook pins for a project is found.

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { userInfo } from 'node:os';
import { basename, delimiter, join } from 'node:path';
import { isExecutable } from './download.ts';

export const SHELL_TIMEOUT_MS = 5000;

/** Variables this lookup sets to run Node, removed from the result. */
const OWN_VARIABLES = ['ELECTRON_RUN_AS_NODE', 'ELECTRON_NO_ATTACH_CONSOLE'];

export type Environment = Record<string, string>;

/**
 * Starts `$SHELL` as an interactive login shell in `cwd`, has it print its
 * environment, and returns that. Rejects if the shell fails or has not
 * answered within `timeout` milliseconds.
 */
export function shellEnvironment(cwd: string, timeout = SHELL_TIMEOUT_MS): Promise<Environment> {
  const shell = process.env.SHELL || userInfo().shell || '/bin/sh';
  const mark = randomBytes(8).toString('hex');
  const args = shellArgs(basename(shell).replace(/\.exe$/, ''), process.execPath, mark);

  return new Promise((resolve, reject) => {
    const child = spawn(shell, args, {
      cwd,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ELECTRON_NO_ATTACH_CONSOLE: '1' },
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let settled = false;

    const settle = (outcome: () => void) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        outcome();
      }
    };
    // The answer is in once the second mark is printed. Whatever the shell
    // started in the background may keep running, so the pipes are let go.
    const read = (): boolean => {
      const parts = Buffer.concat(stdout).toString('utf8').split(mark);
      if (parts.length < 3) {
        return false;
      }
      settle(() => {
        try {
          const env = JSON.parse(parts[1]) as Environment;
          for (const name of OWN_VARIABLES) {
            delete env[name];
          }
          resolve(env);
        } catch (error) {
          reject(new Error(`reading the environment \`${shell}\` printed: ${(error as Error).message}`));
        }
      });
      child.stdout.destroy();
      child.stderr.destroy();
      child.unref();
      return true;
    };

    child.stdout.on('data', (chunk: Buffer) => {
      stdout.push(chunk);
      read();
    });
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));

    const timer = setTimeout(() => {
      settle(() => reject(new Error(`\`${shell}\` did not answer within ${timeout / 1000} s`)));
      kill(child.pid);
    }, timeout);

    child.on('error', (error) => settle(() => reject(new Error(`starting \`${shell}\`: ${error.message}`))));
    child.on('close', (code, signal) => {
      if (settled || read()) {
        return;
      }
      const status = signal ? `was killed by ${signal}` : `exited with status ${code}`;
      const errors = Buffer.concat(stderr).toString('utf8').trim();
      settle(() => reject(new Error(`\`${shell}\` ${status} without printing its environment${errors ? `: ${errors}` : ''}`)));
    });
  });
}

/** The arguments that make a shell run `node` as Node and print the
 * environment as JSON between two marks, past whatever its startup prints.
 * VS Code reads the shell environment the same way. */
export function shellArgs(name: string, node: string, mark: string): string[] {
  const script = `'"${mark}" + JSON.stringify(process.env) + "${mark}"'`;
  switch (name) {
    case 'pwsh':
    case 'powershell':
      return ['-Login', '-Command', `& '${node}' -p ${script}`];
    case 'nu':
      return ['-i', '-l', '-c', `^'${node}' -p ${script}`];
    case 'csh':
    case 'tcsh':
      return ['-ic', `'${node}' -p ${script}`];
    default:
      return ['-i', '-l', '-c', `'${node}' -p ${script}`];
  }
}

/** Returns the first executable named `name` in the directories of `path`. */
export function which(name: string, path: string | undefined): string | undefined {
  const names = process.platform === 'win32' ? [`${name}.exe`, name] : [name];
  for (const dir of (path ?? '').split(delimiter)) {
    if (dir === '') {
      continue;
    }
    for (const file of names) {
      const candidate = join(dir, file);
      if (isExecutable(candidate)) {
        return candidate;
      }
    }
  }
  return undefined;
}

/** Kills the shell's process group, which holds whatever it started. */
function kill(pid: number | undefined): void {
  if (pid === undefined) {
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // It has exited already.
  }
}
