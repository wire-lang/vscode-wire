# Wire for VS Code

Support for [Wire](https://wire-lang.org), a hardware description language: highlighting, and the `wire lsp` language server for diagnostics, hover, go to definition, references, completion and formatting.

## Installing

Install **Wire** (`wire-lang.wire`) from the Visual Studio Marketplace, or from Open VSX in VSCodium, Cursor and other editors that use it. Each [release](https://github.com/wire-lang/vscode-wire/releases) also holds the `.vsix`, which **Extensions: Install from VSIX...** installs.

## Which `wire` runs

The extension starts `wire lsp` with, in order:

1. the `wire` that the setting `wire.server.path` names. A path that starts with `~/` is relative to your home directory, and another relative path to the first workspace folder.
2. the `wire` on the `PATH` your login shell sets up in the first workspace folder. A version that mise, or another tool hooked into your shell, pins for the project is the one found. If the shell fails or takes more than 5 seconds, VS Code's own `PATH` is used.
3. a `wire` downloaded from the latest release of [wire-lang/wire](https://github.com/wire-lang/wire/releases), checked against its `SHA256SUMS`. The extension looks for a newer release once per window. Downloads go through VS Code's proxy settings.

Releases are built for macOS and Linux, on x86-64 and 64-bit Arm. **Wire: Show Output** shows which `wire` runs and where it was found. The language status item of a `.wire` file shows its version.

In a workspace you do not trust, `wire.server.path` is read from your user settings only, and the login shell starts in your home directory, so no shell hook keyed on the workspace's files runs. Trusting the workspace restarts the server.

## Commands

- **Wire: Restart Language Server** finds `wire` again and restarts the server, as changing `wire.server.path` does.
- **Wire: Show Output** shows the extension's log and what the server writes to its standard error.

## Formatting

`.wire` files format on save with `wire fmt`'s layout. A global `editor.formatOnSave` does not change that, since VS Code ranks a language's defaults above it. To turn it off, scope the setting to `[wire]`:

```json
"[wire]": {
  "editor.formatOnSave": false
}
```

## Tasks

The problem matcher `$wire` puts the errors of `wire check`, `wire sim`, `wire test`, `wire verilog` and `wire formal` in the Problems panel:

```json
{
  "version": "2.0.0",
  "tasks": [
    {
      "label": "wire check",
      "type": "shell",
      "command": "wire check",
      "problemMatcher": "$wire",
      "group": "build"
    }
  ]
}
```

## Developing

```sh
npm ci
npm test                      # type checks, unit tests, grammar snapshots
npm run test:integration      # runs the extension in VS Code
npm run check:grammar -- ../wire   # checks the grammar against a compiler checkout
```

`npx vscode-tmgrammar-snap --scope source.wire --grammar syntaxes/wire.tmLanguage.json "test/grammar/*.wire" --updateSnapshot` rewrites the scope snapshots after a change to the grammar. Review the diff before you commit it.

Publishing on the Visual Studio Marketplace uses trusted publishing: the `wire-lang` publisher has a policy for this repository's `release.yml`, so it needs no secret. Open VSX needs the repository secret `OVSX_PAT`, a token of the `wire-lang` namespace.

## License

MIT
