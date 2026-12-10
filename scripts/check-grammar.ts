// Checks the grammar against a checkout of the compiler: every reserved
// keyword its lexer defines gets the scope the grammar promises, and no
// character of its golden corpus, standard library or examples is scoped
// `invalid`.
//
// Usage: node scripts/check-grammar.ts [WIRE_CHECKOUT], default `../wire`.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { loadGrammar, tokenize } from './grammar.ts';

const LANGUAGE_CONSTANTS = new Set(['true', 'false', 'dontcare']);
const CORPUS = ['tests/golden', 'std', 'examples'];

const checkout = process.argv[2] ?? '../wire';
const grammar = await loadGrammar();
const failures: string[] = [];

const lexer = readFileSync(join(checkout, 'src', 'lexer.rs'), 'utf8');
const keywords = [...lexer.matchAll(/#\[token\("([a-z]+)"\)\]/g)].map((match) => match[1]);
if (keywords.length === 0) {
  failures.push(`found no keywords in ${join(checkout, 'src', 'lexer.rs')}`);
}
for (const keyword of keywords) {
  const expected = LANGUAGE_CONSTANTS.has(keyword) ? 'constant.language.' : 'keyword.';
  const tokens = tokenize(grammar, keyword);
  const scope = tokens.length === 1 ? tokens[0].scopes.at(-1) : undefined;
  if (!scope?.startsWith(expected)) {
    const got = tokens.map((token) => `${JSON.stringify(token.text)} ${token.scopes.at(-1)}`);
    failures.push(`keyword \`${keyword}\` should be scoped ${expected}*, is ${got.join(', ')}`);
  }
}

const files = CORPUS.flatMap((dir) => wireFiles(join(checkout, dir)));
if (files.length === 0) {
  failures.push(`found no .wire files under ${CORPUS.join(', ')} in ${checkout}`);
}
for (const file of files) {
  for (const token of tokenize(grammar, readFileSync(file, 'utf8'))) {
    const invalid = token.scopes.find((scope) => scope.startsWith('invalid'));
    if (invalid) {
      const name = relative(checkout, file);
      failures.push(`${name}:${token.line}:${token.column}: ${JSON.stringify(token.text)} is scoped ${invalid}`);
    }
  }
}

for (const failure of failures) {
  console.error(failure);
}
console.log(`${keywords.length} keywords, ${files.length} files, ${failures.length} failures`);
process.exitCode = failures.length === 0 ? 0 : 1;

function wireFiles(dir: string): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir).sort();
  } catch {
    return [];
  }
  return entries.flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      return wireFiles(path);
    }
    return path.endsWith('.wire') ? [path] : [];
  });
}
