import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import type { Plugin } from 'vite';

// The acknowledgements page (`src/About.tsx`) imports this virtual module and
// splices its content into the THIRD-PARTY-NOTICES block of acknowledgements.md.
// Exposing the notices as a virtual module — rather than writing a file to disk —
// means the same code path runs in `vite dev` and `vite build`, there is nothing
// to .gitignore, and (because About is lazy-loaded) the generated string lands
// only in the lazy About chunk, not the main bundle.
const VIRTUAL_ID = 'virtual:third-party-notices';
const RESOLVED_ID = '\0' + VIRTUAL_ID;

/** Build failures from this plugin are prefixed so they are greppable in CI logs. */
function fail(message: string): never {
  throw new Error(`third-party-notices: ${message}`);
}

export interface LicenseRecord {
  readonly name: string;
  readonly version: string;
  readonly licenseId: string;
  readonly repository: string | undefined;
  readonly licenseText: string;
}

interface PackageJson {
  readonly name?: string;
  readonly version?: string;
  readonly private?: boolean;
  readonly license?: string | { readonly type?: string };
  readonly licenses?: ReadonlyArray<string | { readonly type?: string }>;
  readonly repository?: string | { readonly url?: string };
  readonly dependencies?: Record<string, string>;
  readonly optionalDependencies?: Record<string, string>;
}

function readPackageJson(pkgDir: string): PackageJson {
  return JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf-8')) as PackageJson;
}

/**
 * Resolve `depName` from `fromDir` using Node's standard upward `node_modules`
 * directory walk. Returns the package directory path, or `undefined` if not
 * installed (e.g. an optional dependency skipped for this platform).
 */
function resolveInstalledPackageDir(fromDir: string, depName: string): string | undefined {
  let current = fromDir;
  while (true) {
    const candidate = join(current, 'node_modules', depName);
    if (existsSync(join(candidate, 'package.json'))) {
      return candidate;
    }
    const parent = dirname(current);
    if (parent === current) {
      return undefined;
    }
    current = parent;
  }
}

/**
 * Extract an SPDX or human-readable licence identifier from a package.json.
 * Handles the modern string `license` field as well as the legacy `{ type }`
 * object and `licenses` array forms.
 */
export function extractLicenseId(pkg: PackageJson): string {
  if (typeof pkg.license === 'string') {
    const trimmed = pkg.license.trim();
    return trimmed === '' ? 'UNKNOWN' : trimmed;
  }
  if (pkg.license !== undefined && typeof pkg.license.type === 'string') {
    const trimmed = pkg.license.type.trim();
    return trimmed === '' ? 'UNKNOWN' : trimmed;
  }
  if (Array.isArray(pkg.licenses) && pkg.licenses.length > 0) {
    const ids = pkg.licenses
      .map((entry) => (typeof entry === 'string' ? entry : entry.type ?? '').trim())
      .filter((id) => id !== '');
    if (ids.length > 0) {
      return ids.join(' / ');
    }
  }
  return 'UNKNOWN';
}

/**
 * Normalise npm's `repository` field (string, `{ url }`, `git+https://`,
 * `git://`, SSH URLs, and `github:` / `owner/repo` shorthands) into a browsable
 * HTTP(S) URL, or `undefined` if absent or non-HTTP.
 */
export function normalizeRepositoryUrl(
  repository: PackageJson['repository'],
): string | undefined {
  const raw = (typeof repository === 'string' ? repository : repository?.url)?.trim();
  if (raw === undefined || raw === '') {
    return undefined;
  }

  let url = raw.replace(/^git\+/, '');

  if (url.startsWith('git://')) {
    url = 'https://' + url.slice('git://'.length);
  } else if (url.startsWith('ssh://git@')) {
    url = 'https://' + url.slice('ssh://git@'.length);
  } else if (url.startsWith('git@')) {
    // e.g. git@github.com:owner/repo.git
    url = 'https://' + url.slice('git@'.length).replace(':', '/');
  } else if (/^github:/i.test(url)) {
    url = 'https://github.com/' + url.slice('github:'.length);
  } else if (/^gitlab:/i.test(url)) {
    url = 'https://gitlab.com/' + url.slice('gitlab:'.length);
  } else if (/^bitbucket:/i.test(url)) {
    url = 'https://bitbucket.org/' + url.slice('bitbucket:'.length);
  } else if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(url)) {
    // Bare npm shorthand `owner/repo` defaults to GitHub.
    url = 'https://github.com/' + url;
  }

  url = url.replace(/\.git$/i, '').replace(/\/+$/, '');
  return /^https?:\/\//i.test(url) ? url : undefined;
}

const LICENSE_FILE_PATTERNS: readonly RegExp[] = [
  /^licen[cs]e$/i,
  /^licen[cs]e\.(md|txt|markdown|rst)$/i,
  /^licen[cs]e[-_.]/i,
  /^copying(\.(md|txt|markdown|rst))?$/i,
  /^unlicense(\.(md|txt|markdown|rst))?$/i,
];

/**
 * Find the best licence text file inside `pkgDir`. Picks deterministically by
 * matching `LICENSE_FILE_PATTERNS` in priority order, breaking ties by filename.
 */
function findLicenseFile(pkgDir: string): string | undefined {
  const files = readdirSync(pkgDir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort(compareStrings);

  for (const pattern of LICENSE_FILE_PATTERNS) {
    const match = files.find((name) => pattern.test(name));
    if (match !== undefined) {
      return join(pkgDir, match);
    }
  }
  return undefined;
}

/**
 * Walk the production dependency graph of `rootDir` (transitively from its
 * `dependencies` and `optionalDependencies`), skipping `private` packages (like
 * `was-web` and `@wallandshadow/*`) and validating that every shipped package
 * has a redistributable licence and licence text.
 *
 * Walking `node_modules` directly avoids pulling in heavy archive/registry
 * toolchains (`@npmcli/arborist` → `pacote` / `node-gyp` → `tar`) just to read
 * metadata that is already installed on disk.
 */
export function scanProductionLicenses(rootDir: string): LicenseRecord[] {
  const rootPkg = readPackageJson(rootDir);
  const visitedDirs = new Set<string>();
  const seenKeys = new Map<string, LicenseRecord>();
  const missingDeps: string[] = [];
  const missingText: string[] = [];
  const unlicensed: string[] = [];

  const queue: Array<{ fromDir: string; depName: string; optional: boolean }> = [];
  const enqueue = (fromDir: string, pkg: PackageJson) => {
    const optionalSet = new Set(Object.keys(pkg.optionalDependencies ?? {}));
    for (const depName of Object.keys(pkg.dependencies ?? {})) {
      queue.push({ fromDir, depName, optional: optionalSet.has(depName) });
    }
    for (const depName of optionalSet) {
      if (!(depName in (pkg.dependencies ?? {}))) {
        queue.push({ fromDir, depName, optional: true });
      }
    }
  };

  enqueue(rootDir, rootPkg);

  while (queue.length > 0) {
    const item = queue.shift()!;
    const resolvedDir = resolveInstalledPackageDir(item.fromDir, item.depName);
    if (resolvedDir === undefined) {
      if (!item.optional) {
        missingDeps.push(`${item.depName} (from ${item.fromDir})`);
      }
      continue;
    }

    const realDir = realpathSync(resolvedDir);
    if (visitedDirs.has(realDir)) {
      continue;
    }
    visitedDirs.add(realDir);

    const pkg = readPackageJson(realDir);
    enqueue(realDir, pkg);

    if (pkg.private === true) {
      continue;
    }

    const name = pkg.name ?? item.depName;
    const version = pkg.version ?? '0.0.0';
    const key = `${name}@${version}`;
    if (seenKeys.has(key)) {
      continue;
    }

    const licenseId = extractLicenseId(pkg);
    const licenseFile = findLicenseFile(realDir);
    const licenseText = licenseFile === undefined ? '' : readFileSync(licenseFile, 'utf-8').trim();

    if (licenseId === 'UNLICENSED') {
      unlicensed.push(key);
    }
    if (licenseText === '') {
      missingText.push(key);
    }

    seenKeys.set(key, {
      name,
      version,
      licenseId,
      repository: normalizeRepositoryUrl(pkg.repository),
      licenseText,
    });
  }

  if (missingDeps.length > 0) {
    fail(`installed packages missing for production dependencies: ${missingDeps.join(', ')}`);
  }
  if (unlicensed.length > 0) {
    fail(`UNLICENSED (proprietary) packages cannot be redistributed: ${unlicensed.join(', ')}`);
  }
  if (missingText.length > 0) {
    fail(`no licence text found for: ${missingText.join(', ')}`);
  }

  return [...seenKeys.values()];
}

/**
 * Every direct production dependency of `was-web` must appear in the scan. If
 * one is missing the installed tree is broken — fail loudly rather than ship a
 * notices page that silently omits a shipped library.
 */
function assertDirectDepsCovered(rootDir: string, records: readonly LicenseRecord[]): void {
  const pkgJson = JSON.parse(readFileSync(resolve(rootDir, 'package.json'), 'utf-8')) as {
    dependencies?: Record<string, string>;
  };
  const direct = Object.keys(pkgJson.dependencies ?? {});
  const scanned = new Set(records.map((record) => record.name));
  const missing = direct.filter((name) => !scanned.has(name));
  if (missing.length > 0) {
    fail(`direct dependencies missing from the licence scan: ${missing.join(', ')}`);
  }
}

/** A code fence long enough to wrap `text` even if it contains backtick runs. */
function pickFence(text: string): string {
  let longestRun = 0;
  for (const run of text.match(/`+/g) ?? []) {
    longestRun = Math.max(longestRun, run.length);
  }
  return '`'.repeat(Math.max(3, longestRun + 1));
}

/** Normalised key for grouping packages that ship a byte-identical licence. */
function licenseKey(text: string): string {
  return text.replace(/\r\n/g, '\n').trim();
}

/**
 * Locale-independent string comparison (UTF-16 code-unit order). Used instead of
 * `localeCompare`, whose result depends on the build host's locale, so the
 * generated notices sort identically across machines and CI.
 */
function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Render the records as pure Markdown (no raw HTML — `rehype-raw` is not
 * enabled in About.tsx). Output is two parts: a flat list of every library,
 * then each distinct licence text once, with the libraries it covers. Packages
 * sharing identical licence text (e.g. the ~120 MIT libraries) are grouped so
 * the page stays readable. Sorting is deterministic for stable build output.
 */
export function renderNoticesMarkdown(records: readonly LicenseRecord[]): string {
  const sorted = [...records].sort((a, b) => {
    const byName = compareStrings(a.name.toLowerCase(), b.name.toLowerCase());
    return byName !== 0 ? byName : compareStrings(a.version, b.version);
  });

  const groups = new Map<string, { text: string; packages: LicenseRecord[] }>();
  for (const record of sorted) {
    const key = licenseKey(record.licenseText);
    const group = groups.get(key);
    if (group) {
      group.packages.push(record);
    } else {
      groups.set(key, { text: record.licenseText.replace(/\r\n/g, '\n').trimEnd(), packages: [record] });
    }
  }

  // Largest shared licences first; ties broken alphabetically for stability.
  const groupList = [...groups.values()].sort((a, b) => {
    const byCount = b.packages.length - a.packages.length;
    return byCount !== 0 ? byCount : compareStrings(a.packages[0].name, b.packages[0].name);
  });

  const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;
  const lines: string[] = [
    `_Generated at build time from the production dependencies of \`was-web\` — ` +
      `${plural(sorted.length, 'package')}, ${plural(groupList.length, 'distinct licence')}._`,
    '',
    '### Libraries',
    '',
  ];

  for (const record of sorted) {
    // Wrap the URL in <> so a destination containing ')' or whitespace cannot
    // terminate the Markdown link early.
    const source =
      record.repository === undefined ? '' : ` — [source](<${record.repository}>)`;
    lines.push(`- **${record.name}** ${record.version} — ${record.licenseId}${source}`);
  }

  lines.push('', '### Licence texts', '');
  groupList.forEach((group, index) => {
    const applies = group.packages.map((pkg) => `\`${pkg.name}\``).join(', ');
    const fence = pickFence(group.text);
    lines.push(
      `#### Licence ${index + 1}`,
      '',
      `Applies to: ${applies}`,
      '',
      fence,
      group.text,
      fence,
      '',
    );
  });

  return lines.join('\n').trimEnd() + '\n';
}

function generateNotices(rootDir: string): string {
  const records = scanProductionLicenses(rootDir);
  if (records.length === 0) {
    fail('licence scan returned no packages — expected the production dependencies of was-web');
  }
  assertDirectDepsCovered(rootDir, records);
  return renderNoticesMarkdown(records);
}

/**
 * Vite plugin exposing `virtual:third-party-notices`, a Markdown string of the
 * licence notices for every npm package shipped to the browser. The scan is
 * memoised so it runs once per Vite process even if `load` is called repeatedly.
 */
export function thirdPartyNotices(): Plugin {
  let rootDir = process.cwd();
  let cache: string | undefined;

  return {
    name: 'wallandshadow:third-party-notices',
    configResolved(config) {
      rootDir = config.root;
    },
    resolveId(id) {
      return id === VIRTUAL_ID ? RESOLVED_ID : undefined;
    },
    load(id) {
      if (id !== RESOLVED_ID) {
        return undefined;
      }
      if (cache === undefined) {
        cache = generateNotices(rootDir);
      }
      return `export default ${JSON.stringify(cache)};\n`;
    },
  };
}
