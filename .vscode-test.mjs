import { defineConfig } from '@vscode/test-cli';

export default defineConfig({
  files: 'out/integration/**/*.test.cjs',
  version: process.env.VSCODE_TEST_VERSION ?? 'stable',
  workspaceFolder: 'test/fixtures/workspace',
  mocha: { ui: 'tdd', timeout: 60000 },
  launchArgs: ['--disable-extensions'],
});
