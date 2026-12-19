import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { injectThirdPartyNotices } from '../../src/utils/thirdPartyNotices';
import {
  extractLicenseId,
  normalizeRepositoryUrl,
  renderNoticesMarkdown,
  scanProductionLicenses,
  type LicenseRecord,
} from '../../vite-plugins/third-party-notices';

describe('injectThirdPartyNotices', () => {
  const doc = [
    '# Title',
    '',
    '## Third-party notices',
    '',
    '<!-- THIRD-PARTY-NOTICES:START — generated, do not edit -->',
    '',
    '_Placeholder._',
    '',
    '<!-- THIRD-PARTY-NOTICES:END -->',
    '',
    '## Fonts',
  ].join('\n');

  it('replaces the delimiter block, comment wrappers included', () => {
    const result = injectThirdPartyNotices(doc, 'GENERATED');
    expect(result).toContain('## Third-party notices\n\nGENERATED\n\n## Fonts');
    // Placeholder, markers, and comment wrappers are all gone.
    expect(result).not.toContain('THIRD-PARTY-NOTICES');
    expect(result).not.toContain('Placeholder');
    expect(result).not.toContain('<!--');
  });

  it('throws when the delimiters are absent', () => {
    expect(() => injectThirdPartyNotices('# No markers here', 'X')).toThrow(/delimiters not found/);
  });
});

describe('renderNoticesMarkdown', () => {
  const mitText = 'MIT License\n\nPermission is hereby granted, free of charge...';
  const iscText = 'ISC License\n\nPermission to use, copy, modify...';

  const records: LicenseRecord[] = [
    { name: 'beta', version: '1.0.0', licenseId: 'MIT', repository: 'https://example.com/beta', licenseText: mitText },
    { name: 'alpha', version: '2.0.0', licenseId: 'MIT', repository: undefined, licenseText: mitText },
    { name: 'gamma', version: '3.0.0', licenseId: 'ISC', repository: 'https://example.com/gamma', licenseText: iscText },
  ];

  it('lists every package, sorted by name, with optional source links', () => {
    const md = renderNoticesMarkdown(records);
    expect(md).toContain('- **alpha** 2.0.0 — MIT\n');
    // Repository URLs are wrapped in <> so ')' / spaces can't break the link.
    expect(md).toContain('- **beta** 1.0.0 — MIT — [source](<https://example.com/beta>)');
    expect(md).toContain('- **gamma** 3.0.0 — ISC');
    expect(md.indexOf('**alpha**')).toBeLessThan(md.indexOf('**beta**'));
    expect(md.indexOf('**beta**')).toBeLessThan(md.indexOf('**gamma**'));
  });

  it('emits each distinct licence text once and counts them', () => {
    const md = renderNoticesMarkdown(records);
    expect(md).toContain('3 packages, 2 distinct licences');
    // The shared MIT text is printed once even though two packages use it.
    expect(md.split('Permission is hereby granted').length - 1).toBe(1);
  });

  it('picks a code fence longer than any backtick run in the licence text', () => {
    const tricky: LicenseRecord[] = [
      { name: 'x', version: '1.0.0', licenseId: 'MIT', repository: undefined, licenseText: 'see ```code``` block' },
    ];
    const md = renderNoticesMarkdown(tricky);
    // The text contains a run of 3 backticks, so the fence must be 4.
    expect(md).toContain('````');
  });
});

describe('extractLicenseId', () => {
  it('handles string, object, legacy array, and missing license fields', () => {
    expect(extractLicenseId({ license: 'MIT' })).toBe('MIT');
    expect(extractLicenseId({ license: { type: 'Apache-2.0' } })).toBe('Apache-2.0');
    expect(extractLicenseId({ licenses: [{ type: 'MIT' }, 'ISC'] })).toBe('MIT / ISC');
    expect(extractLicenseId({})).toBe('UNKNOWN');
  });
});

describe('normalizeRepositoryUrl', () => {
  it('normalises git+, git://, ssh, and shorthand repository formats', () => {
    expect(normalizeRepositoryUrl({ url: 'git+https://github.com/org/repo.git' })).toBe(
      'https://github.com/org/repo',
    );
    expect(normalizeRepositoryUrl('git://github.com/org/repo.git')).toBe(
      'https://github.com/org/repo',
    );
    expect(normalizeRepositoryUrl('git@github.com:org/repo.git')).toBe(
      'https://github.com/org/repo',
    );
    expect(normalizeRepositoryUrl('github:org/repo')).toBe('https://github.com/org/repo');
    expect(normalizeRepositoryUrl('org/repo')).toBe('https://github.com/org/repo');
    expect(normalizeRepositoryUrl(undefined)).toBeUndefined();
  });
});

describe('scanProductionLicenses', () => {
  const tempDirs: string[] = [];

  function makeProject(): string {
    const dir = mkdtempSync(join(tmpdir(), 'was-notices-test-'));
    tempDirs.push(dir);
    return dir;
  }

  function writePkg(
    dir: string,
    pkgJson: Record<string, unknown>,
    licenseFile?: { name: string; content: string },
  ): void {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify(pkgJson));
    if (licenseFile !== undefined) {
      writeFileSync(join(dir, licenseFile.name), licenseFile.content);
    }
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('walks transitive production dependencies, excludes dev/private packages, and tolerates cycles and missing optional deps', () => {
    const root = makeProject();
    writePkg(root, {
      name: 'app',
      version: '1.0.0',
      private: true,
      dependencies: { alpha: '^1.0.0', '@internal/private': '*' },
      optionalDependencies: { 'not-installed-optional': '^1.0.0' },
      devDependencies: { 'dev-only': '^1.0.0' },
    });
    writePkg(
      join(root, 'node_modules/alpha'),
      {
        name: 'alpha',
        version: '1.0.0',
        license: 'MIT',
        repository: 'git+https://github.com/example/alpha.git',
        dependencies: { '@scope/beta': '^2.0.0' },
      },
      { name: 'LICENSE.md', content: 'MIT License (alpha)\n' },
    );
    writePkg(
      join(root, 'node_modules/@scope/beta'),
      {
        name: '@scope/beta',
        version: '2.0.0',
        license: 'ISC',
        dependencies: { alpha: '^1.0.0' }, // cycle back to alpha
      },
      { name: 'LICENSE', content: 'ISC License (beta)' },
    );
    writePkg(
      join(root, 'node_modules/@internal/private'),
      {
        name: '@internal/private',
        version: '0.0.1',
        private: true,
        dependencies: { gamma: '^1.0.0' },
      },
    );
    writePkg(
      join(root, 'node_modules/gamma'),
      { name: 'gamma', version: '1.0.0', license: 'Apache-2.0' },
      { name: 'COPYING', content: 'Apache 2.0' },
    );
    writePkg(
      join(root, 'node_modules/dev-only'),
      { name: 'dev-only', version: '1.0.0', license: 'MIT' },
      { name: 'LICENSE', content: 'Should not be scanned' },
    );

    const records = scanProductionLicenses(root);
    const names = records.map((r) => r.name).sort();
    expect(names).toEqual(['@scope/beta', 'alpha', 'gamma']);
    expect(records.find((r) => r.name === 'alpha')?.repository).toBe(
      'https://github.com/example/alpha',
    );
  });

  it('fails loudly when a package is UNLICENSED or lacks licence text', () => {
    const unlicensedRoot = makeProject();
    writePkg(unlicensedRoot, { name: 'app', private: true, dependencies: { prop: '^1.0.0' } });
    writePkg(
      join(unlicensedRoot, 'node_modules/prop'),
      { name: 'prop', version: '1.0.0', license: 'UNLICENSED' },
      { name: 'LICENSE', content: 'All rights reserved' },
    );
    expect(() => scanProductionLicenses(unlicensedRoot)).toThrow(/UNLICENSED/);

    const missingTextRoot = makeProject();
    writePkg(missingTextRoot, { name: 'app', private: true, dependencies: { bare: '^1.0.0' } });
    writePkg(join(missingTextRoot, 'node_modules/bare'), {
      name: 'bare',
      version: '1.0.0',
      license: 'MIT',
    });
    expect(() => scanProductionLicenses(missingTextRoot)).toThrow(/no licence text found/);
  });
});
