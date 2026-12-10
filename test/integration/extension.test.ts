import * as assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';

const EXTENSION = 'wire-lang.wire';

function fixture(name: string): vscode.Uri {
  const folder = vscode.workspace.workspaceFolders?.[0];
  assert.ok(folder, 'the tests run in the fixture workspace');
  return vscode.Uri.joinPath(folder.uri, name);
}

/** Waits until `check` returns a value, or fails after `timeout` ms. */
async function until<T>(what: string, check: () => T | undefined, timeout = 30000): Promise<T> {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = check();
    if (value !== undefined) {
      return value;
    }
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

function errors(uri: vscode.Uri): vscode.Diagnostic[] | undefined {
  const found = vscode.languages.getDiagnostics(uri);
  return found.length > 0 ? found : undefined;
}

suite('Wire', () => {
  suiteSetup(async () => {
    // CI names the `wire` to run, since its runners have none on the login
    // shell's `PATH` and the downloads would hit GitHub's rate limit.
    const binary = process.env.WIRE_TEST_BINARY;
    if (binary) {
      await vscode.workspace.getConfiguration('wire').update('server.path', binary, vscode.ConfigurationTarget.Global);
    }
  });

  test('a .wire file has the language wire and activates the extension', async () => {
    const document = await vscode.workspace.openTextDocument(fixture('broken.wire'));
    assert.equal(document.languageId, 'wire');
    await vscode.window.showTextDocument(document);
    await until('the extension to activate', () => (vscode.extensions.getExtension(EXTENSION)?.isActive ? true : undefined));
  });

  test('the server publishes diagnostics', async () => {
    const uri = fixture('broken.wire');
    await vscode.window.showTextDocument(uri);
    const [diagnostic] = await until('diagnostics', () => errors(uri));
    assert.equal(diagnostic.message, 'unknown name `nope`');
    assert.equal(diagnostic.severity, vscode.DiagnosticSeverity.Error);
    assert.deepEqual(
      [diagnostic.range.start.line, diagnostic.range.start.character, diagnostic.range.end.character],
      [1, 8, 12],
    );
  });

  test('the server formats a document', async () => {
    const uri = fixture('messy.wire');
    await vscode.window.showTextDocument(uri);
    // VS Code may split the server's one edit into smaller ones.
    const result = await vscode.commands.executeCommand<vscode.TextEdit[] | undefined>(
      'vscode.executeFormatDocumentProvider',
      uri,
      { tabSize: 4, insertSpaces: true },
    );
    assert.ok(result && result.length > 0, `formatting edits, got ${JSON.stringify(result)}`);
    const document = await vscode.workspace.openTextDocument(uri);
    const edit = new vscode.WorkspaceEdit();
    edit.set(uri, result);
    await vscode.workspace.applyEdit(edit);
    assert.equal(document.getText(), 'module Top(a: in u<8>) -> (y: out u<8>) {\n    y = a;\n}\n');
    await vscode.commands.executeCommand('workbench.action.files.revert');
  });

  test('restarting the server brings the diagnostics back', async () => {
    const uri = fixture('broken.wire');
    await vscode.window.showTextDocument(uri);
    await vscode.commands.executeCommand('wire.restartServer');
    const [diagnostic] = await until('diagnostics after the restart', () => errors(uri));
    assert.equal(diagnostic.message, 'unknown name `nope`');
  });

  test('a server that never answers does not hold up the next start', async () => {
    const uri = fixture('broken.wire');
    await vscode.window.showTextDocument(uri);
    const config = vscode.workspace.getConfiguration('wire');
    const before = config.inspect<string>('server.path')?.globalValue;

    const dir = mkdtempSync(join(tmpdir(), 'wire-hung-'));
    const hung = join(dir, 'wire');
    writeFileSync(hung, '#!/bin/sh\nexec sleep 600\n');
    chmodSync(hung, 0o755);
    await config.update('server.path', hung, vscode.ConfigurationTarget.Global);
    await new Promise((resolve) => setTimeout(resolve, 1000));

    await config.update('server.path', before, vscode.ConfigurationTarget.Global);
    const [diagnostic] = await until('diagnostics after the hung server', () => {
      const found = errors(uri);
      return found?.some((d) => d.message === 'unknown name `nope`') ? found : undefined;
    });
    assert.equal(diagnostic.message, 'unknown name `nope`');
  });

  test('wire files indent with 4 spaces and format on save', () => {
    const config = vscode.workspace.getConfiguration('editor', { languageId: 'wire' });
    assert.equal(config.get('tabSize'), 4);
    assert.equal(config.get('insertSpaces'), true);
    assert.equal(config.get('formatOnSave'), true);
  });
});
