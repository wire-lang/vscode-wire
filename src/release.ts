// Releases of `wire`: targets, archive names and the layout of downloads.
// Nothing here talks to VS Code, so the unit tests run it under plain Node.

export const REPOSITORY = 'wire-lang/wire';

/** The platforms releases have archives for, with their targets. */
export const TARGETS = [
  { platform: 'darwin', arch: 'arm64', target: 'aarch64-apple-darwin' },
  { platform: 'darwin', arch: 'x64', target: 'x86_64-apple-darwin' },
  { platform: 'linux', arch: 'arm64', target: 'aarch64-unknown-linux-musl' },
  { platform: 'linux', arch: 'x64', target: 'x86_64-unknown-linux-musl' },
] as const;

const PLATFORM_NAMES: Record<string, string> = {
  darwin: 'macOS',
  linux: 'Linux',
  win32: 'Windows',
  freebsd: 'FreeBSD',
  openbsd: 'OpenBSD',
};

const ARCH_NAMES: Record<string, string> = {
  arm64: '64-bit Arm',
  x64: 'x86-64',
  ia32: '32-bit x86',
  arm: '32-bit Arm',
};

/** Returns the target of the release archive for a Node platform and arch. */
export function target(platform: string, arch: string): string {
  const found = TARGETS.find((entry) => entry.platform === platform && entry.arch === arch);
  if (found) {
    return found.target;
  }
  const targets = TARGETS.map((entry) => entry.target).join(', ');
  return fail(
    `\`wire\` has no release for ${PLATFORM_NAMES[platform] ?? platform} on ${ARCH_NAMES[arch] ?? arch}. ` +
      `Releases are built for ${targets}. ` +
      'Put a `wire` on your login shell\'s `PATH`, or set `wire.server.path`.',
  );
}

export function archiveName(target: string): string {
  return `wire-${target}.tar.gz`;
}

/** The directory a release unpacks into, from its tag, `v1.2.3`. */
export function releaseDir(tag: string): string {
  return `wire-${tag.startsWith('v') ? tag.slice(1) : tag}`;
}

/** The path of `wire` in a release directory. The archive holds one
 * directory, `wire-<target>`. */
export function binaryPath(dir: string, target: string): string {
  return `${dir}/wire-${target}/wire`;
}

/** Returns the release directory among `names` with the highest version.
 * Names that are not `wire-<version>` are ignored. */
export function newest(names: Iterable<string>): string | undefined {
  let best: { name: string; key: number[] } | undefined;
  for (const name of names) {
    const key = versionKey(name);
    if (key && (!best || compare(key, best.key) > 0)) {
      best = { name, key };
    }
  }
  return best?.name;
}

/** Reads `SHA256SUMS` as `sha256sum` prints it: a digest, two spaces or a
 * space and `*`, and a file name. Returns the digests by file name. */
export function parseSums(text: string): Map<string, string> {
  const sums = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^([0-9a-fA-F]{64}) [ *](.+)$/.exec(line.trim());
    if (match) {
      sums.set(match[2], match[1].toLowerCase());
    }
  }
  return sums;
}

function versionKey(dir: string): number[] | undefined {
  if (!dir.startsWith('wire-')) {
    return undefined;
  }
  const parts = dir.slice('wire-'.length).split('.');
  if (parts.some((part) => !/^[0-9]+$/.test(part))) {
    return undefined;
  }
  return parts.map(Number);
}

function compare(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) {
      return diff;
    }
  }
  return 0;
}

function fail(message: string): never {
  throw new Error(message);
}
