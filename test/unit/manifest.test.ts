import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
const pattern = manifest.contributes.problemPatterns.find((entry: { name: string }) => entry.name === 'wire');
const regexp = new RegExp(pattern.regexp);

function problem(line: string) {
  const match = regexp.exec(line);
  if (!match) {
    return undefined;
  }
  return {
    file: match[pattern.file],
    line: match[pattern.line],
    column: match[pattern.column],
    severity: match[pattern.severity],
    code: match[pattern.code],
    message: match[pattern.message],
  };
}

test('an error with a kind', () => {
  assert.deepEqual(problem('src/top.wire:2:9: error[UnknownName]: unknown name `nope`'), {
    file: 'src/top.wire',
    line: '2',
    column: '9',
    severity: 'error',
    code: 'UnknownName',
    message: 'unknown name `nope`',
  });
});

test('an error without a kind', () => {
  assert.deepEqual(problem('/abs/a b.wire:10:1: error: cannot read the file'), {
    file: '/abs/a b.wire',
    line: '10',
    column: '1',
    severity: 'error',
    code: undefined,
    message: 'cannot read the file',
  });
});

test('notes, snippets and errors without a location are ignored', () => {
  assert.equal(problem('test.wire:2:5: note: first driven here'), undefined);
  assert.equal(problem('2 |     y = nope;'), undefined);
  assert.equal(problem('error: no spool found'), undefined);
});

test('the matcher uses the pattern, and an owner of its own', () => {
  const matcher = manifest.contributes.problemMatchers.find((entry: { name: string }) => entry.name === 'wire');
  assert.equal(matcher.pattern, '$wire');
  // A task clears the problems of its owner, so it must not share the
  // language client's, which is the client's id.
  assert.equal(matcher.owner, 'wire-task');
});
