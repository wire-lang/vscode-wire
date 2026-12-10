// The VS Code extension for Wire. It starts `wire lsp` with the `wire` that
// `wire.server.path` names, else the one on the login shell's `PATH` in the
// workspace, else one it downloads from the latest release.

import { type ChildProcess, spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import * as vscode from 'vscode';
import { LanguageClient, type LanguageClientOptions, type ServerOptions, State } from 'vscode-languageclient/node';
import { ensureLatest, isFile } from './download.ts';
import { target } from './release.ts';
import { type Environment, shellEnvironment, which } from './shell.ts';

/** A `wire` to run, where it was found, and the environment to run it in. */
interface Found {
  command: string;
  source: string;
  env?: Environment;
}

/** How long a stopping server gets before it is killed. */
const STOP_TIMEOUT_MS = 2000;

let context: vscode.ExtensionContext;
let output: vscode.LogOutputChannel;
let status: vscode.LanguageStatusItem;
/** The client of the current start, running or still starting. */
let client: LanguageClient | undefined;
/** The server process of `client`, once spawned. */
let server: ChildProcess | undefined;
/** Counts starts. A start that a later one replaced stops at its next step. */
let generation = 0;
/** Whether the window has opened a `wire` file or asked for a restart. */
let wanted = false;
/** The downloaded `wire`, once this window has looked up the latest release. */
let downloadedWire: Promise<string> | undefined;

export function activate(extensionContext: vscode.ExtensionContext): void {
  context = extensionContext;
  output = vscode.window.createOutputChannel('Wire', { log: true });
  status = vscode.languages.createLanguageStatusItem('wire.server', { language: 'wire' });
  status.name = 'Wire Language Server';
  status.command = { title: 'Show Output', command: 'wire.showOutput' };

  context.subscriptions.push(
    output,
    status,
    vscode.commands.registerCommand('wire.restartServer', () => restart()),
    vscode.commands.registerCommand('wire.showOutput', () => output.show()),
    vscode.workspace.onDidOpenTextDocument((document) => {
      if (document.languageId === 'wire' && !wanted) {
        void restart();
      }
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (wanted && event.affectsConfiguration('wire.server.path')) {
        void restart();
      }
    }),
    vscode.workspace.onDidGrantWorkspaceTrust(() => {
      if (wanted) {
        void restart();
      }
    }),
  );

  if (vscode.workspace.textDocuments.some((document) => document.languageId === 'wire')) {
    void restart();
  }
}

export async function deactivate(): Promise<void> {
  generation++;
  await stopClient();
}

/** Stops the server, finds `wire` again and starts it. Stopping a client
 * that is still starting ends its start, so a server that never answers
 * does not hold up the next start. */
async function restart(): Promise<void> {
  wanted = true;
  const mine = ++generation;
  await stopClient();
  if (mine === generation) {
    await start(mine);
  }
}

/** Stops the client. A server that a client still starting cannot stop, or
 * that does not stop in time, is killed. */
async function stopClient(): Promise<void> {
  const current = client;
  const process = server;
  client = undefined;
  server = undefined;
  if (current) {
    await current.dispose(STOP_TIMEOUT_MS).catch((error) => output.warn(`Stopping the language server: ${message(error)}`));
  }
  if (process && process.exitCode === null && process.signalCode === null) {
    process.kill();
  }
}

async function start(mine: number): Promise<void> {
  showStatus('Starting', vscode.LanguageStatusSeverity.Information, true);

  let found: Found;
  try {
    found = await findWire();
  } catch (error) {
    if (mine === generation) {
      fail(`Wire: ${message(error)}`);
    }
    return;
  }
  if (mine !== generation) {
    return;
  }
  output.info(`Running \`${found.command} lsp\`, ${found.source}.`);

  const serverOptions: ServerOptions = () =>
    new Promise((resolve, reject) => {
      const spawned = spawn(found.command, ['lsp'], { env: found.env ?? process.env });
      spawned.once('spawn', () => {
        if (client === next) {
          server = spawned;
          resolve(spawned);
        } else {
          spawned.kill();
          reject(new Error('the start was replaced'));
        }
      });
      spawned.once('error', reject);
    });
  const clientOptions: LanguageClientOptions = {
    documentSelector: [
      { scheme: 'file', language: 'wire' },
      { scheme: 'untitled', language: 'wire' },
    ],
    outputChannel: output,
  };
  const next = new LanguageClient('wire', 'Wire', serverOptions, clientOptions);
  client = next;
  next.onDidChangeState((event) => {
    if (client !== next) {
      return;
    }
    if (event.newState === State.Running) {
      showRunning(next, found.command);
    } else if (event.newState === State.Stopped) {
      showStatus('Not running', vscode.LanguageStatusSeverity.Error, false);
    }
  });

  try {
    await next.start();
  } catch (error) {
    // The client has shown its own error, so only the log and the status say more.
    if (client === next) {
      output.error(`Starting \`${found.command} lsp\` failed: ${message(error)}`);
      showStatus('Not running', vscode.LanguageStatusSeverity.Error, false);
    }
  }
}

function showRunning(running: LanguageClient, command: string): void {
  const version = running.initializeResult?.serverInfo?.version;
  status.busy = false;
  status.severity = vscode.LanguageStatusSeverity.Information;
  status.text = version ? `wire ${version}` : 'wire';
  status.detail = command;
}

function showStatus(detail: string, severity: vscode.LanguageStatusSeverity, busy: boolean): void {
  status.busy = busy;
  status.severity = severity;
  status.text = 'wire';
  status.detail = detail;
}

function fail(text: string): void {
  output.error(text);
  showStatus('Not running', vscode.LanguageStatusSeverity.Error, false);
  showError(text);
}

function showError(text: string): void {
  void vscode.window.showErrorMessage(text, 'Show Output').then((choice) => {
    if (choice) {
      output.show();
    }
  });
}

async function findWire(): Promise<Found> {
  const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
  const folderPath = folder?.scheme === 'file' ? folder.fsPath : undefined;

  const setting = vscode.workspace.getConfiguration('wire').get<string>('server.path', '').trim();
  if (setting !== '') {
    return { command: settingPath(setting, folderPath), source: 'named by `wire.server.path`' };
  }

  // In a workspace VS Code does not trust, no shell hook keyed on the
  // workspace's files runs.
  const cwd = vscode.workspace.isTrusted ? (folderPath ?? homedir()) : homedir();
  let env: Environment | undefined;
  let source = `on the \`PATH\` of the login shell in \`${cwd}\``;
  if (process.platform === 'win32') {
    source = 'on VS Code\'s `PATH`';
  } else {
    try {
      env = await shellEnvironment(cwd);
    } catch (error) {
      output.warn(`Reading the login shell's environment failed, so VS Code's is used: ${message(error)}`);
      source = 'on VS Code\'s `PATH`';
    }
  }

  const onPath = which('wire', (env ?? process.env).PATH);
  if (onPath) {
    return { command: onPath, source, env };
  }
  output.info(`No \`wire\` is ${source}.`);
  return { command: await download(), source: 'downloaded from the latest release', env };
}

/** Resolves `wire.server.path`: `~/` is the home directory, and another
 * relative path is relative to the first workspace folder. */
function settingPath(setting: string, folderPath: string | undefined): string {
  if (setting === '~' || setting.startsWith('~/')) {
    return join(homedir(), setting.slice(1));
  }
  if (isAbsolute(setting)) {
    return setting;
  }
  if (!folderPath) {
    throw new Error(`\`wire.server.path\` is the relative path \`${setting}\`, but the window has no folder`);
  }
  return join(folderPath, setting);
}

/** Returns the downloaded `wire`, looking up the latest release the first time
 * this window needs it. A lookup in progress is shared, and one that failed
 * is tried again next time. */
function download(): Promise<string> {
  downloadedWire ??= lookUpLatest().catch((error) => {
    downloadedWire = undefined;
    throw error;
  });
  return downloadedWire.then((binary) => {
    if (isFile(binary)) {
      return binary;
    }
    downloadedWire = undefined;
    return download();
  });
}

async function lookUpLatest(): Promise<string> {
  const releaseTarget = target(process.platform, process.arch);
  const storage = context.globalStorageUri.fsPath;

  const result = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: 'Wire' },
    (progress) =>
      ensureLatest({
        storage,
        target: releaseTarget,
        reporter: {
          step: (text) => {
            output.info(`${text}.`);
            progress.report({ message: text.replaceAll('`', '') });
          },
        },
      }),
  );
  if (result.error) {
    const text = `Wire: updating the downloaded \`wire\` failed, so the one downloaded before runs: ${result.error.message}`;
    output.error(text);
    showError(text);
  }
  return result.binary;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
