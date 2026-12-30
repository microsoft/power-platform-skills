'use strict'; // @test area=features layer=unit kind=behaviour

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const m = require('../lib/pcf-matrix.js');

const ROOT = path.join(__dirname, '..', '..');

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

test('the committed matrix validates', () => {
  assert.deepEqual(m.validateMatrix(m.loadMatrix()), []);
});

test('validateMatrix rejects declaration-like entries without a version or range', () => {
  const mx = clone(m.loadMatrix());
  delete mx.platformLibraries.Fluent.documentedDeclarations[2].min;
  delete mx.platformLibraries.Fluent.documentedDeclarations[2].max;

  const errors = m.validateMatrix(mx);

  assert.ok(
    errors.some((error) => error.includes('platformLibraries.Fluent.documentedDeclarations[2]')),
    errors.join('\n'),
  );
});

test('loadMatrix reports schema errors with the compatibility-matrix prefix', () => {
  const mx = clone(m.loadMatrix());
  delete mx.platformLibraries.React.recommendedBaseline.version;

  assert.throws(
    () =>
      m.loadMatrix({
        fs: { readFileSync: () => JSON.stringify(mx) },
        path,
        root: ROOT,
      }),
    /compatibility-matrix\.json: .*platformLibraries\.React\.recommendedBaseline/,
  );
});

test('recommended baselines require exact versions, not only ranges', () => {
  const mx = clone(m.loadMatrix());
  delete mx.platformLibraries.Fluent.recommendedBaseline.version;
  mx.platformLibraries.Fluent.recommendedBaseline.min = '9.4.0';

  const errors = m.validateMatrix(mx);

  assert.ok(
    errors.some((error) => error.includes('platformLibraries.Fluent.recommendedBaseline.version')),
    errors.join('\n'),
  );
  assert.throws(
    () =>
      m.loadMatrix({
        fs: { readFileSync: () => JSON.stringify(mx) },
        path,
        root: ROOT,
      }),
    /compatibility-matrix\.json: .*platformLibraries\.Fluent\.recommendedBaseline\.version/,
  );
});

test('compareVersions / inRange', () => {
  assert.equal(m.compareVersions('9.46.2', '9.68.0'), -1);
  assert.equal(m.compareVersions('1.51', '1.51.0'), 0);
  assert.equal(m.compareVersions('9.46.2-beta', '9.46.2'), -1);
  assert.equal(m.inRange('9.46.2', { min: '9.4.0', max: '9.46.2' }), true);
  assert.equal(m.inRange('9.68.0', { min: '9.4.0', max: '9.46.2' }), false);
});

test('platform library findings: range, known-bad, 8+9, pages', () => {
  const mx = m.loadMatrix();
  const codes = (d, h) => m.platformLibraryFindings(mx, d, h).map((f) => f.code).sort();

  assert.deepEqual(
    codes([{ name: 'React', version: '16.14.0' }, { name: 'Fluent', version: '9.46.2' }], ['model']),
    [],
  );
  assert.ok(codes([{ name: 'Fluent', version: '9.68.0' }], ['model']).includes('PCF_PLATFORM_LIB_KNOWN_BAD'));
  assert.ok(
    codes([{ name: 'Fluent', version: '8.29.0' }, { name: 'Fluent', version: '9.46.2' }], ['model']).includes(
      'PCF_FLUENT_8_AND_9',
    ),
  );
  assert.ok(codes([{ name: 'React', version: '16.14.0' }], ['model', 'pages']).includes('PCF_PAGES_PLATFORM_LIBRARY'));
  assert.ok(codes([{ name: 'Vue', version: '3.0.0' }], ['model']).includes('PCF_PLATFORM_LIB_UNKNOWN'));
});

test('baseline exclusion severity depends on observed-rejection scope', () => {
  const mx = clone(m.loadMatrix());
  const severity = (matrix) =>
    m.platformLibraryFindings(matrix, [{ name: 'Fluent', version: '9.68.0' }], ['model'])
      .find((finding) => finding.code === 'PCF_PLATFORM_LIB_KNOWN_BAD')
      .severity;

  assert.equal(severity(mx), 'error');
  mx.baselineExclusions[0].scope = 'documented-range';
  assert.equal(severity(mx), 'warning');
});

test('baseline exclusion scope is validated against the explicit allow-list', () => {
  const mx = clone(m.loadMatrix());
  mx.baselineExclusions[0].scope = 'observed-rejetcion';

  const errors = m.validateMatrix(mx);

  assert.ok(errors.some((error) => error.includes('baselineExclusions[0].scope')), errors.join('\n'));
});

test('dependency sets expose the committed lock package versions', () => {
  const mx = m.loadMatrix();
  for (const set of ['standard', 'virtual']) {
    const deps = m.dependencySet(mx, set);
    assert.equal(deps.lockDir, path.join(ROOT, 'lock', set));
    assert.ok(Object.hasOwn(deps.devDependencies, 'pcf-scripts'), `${set}: pcf-scripts missing`);
  }
});

test('dependencySet honors injected fs, path and root dependencies', () => {
  const mx = clone(m.loadMatrix());
  mx.dependencySets.standard.lockDir = 'locks/standard';
  const deps = m.dependencySet(mx, 'standard', {
    root: 'ROOT',
    path: path.posix,
    fs: {
      readFileSync(file) {
        assert.equal(file, 'ROOT/locks/standard/package.json');
        return JSON.stringify({
          dependencies: { react: '16.14.0' },
          devDependencies: { 'pcf-scripts': '1.51.1' },
        });
      },
    },
  });

  assert.equal(deps.lockDir, 'ROOT/locks/standard');
  assert.deepEqual(deps.dependencies, { react: '16.14.0' });
  assert.deepEqual(deps.devDependencies, { 'pcf-scripts': '1.51.1' });
});

test('virtual lock pins React, ReactDOM and Fluent to the matrix baselines', () => {
  const mx = m.loadMatrix();
  const deps = m.dependencySet(mx, 'virtual').dependencies;

  assert.equal(deps.react, mx.platformLibraries.React.recommendedBaseline.version);
  assert.equal(deps['react-dom'], mx.platformLibraries.React.recommendedBaseline.version);
  assert.equal(deps['@fluentui/react-components'], mx.platformLibraries.Fluent.recommendedBaseline.version);
});

test('host policies expose model and pages rules', () => {
  const mx = m.loadMatrix();
  assert.equal(m.hostPolicy(mx, 'model').platformLibraries, true);
  assert.equal(m.hostPolicy(mx, 'pages').platformLibraries, false);
  assert.ok(m.hostPolicy(mx, 'pages').unsupportedPropertyTypes.includes('File'));
});

test('Pages requirements are schema-validated before renderHostsTable consumes them', () => {
  const mx = clone(m.loadMatrix());
  delete mx.hosts.pages.requirements.dataset.siteVersion.source;

  const errors = m.validateMatrix(mx);

  assert.ok(errors.some((error) => error.includes('hosts.pages.requirements.dataset.siteVersion')), errors.join('\n'));
  assert.throws(
    () =>
      m.loadMatrix({
        fs: { readFileSync: () => JSON.stringify(mx) },
        path,
        root: ROOT,
      }),
    /compatibility-matrix\.json: .*hosts\.pages\.requirements\.dataset\.siteVersion/,
  );
});

test('renderHostsTable emits the sync block and pages prerequisites', () => {
  const table = m.renderHostsTable(m.loadMatrix());
  assert.match(table, /<!-- pcf-matrix:begin -->/);
  assert.match(table, /Power Pages/);
  assert.match(table, /useFieldsFromView/);
  assert.match(table, /<!-- pcf-matrix:end -->/);
});

test('renderPlatformLibrariesTable emits exact matrix-derived library rows', () => {
  const mx = clone(m.loadMatrix());
  mx.platformLibraries = {
    React: {
      recommendedBaseline: { version: '1.2.3' },
      documentedDeclarations: [{ version: '1.2.3' }],
      toolingAccepted: [{ min: '1.0.0', max: '1.2.3' }],
    },
    Fluent: {
      recommendedBaseline: { version: '4.5.6' },
      documentedDeclarations: [{ min: '4.0.0', max: '4.5.6' }],
      toolingAccepted: [],
    },
  };
  mx.baselineExclusions = [{ library: 'Fluent', version: '4.7.0', scope: 'observed-rejection' }];

  assert.equal(
    m.renderPlatformLibrariesTable(mx),
    [
      '<!-- pcf-platform-libraries:begin -->',
      '| Library | Recommended baseline | Documented declarations | Tooling accepted | Baseline exclusions |',
      '| --- | --- | --- | --- | --- |',
      '| React | 1.2.3 | 1.2.3 | 1.0.0-1.2.3 | — |',
      '| Fluent | 4.5.6 | 4.0.0-4.5.6 | — | 4.7.0 (observed-rejection) |',
      '<!-- pcf-platform-libraries:end -->',
      '',
    ].join('\n'),
  );
});

test('lock package.json files pin exact versions only', () => {
  for (const set of ['standard', 'virtual']) {
    const pj = JSON.parse(fs.readFileSync(path.join(ROOT, 'lock', set, 'package.json'), 'utf8'));
    for (const [name, v] of Object.entries({ ...(pj.dependencies || {}), ...(pj.devDependencies || {}) })) {
      assert.match(v, /^\d+\.\d+\.\d+$/, `${set}: ${name}@${v} must be exact`);
    }
    assert.ok(fs.existsSync(path.join(ROOT, 'lock', set, 'package-lock.json')), `${set} lockfile missing`);
  }
});

test('lockfiles resolve no minimatch release affected by GHSA-g3hv-75wg-m249', () => {
  // The advisory covers minimatch >= 7.0.0 < 11.0.1 (the fix exists only in 11), while
  // @typescript-eslint/typescript-estree still asks for ^9 or ^10, so the lock package.json pins its
  // copy with an override. minimatch 3.x, used by eslint and jest, is outside the affected range.
  for (const set of ['standard', 'virtual']) {
    const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'lock', set, 'package-lock.json'), 'utf8'));
    const copies = Object.entries(lock.packages).filter(([key]) => /(^|\/)node_modules\/minimatch$/.test(key));
    assert.ok(copies.length > 0, `${set}: no minimatch in the lockfile`);
    for (const [key, entry] of copies) {
      const affected = m.compareVersions(entry.version, '7.0.0') >= 0 && m.compareVersions(entry.version, '11.0.1') < 0;
      assert.equal(affected, false, `${set}: ${key} is ${entry.version}`);
    }
  }
});

test('no file outside the matrix hard-codes a pcf-scripts version', () => {
  const offenders = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (['node_modules', 'vendor', '_vendor-build', 'lock', '.maker-workspace'].includes(e.name)) continue;
      const f = path.join(d, e.name);
      if (e.isDirectory()) {
        walk(f);
      } else if (
        /\.(js|json|tmpl|md)$/.test(e.name)
        && /"pcf-scripts"\s*:\s*"[\^~]?\d/.test(fs.readFileSync(f, 'utf8'))
      ) {
        offenders.push(path.relative(ROOT, f));
      }
    }
  };

  walk(ROOT);
  assert.deepEqual(offenders, []);
});
