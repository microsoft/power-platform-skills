// @test area=support layer=unit kind=behaviour
const assert = require('node:assert/strict');
const test = require('node:test');

const {
  check,
  compareVersions,
  isExactVersion,
  isPublishedVersion,
  newestEligible,
  pinnedVersion,
  publishedVersions,
} = require('../../check-playwright-mcp-update.js');
const { buildMcpArgs } = require('../../../../../../plugins/model-apps/scripts/launch-playwright-mcp.js');

// The registry call is always a stand-in here: the maintainer check needs the network and no test may reach it.
function registry({ versions, stdout = JSON.stringify(versions), stderr = '', status = 0, error } = {}) {
  const calls = [];
  const run = (name, args, options) => {
    calls.push({ name, args, options });
    return { status, stdout, stderr, error };
  };
  run.calls = calls;
  return run;
}

test('the pinned version is what the launcher passes to npx', () => {
  const version = pinnedVersion();
  assert.ok(isExactVersion(version), version);
  assert.equal(buildMcpArgs('chrome')[1], `@playwright/mcp@${version}`);
  assert.equal(pinnedVersion(['-y', '@playwright/mcp@1.2.3-rc.1']), '1.2.3-rc.1');
});

test('only a strict exact version passes: a malformed pre-release, a tag and a range do not', () => {
  for (const good of ['0.0.86', '1.12.3', '0.0.79-alpha-1787869812000', '2.0.0-rc.1', '1.0.0-0', '1.0.0-x.7.z.92']) {
    assert.ok(isExactVersion(good), good);
  }
  for (const bad of [
    '0.0.87-rc.', '0.0.87-', '1.0.0-a..b', '1.0.0-01', '01.0.0', '1.0.00', 'latest', 'next', '', '^0.0.86', '~0.0.86', '>=0.0.86',
    '0.0.x', '0.x', '*', 'v0.0.86', '0.0', '0.0.85 - 0.0.86', '0.0.85 || 0.0.86', ' 0.0.86', '0.0.86 ', '0.0.86extra', '0.0.86+build', null, 86,
  ]) {
    assert.equal(isExactVersion(bad), false, JSON.stringify(bad));
  }
});

test('versions compare by SemVer precedence', () => {
  assert.equal(compareVersions('0.0.9', '0.0.10'), -1);
  assert.equal(compareVersions('0.1.0', '0.0.99'), 1);
  assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
  assert.equal(compareVersions('1.0.0-rc.1', '1.0.0'), -1);
  assert.equal(compareVersions('1.0.0', '1.0.0-rc.1'), 1);
  assert.equal(compareVersions('1.0.0-rc.2', '1.0.0-rc.10'), -1, 'numeric identifiers compare as numbers');
  assert.equal(compareVersions('1.0.0-rc.10', '1.0.0-rc.2'), 1);
  assert.equal(compareVersions('1.0.0-1', '1.0.0-alpha'), -1, 'a numeric identifier is below an alphanumeric one');
  assert.equal(compareVersions('1.0.0-alpha', '1.0.0-beta'), -1);
  assert.equal(compareVersions('1.0.0-alpha', '1.0.0-alpha.1'), -1, 'a shorter list is below a longer one it begins');
  assert.throws(() => compareVersions('latest', '1.0.0'), /not an exact version: latest/);
  assert.throws(() => compareVersions('1.0.0', '^1.0.0'), /not an exact version: \^1\.0\.0/);
  assert.throws(() => compareVersions('1.0.0', '0.0.87-rc.'), /not an exact version: 0\.0\.87-rc\./);
});

test('a registry version with build metadata is listed and compared without it, and hides no other update', () => {
  assert.equal(isExactVersion('0.0.87+build.7'), false, 'the pin itself stays strict');
  assert.equal(isPublishedVersion('0.0.87+build.7'), true);
  assert.equal(isPublishedVersion('0.0.87+'), false);
  assert.equal(compareVersions('1.0.0+a', '1.0.0+b'), 0, 'build metadata does not take part in precedence');
  assert.equal(compareVersions('1.0.1+build.7', '1.0.0'), 1);

  const result = check({ pinned: '0.0.86', run: registry({ versions: ['0.0.85', '0.0.86', '0.0.87+build.7'] }) });
  assert.equal(result.code, 1);
  assert.match(result.message, /0\.0\.87\+build\.7 is published/);
  assert.equal(check({ pinned: '0.0.86', run: registry({ versions: ['0.0.86', '0.0.86+build-7'] }) }).code, 0, 'a hyphen in build metadata does not make a pre-release');
  assert.equal(check({ pinned: '0.0.86', run: registry({ versions: ['0.0.86', '0.0.87-alpha-1+build.7'] }) }).code, 0, 'a pre-release with build metadata is still a pre-release');
});

test('numeric identifiers compare exactly above the largest safe integer', () => {
  assert.equal(compareVersions('1.0.0-9007199254740992', '1.0.0-9007199254740993'), -1);
  assert.equal(compareVersions('1.0.0-9007199254740993', '1.0.0-9007199254740992'), 1);
  assert.equal(compareVersions('1.0.0-9007199254740993', '1.0.0-9007199254740993'), 0);
  assert.equal(compareVersions('9007199254740993.0.0', '9007199254740992.0.0'), 1);
  assert.equal(compareVersions('1.0.0-99', '1.0.0-100'), -1, 'fewer digits is smaller');
  assert.equal(check({ pinned: '1.0.0-9007199254740992', run: registry({ versions: ['1.0.0-9007199254740992', '1.0.0-9007199254740993'] }) }).code, 1);
});

test('the check compares with the published versions, not with the registry latest tag', () => {
  const run = registry({ versions: ['0.0.85', '0.0.86', '0.0.87', '0.0.88-alpha-1'] });
  const result = check({ pinned: '0.0.86', run });
  assert.equal(result.code, 1, 'a version newer than the pin is reported whatever the tags say');
  assert.match(result.message, /pinned to 0\.0\.86; 0\.0\.87 is published/);
  assert.match(result.message, /PLAYWRIGHT_MCP_VERSION/);
  assert.match(result.message, /browser smoke/);
  assert.deepEqual(run.calls.map((call) => [call.name, call.args]), [['npm', ['view', '@playwright/mcp', 'versions', '--json']]]);
});

test('a pin at the newest published release has nothing to update, and pre-releases count only for a pre-release pin', () => {
  const versions = ['0.0.85', '0.0.86', '0.0.87-alpha-1', '0.0.87-alpha-2'];
  const stable = check({ pinned: '0.0.86', run: registry({ versions }) });
  assert.equal(stable.code, 0);
  assert.match(stable.message, /pinned to 0\.0\.86, the newest published release is 0\.0\.86\. Nothing to update/);
  assert.equal(newestEligible(versions, '0.0.87-alpha-1'), '0.0.87-alpha-2');
  assert.equal(check({ pinned: '0.0.87-alpha-1', run: registry({ versions }) }).code, 1);
  assert.equal(check({ pinned: '0.0.87-alpha-2', run: registry({ versions }) }).code, 0);
  assert.equal(check({ pinned: '0.0.90', run: registry({ versions }) }).code, 0, 'a pin ahead of the registry has nothing to update');
});

test('a single published version arrives as a bare string', () => {
  assert.deepEqual(publishedVersions(registry({ stdout: '"0.0.1"\n' })), ['0.0.1']);
});

test('a registry answer that cannot be read exits 2, with one bounded line saying why', () => {
  const answers = [
    registry({ status: 1, stderr: 'npm error code ENOTFOUND\nnpm error network\n' }),
    registry({ status: null, error: new Error('spawn npm ENOENT') }),
    registry({ stdout: '' }),
    registry({ stdout: 'not json\nsecond line' }),
    registry({ stdout: '{"versions":["0.0.86"]}' }),
    registry({ stdout: '[]' }),
    registry({ versions: ['0.0.86', '0.0.87-rc.'] }),
    registry({ versions: ['0.0.86', 87] }),
    registry({ versions: ['latest'] }),
    registry({ stdout: 'x'.repeat(5000) }),
  ];
  for (const run of answers) {
    const result = check({ pinned: '0.0.86', run });
    assert.equal(result.code, 2, result.message);
    assert.ok(result.message.length < 200 && result.message.trimEnd().split('\n').length === 1, result.message);
  }
  assert.match(check({ pinned: '0.0.86', run: registry({ status: 1, stderr: 'npm error code ENOTFOUND\nnpm error network\n' }) }).message, /could not read the registry: npm error code ENOTFOUND/);
  assert.match(check({ pinned: '0.0.86', run: registry({ versions: ['0.0.86', '0.0.87-rc.'] }) }).message, /listed "0\.0\.87-rc\.", which is not a version/);
  assert.match(check({ pinned: 'latest', run: registry({ versions: ['0.0.86'] }) }).message, /"latest" is not an exact version/);
  assert.equal(check({ pinned: '0.0.86', run: registry({ versions: ['0.0.87-alpha-1'] }) }).code, 2, 'no release to compare with');
});
