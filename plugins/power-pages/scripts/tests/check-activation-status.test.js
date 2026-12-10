'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const { resolveSiteIdentity, resolveGovernanceTarget, getWebsites } = require('../check-activation-status');
const { fetchPortalsPaged } = require('../lib/portal-inventory');
const { CLOUD_TO_API } = require('../lib/validation-helpers');
const { checkAuthGovernance } = require('../check-auth-governance');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'check-activation-test-'));
}
const GUID = '11111111-2222-3333-4444-555555555555';
// Fails the test if invoked — used to assert pac pages list is NOT shelled out.
const throwExec = () => { throw new Error('pac pages list must NOT be called'); };

test('non-SPA site resolves identity from .powerpages-site/website.yml and skips PAC list', (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, '.powerpages-site'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.powerpages-site', 'website.yml'), `id: ${GUID}\nname: ContosoEDM\n`);

  const r = resolveSiteIdentity(dir, { execSync: throwExec });
  assert.equal(r.error, undefined);
  assert.equal(r.siteName, 'ContosoEDM');
  assert.equal(r.websiteRecordId, GUID);
  assert.equal(r.source, 'website.yml');
  assert.equal(r.usedPacList, false, 'non-SPA site must NOT shell out to pac pages list');
});

test('declarative website.yml with an inline comment is parsed cleanly', (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, '.powerpages-site'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.powerpages-site', 'website.yml'), `id: ${GUID}  # site guid\nname: ContosoEDM\n`);

  const r = resolveSiteIdentity(dir, { execSync: throwExec });
  assert.equal(r.websiteRecordId, GUID, 'inline comment must not corrupt the GUID');
});

test('SPA site with websiteRecordId in config: resolves from config, skips pac pages list', (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'powerpages.config.json'), JSON.stringify({ siteName: 'ContosoSPA', websiteRecordId: GUID }));

  const r = resolveSiteIdentity(dir, { execSync: throwExec });
  assert.equal(r.siteName, 'ContosoSPA');
  assert.equal(r.websiteRecordId, GUID);
  assert.equal(r.source, 'config');
  assert.equal(r.usedPacList, false);
});

test('SPA site WITHOUT websiteRecordId: falls back to pac pages list to find the GUID', (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'powerpages.config.json'), JSON.stringify({ siteName: 'ContosoSPA' }));

  const fakePac = () => `Website Name        Website Record ID\n----------  ----------\nContosoSPA   ${GUID}\n`;
  const r = resolveSiteIdentity(dir, { execSync: fakePac });
  assert.equal(r.siteName, 'ContosoSPA');
  assert.equal(r.websiteRecordId, GUID);
  assert.equal(r.usedPacList, true, 'SPA site without a GUID must consult pac pages list');
});

test('governance SPA identity uses local website metadata before a name-based PAC fallback and rejects conflicts', (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, '.powerpages-site'));
  fs.writeFileSync(path.join(dir, '.powerpages-site', 'website.yml'), `id: ${GUID}\nname: Contoso\n`);
  const config = path.join(dir, 'powerpages.config.json');
  fs.writeFileSync(config, JSON.stringify({ siteName: 'Contoso' }));
  const resolved = resolveSiteIdentity(dir, { execSync: throwExec }, { strictIdentity: true });
  assert.equal(resolved.websiteRecordId, GUID);
  assert.equal(resolved.usedPacList, false);
  fs.writeFileSync(config, JSON.stringify({ siteName: 'Contoso', websiteRecordId: '22222222-2222-4222-8222-222222222222' }));
  assert.match(resolveSiteIdentity(dir, { execSync: throwExec }, { strictIdentity: true }).error, /different website records/);
  assert.equal(resolveSiteIdentity(dir, { execSync: throwExec }).websiteRecordId,
    '22222222-2222-4222-8222-222222222222', 'normal activation keeps config precedence');
  fs.writeFileSync(config, JSON.stringify({ siteName: 'Contoso' }));
  const legacy = resolveSiteIdentity(dir, { execSync: () => `Contoso ${GUID}\n` });
  assert.equal(legacy.websiteRecordId, GUID);
  assert.equal(legacy.usedPacList, true, 'normal activation retains its PAC fallback');
});

test('neither marker present: returns a "Site name not found" error (no crash)', (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const r = resolveSiteIdentity(dir, { execSync: throwExec });
  assert.match(r.error, /Site name not found/);
  assert.match(r.error, /website\.yml/);
});

test('malformed powerpages.config.json: returns a parse error (does not throw)', (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'powerpages.config.json'), '{not valid json,,,');
  const r = resolveSiteIdentity(dir, { execSync: throwExec });
  assert.match(r.error, /Failed to parse/);
});

test('pac pages list failure is non-fatal: identity returns with null websiteRecordId', (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'powerpages.config.json'), JSON.stringify({ siteName: 'ContosoSPA' }));
  const r = resolveSiteIdentity(dir, { execSync: () => { throw new Error('pac not installed'); } });
  assert.equal(r.siteName, 'ContosoSPA');
  assert.equal(r.websiteRecordId, null);
  assert.equal(r.usedPacList, true);
});

const tenantId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const envId = '11111111-1111-4111-8111-111111111111';
const hostId = '22222222-2222-4222-8222-222222222222';
const recordId = '33333333-3333-4333-8333-333333333333';
const otherId = '44444444-4444-4444-8444-444444444444';
const environmentUrl = 'https://contoso.crm.dynamics.com/';
const target = { projectRoot: process.cwd(), envId, tenantId };

function targetHarness(pages = [{ value: [] }], overrides = {}) {
  const calls = [];
  const waits = [];
  const context = {
    tenantId, environmentId: envId, apiHost: CLOUD_TO_API.Public,
    baseUrl: `${CLOUD_TO_API.Public}/powerpages/environments/${envId}`,
    token: `header.${Buffer.from(JSON.stringify({ tid: tenantId, private: 'TOKEN_CANARY' })).toString('base64url')}.signature`,
  };
  let destinations = 0;
  const dependencies = {
    resolveContext: () => context,
    getPacAuthInfo: () => ({ environmentId: envId, cloud: 'Public' }),
    getEnvironmentUrl: () => environmentUrl,
    resolveSiteIdentity: () => ({ websiteRecordId: recordId, siteName: 'Contoso' }),
    readReceipt: () => null,
    verifyDestination: () => { destinations++; return true; },
    sleep: async (ms) => waits.push(ms),
    fetchPortalsPaged: (ctx) => fetchPortalsPaged(ctx, {
      request: async (args) => {
        calls.push(args);
        const page = pages[Math.min(calls.length - 1, pages.length - 1)];
        return page.ok === false ? page : { ok: true, body: page };
      },
    }),
    ...overrides,
  };
  return { context, calls, waits, dependencies, get destinations() { return destinations; } };
}

test('legacy activation inventory follows pagination and retains its camelCase output contract', async () => {
  let calls = 0;
  const sites = await getWebsites(CLOUD_TO_API.Public, 'TOKEN_CANARY', envId, {
    request: async ({ context, query }) => {
      assert.equal(context.baseUrl, `${CLOUD_TO_API.Public}/powerpages/environments/${envId}`);
      calls++;
      return { ok: true, body: query.skip
        ? { value: [{ Id: hostId, WebsiteRecordId: recordId, Name: 'Contoso' }] }
        : { value: [], nextLink: '?skip=10' } };
    },
  });
  assert.equal(calls, 2);
  assert.equal(sites[0].id, hostId);
  assert.equal(sites[0].websiteRecordId, recordId);
  assert.equal(sites[0].name, 'Contoso');
  for (const request of [
    async () => ({ ok: false, statusCode: 403 }),
    async () => ({ ok: true, body: {} }),
    async () => { throw new Error('PRIVATE_API_ERROR'); },
  ]) {
    assert.equal(await getWebsites(CLOUD_TO_API.Public, 'token', envId, { request }), null);
  }
});

test('normal activation tolerates unrelated empty metadata while governance inventory remains strict', async () => {
  for (const unrelated of [
    { id: otherId, websiteRecordId: '' },
    { id: otherId, websiteRecordId: otherId, websiteUrl: '' },
    { id: hostId, websiteRecordId: otherId },
  ]) {
    const request = async () => ({ ok: true, body: { value: [
      unrelated, { id: hostId, websiteRecordId: recordId, name: 'Contoso' },
    ] } });
    const sites = await getWebsites(CLOUD_TO_API.Public, 'token', envId, { request });
    assert.equal(sites.find((site) => site.websiteRecordId === recordId).id, hostId);
    assert.ok((await fetchPortalsPaged({}, { request })).error);
  }
  const request = async () => ({
    ok: true, body: { value: [{ id: hostId, websiteRecordId: recordId }], nextLink: '?skip=0' },
  });
  assert.equal(await getWebsites(CLOUD_TO_API.Public, 'token', envId, { request }), null,
    'tolerant records must not authorize incomplete pagination');
});

test('default activation CLI reports a live target despite unrelated empty metadata and conflicting local YAML', (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, '.powerpages-site'));
  fs.writeFileSync(path.join(dir, 'powerpages.config.json'),
    JSON.stringify({ siteName: 'Contoso', websiteRecordId: recordId }));
  fs.writeFileSync(path.join(dir, '.powerpages-site', 'website.yml'),
    `id: ${otherId}\nname: Old Site\n`);
  const preload = path.join(dir, 'preload.cjs');
  // Stub only CLI credentials and HTTP reads; execute the real default CLI,
  // identity resolution, pagination, matching, and JSON output without cloud calls.
  fs.writeFileSync(preload, `
    const Module = require('node:module');
    const original = Module._load;
    Module._load = function (name, ...args) {
      const loaded = original.call(this, name, ...args);
      if (name === './lib/validation-helpers') return {
        ...loaded,
        getPacAuthInfo: () => ({ environmentId: '${envId}', cloud: 'Public' }),
        getAuthToken: () => 'OFFLINE_TEST_TOKEN',
      };
      if (name === './power-platform-api') return {
        ...loaded,
        request: async ({ query }) => ({ ok: true, body: query.skip
          ? { value: [{ id: '${hostId}', websiteRecordId: '${recordId}',
              name: 'Contoso', websiteUrl: 'https://contoso.powerappsportals.com/' }] }
          : { value: [{ id: '${otherId}', websiteRecordId: '', websiteUrl: '' }],
              nextLink: '?skip=10' } }),
      };
      return loaded;
    };
  `);
  const child = spawnSync(process.execPath, [
    '--require', preload, path.join(__dirname, '..', 'check-activation-status.js'),
    '--projectRoot', dir,
  ], { encoding: 'utf8', timeout: 15000 });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(JSON.parse(child.stdout), {
    activated: true, siteName: 'Contoso', websiteRecordId: recordId,
    websiteUrl: 'https://contoso.powerappsportals.com/', websiteHostId: hostId,
  });
});

test('governance resolver rejects conflicting config and YAML before reading inventory', async (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, '.powerpages-site'));
  fs.writeFileSync(path.join(dir, 'powerpages.config.json'),
    JSON.stringify({ siteName: 'Contoso', websiteRecordId: recordId }));
  fs.writeFileSync(path.join(dir, '.powerpages-site', 'website.yml'), `id: ${otherId}\nname: Contoso\n`);
  const h = targetHarness([], { resolveSiteIdentity });
  const result = await resolveGovernanceTarget({ ...target, projectRoot: dir }, h.dependencies);
  assert.equal(result.outcome, 'conflict');
  assert.equal(h.calls.length, 0);
});

test('governance resolver finds the exact website on a later inventory page without name matching', async () => {
  const h = targetHarness([
    { value: [{ id: otherId, name: 'Contoso', websiteRecordId: otherId }], nextLink: '?skip=10' },
    { value: [{ Id: hostId, WebsiteRecordId: recordId, WebsiteUrl: 'https://www.contoso.com/' }] },
  ]);
  const result = await resolveGovernanceTarget(target, h.dependencies);
  assert.equal(result.outcome, 'portal');
  assert.equal(result.portalId, hostId);
  assert.equal(result.websiteRecordId, recordId);
  assert.equal(h.calls.length, 2);
  assert.equal(h.destinations, 0, 'matching host inventory already establishes the destination record');
  assert.doesNotMatch(JSON.stringify(result), /TOKEN_CANARY|signature|baseUrl/);
});

test('matching runtime hosts repeated within and across pages resolve once in strict inventory', async () => {
  const repeatedHostId = 'abcdefab-1234-4567-89ab-000000000001';
  const site = { id: repeatedHostId, websiteRecordId: recordId, websiteUrl: 'https://www.contoso.com/' };
  const pages = [
    { value: [site, { ...site }], nextLink: '?skip=10' },
    { value: [{ Id: repeatedHostId.toUpperCase(), WebsiteRecordId: recordId, WebsiteUrl: 'HTTPS://WWW.CONTOSO.COM/' }] },
  ];
  const inventoryHarness = targetHarness(pages);
  const inventory = await inventoryHarness.dependencies.fetchPortalsPaged(inventoryHarness.context);
  assert.equal(inventory.error, undefined);
  assert.deepEqual(inventory.portals.map((portal) => portal.portalId), [repeatedHostId]);

  const h = targetHarness(pages);
  const result = await resolveGovernanceTarget(target, h.dependencies);
  assert.equal(result.outcome, 'portal');
  assert.equal(result.portalId, repeatedHostId);
  assert.equal(result.websiteRecordId, recordId);
  assert.deepEqual(h.calls.map((call) => call.query.skip), [undefined, '10']);
  assert.equal(h.destinations, 0);
});

test('conflicting repeated host identities reject the page without exposing its other records', async () => {
  const site = { id: hostId, websiteRecordId: recordId, websiteUrl: 'https://www.contoso.com/' };
  for (const change of [
    { websiteRecordId: otherId },
    { websiteUrl: 'https://other.contoso.com/' },
  ]) {
    const pages = [
      { value: [site], nextLink: '?skip=10' },
      { value: [{ id: otherId, websiteRecordId: otherId }, { ...site, ...change }] },
    ];
    const inventoryHarness = targetHarness(pages);
    const inventory = await inventoryHarness.dependencies.fetchPortalsPaged(inventoryHarness.context);
    assert.match(inventory.error, /conflicting records.*incomplete/);
    assert.deepEqual(inventory.portals.map((portal) => portal.portalId), [hostId]);
    const h = targetHarness(pages);
    const result = await resolveGovernanceTarget(target, h.dependencies);
    assert.equal(result.outcome, 'unavailable');
    assert.equal(result.allowed, false);
    assert.equal(h.destinations, 0);
  }
});

test('distinct runtime hosts on separate pages still conflict when they match one website', async () => {
  const h = targetHarness([
    { value: [{ id: hostId, websiteRecordId: recordId }], nextLink: '?skip=10' },
    { value: [{ id: otherId, websiteRecordId: recordId }] },
  ]);
  const result = await resolveGovernanceTarget(target, h.dependencies);
  assert.equal(result.outcome, 'conflict');
  assert.equal(result.canContinue, false);
  assert.match(result.message, /Multiple runtime hosts/);
  assert.equal(h.calls.length, 2);
});

test('governance rejects PAC name-derived identities for similarly named sites and duplicate names', async (t) => {
  const dir = tempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'powerpages.config.json'), JSON.stringify({ siteName: 'Contoso' }));
  for (const firstName of ['Contoso Copy', 'Contoso']) {
    const h = targetHarness([{ value: [{ id: hostId, websiteRecordId: otherId }] }], {
      resolveSiteIdentity: (root) => resolveSiteIdentity(root, {
        execSync: () => `Website Name  Website Record ID\n${firstName}  ${otherId}\nContoso  ${recordId}\n`,
      }),
    });
    const result = await resolveGovernanceTarget({ ...target, projectRoot: dir }, h.dependencies);
    assert.equal(result.outcome, 'unavailable');
    assert.equal(result.reason, 'HostIdentityUnresolved');
    assert.equal(result.continuation, 'local-only');
    assert.equal(h.calls.length, 0);
    assert.equal(h.destinations, 0);
  }
});

test('confirmed environment URL and fresh PAC environment/cloud must agree before discovery, even without a receipt', async () => {
  for (const change of [
    { getEnvironmentUrl: () => 'https://other.crm.dynamics.com/' },
    { getPacAuthInfo: () => ({ environmentId: otherId, cloud: 'Public' }) },
    { getPacAuthInfo: () => ({ environmentId: envId, cloud: 'UsGov' }) },
    { getPacAuthInfo: () => ({ environmentId: envId, cloud: 'Unknown' }) },
    { getPacAuthInfo: () => ({ environmentId: otherId, cloud: 'Public' }),
      getEnvironmentUrl: () => { throw new Error('URL lookup must not hide an observed environment mismatch'); } },
  ]) {
    let identities = 0;
    let receipts = 0;
    const h = targetHarness([], {
      ...change,
      resolveSiteIdentity: () => { identities++; return { websiteRecordId: recordId }; },
      readReceipt: () => { receipts++; return null; },
    });
    const result = await resolveGovernanceTarget({ ...target, environmentUrl }, h.dependencies);
    assert.equal(result.outcome, 'conflict');
    assert.equal(result.canContinue, false);
    assert.equal(identities, 0);
    assert.equal(receipts, 0);
    assert.equal(h.calls.length, 0);
    assert.equal(h.destinations, 0);
  }
  const h = targetHarness();
  const result = await resolveGovernanceTarget({
    ...target, environmentUrl: 'https://CONTOSO.crm.dynamics.com',
  }, h.dependencies);
  assert.equal(result.outcome, 'environment');
  assert.equal(h.calls.length, 1);
});

test('unavailable PAC destination evidence permits local preparation only and never leaks CLI errors', async () => {
  for (const change of [
    { getPacAuthInfo: () => null },
    { getEnvironmentUrl: () => null },
    { getEnvironmentUrl: () => { throw new Error('PRIVATE_CLI_OUTPUT'); } },
  ]) {
    const h = targetHarness([], change);
    const result = await resolveGovernanceTarget({ ...target, environmentUrl }, h.dependencies);
    assert.equal(result.outcome, 'unavailable');
    assert.equal(result.continuation, 'local-only');
    assert.equal(h.calls.length, 0);
    assert.equal(h.destinations, 0);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE_CLI_OUTPUT|TOKEN_CANARY/);
  }
});

test('complete host absence selects environment scope only after destination verification', async () => {
  const h = targetHarness();
  const result = await resolveGovernanceTarget(target, h.dependencies);
  assert.equal(result.outcome, 'environment');
  assert.equal(result.portalId, null);
  assert.equal(h.destinations, 1);
  h.dependencies.verifyDestination = () => false;
  assert.equal((await resolveGovernanceTarget(target, h.dependencies)).outcome, 'conflict');
  h.dependencies.verifyDestination = () => { throw new Error('PRIVATE_CLI_OUTPUT'); };
  const failed = await resolveGovernanceTarget(target, h.dependencies);
  assert.equal(failed.outcome, 'unavailable');
  assert.equal(failed.continuation, 'local-only');
  assert.doesNotMatch(JSON.stringify(failed), /PRIVATE_CLI_OUTPUT/);
});

test('both prospective scopes remain local-only when login is missing; observed mismatches still conflict', async () => {
  for (const receipt of [null, { status: 'Activated', environmentId: envId, websiteRecordId: recordId }]) {
    const h = targetHarness([], { readReceipt: () => receipt, resolveContext: () => ({ error: 'az login required' }) });
    const result = await resolveGovernanceTarget(target, h.dependencies);
    assert.equal(result.outcome, 'unavailable');
    assert.equal(result.reason, 'AuthenticationUnavailable');
    assert.equal(result.continuation, 'local-only');
    assert.equal(h.calls.length, 0);
    h.dependencies.resolveContext = () => ({ error: 'az login required', environmentId: otherId });
    assert.equal((await resolveGovernanceTarget(target, h.dependencies)).outcome, 'conflict');
  }
});

test('resolver rejects malformed credentials and target/cloud drift before inventory reads', async () => {
  for (const change of [
    { tenantId: 'invalid' }, { environmentId: otherId }, { token: 'invalid' },
    { apiHost: 'https://wrong.example.com' }, { baseUrl: 'https://wrong.example.com' },
  ]) {
    const h = targetHarness();
    Object.assign(h.context, change);
    const result = await resolveGovernanceTarget(target, h.dependencies);
    assert.equal(result.outcome, 'conflict');
    assert.equal(h.calls.length, 0);
  }
});

test('Azure account or token tenant mismatch permits local preparation only, with no discovery reads', async () => {
  for (const change of [
    { tenantId: otherId },
    { token: `header.${Buffer.from(JSON.stringify({ tid: otherId })).toString('base64url')}.signature` },
  ]) {
    const h = targetHarness();
    Object.assign(h.context, change);
    const result = await resolveGovernanceTarget({ ...target, environmentUrl }, h.dependencies);
    assert.equal(result.outcome, 'unavailable');
    assert.equal(result.reason, 'AuthenticationTenantMismatch');
    assert.equal(result.continuation, 'local-only');
    assert.equal(result.allowed, false);
    assert.equal(result.canContinue, true);
    assert.equal(h.calls.length, 0);
    assert.equal(h.destinations, 0);
    assert.doesNotMatch(JSON.stringify(result), /TOKEN_CANARY|signature/);
    const deployment = await resolveGovernanceTarget({ ...target, environmentUrl }, h.dependencies);
    assert.equal(deployment.outcome, 'unavailable', 'fresh deployment resolution cannot authorize upload');
    Object.assign(h.context, targetHarness().context);
    assert.equal((await resolveGovernanceTarget({ ...target, environmentUrl }, h.dependencies)).outcome,
      'environment', 'corrected authentication permits fresh destination resolution');
  }
});

test('destination conflicts take precedence over an Azure tenant mismatch', async () => {
  for (const changes of [
    { context: { environmentId: otherId } },
    { context: { apiHost: 'https://wrong.example.com' } },
    { context: { baseUrl: 'https://wrong.example.com' } },
    { dependencies: { getPacAuthInfo: () => ({ environmentId: otherId, cloud: 'Public' }) } },
    { dependencies: { getPacAuthInfo: () => ({ environmentId: envId, cloud: 'UsGov' }) } },
    { dependencies: { getEnvironmentUrl: () => 'https://other.crm.dynamics.com/' } },
    { context: { token: 'invalid' } },
  ]) {
    const h = targetHarness([], changes.dependencies);
    Object.assign(h.context, { tenantId: otherId }, changes.context);
    const result = await resolveGovernanceTarget({ ...target, environmentUrl }, h.dependencies);
    assert.equal(result.outcome, 'conflict');
    assert.equal(result.canContinue, false);
    assert.equal(h.calls.length, 0);
    assert.equal(h.destinations, 0);
  }
});

test('a matching successful receipt with a host skips inventory but still verifies the destination', async () => {
  const receipt = {
    status: 'AlreadyActivated', environmentId: envId, websiteRecordId: recordId,
    websiteHostId: hostId, siteUrl: 'https://www.contoso.com/',
  };
  const h = targetHarness([], { readReceipt: () => receipt });
  assert.equal((await resolveGovernanceTarget(target, h.dependencies)).portalId, hostId);
  assert.equal(h.calls.length, 0);
  assert.equal(h.destinations, 1);
  receipt.websiteRecordId = otherId;
  assert.equal((await resolveGovernanceTarget(target, h.dependencies)).outcome, 'conflict');
  receipt.websiteRecordId = recordId;
  receipt.websiteHostId = recordId;
  assert.equal((await resolveGovernanceTarget(target, h.dependencies)).outcome, 'conflict');
});

test('changing environments resolves the selected destination instead of reusing or rejecting the old receipt', async () => {
  for (const status of ['Activated', 'AlreadyActivated']) {
    for (const scope of ['portal', 'environment']) {
      const receipt = {
        status, environmentId: otherId, websiteRecordId: GUID,
        environmentUrl: 'https://old.crm.dynamics.com/',
        websiteHostId: '55555555-5555-4555-8555-555555555555',
        siteUrl: 'https://old.contoso.com/',
      };
      const websiteUrl = 'https://new.contoso.com/';
      const h = targetHarness([{ value: scope === 'portal'
        ? [{ id: hostId, websiteRecordId: recordId, websiteUrl }] : [] }],
      { readReceipt: () => receipt });
      const result = await resolveGovernanceTarget({ ...target, environmentUrl }, h.dependencies);
      assert.equal(result.outcome, scope);
      assert.equal(result.portalId, scope === 'portal' ? hostId : null);
      assert.equal(result.websiteUrl, scope === 'portal' ? websiteUrl : null);
      assert.equal(result.websiteRecordId, recordId);
      assert.equal(h.calls.length, 1, 'a receipt from another environment must not bypass fresh inventory');
      assert.equal(h.destinations, scope === 'environment' ? 1 : 0);
      assert.ok(h.calls.every(({ context }) => context.environmentId === envId));
    }
  }
});

test('an unrelated activation receipt cannot authorize incomplete inventory or a missing destination record', async () => {
  const receipt = { status: 'Activated', environmentId: otherId, websiteRecordId: recordId };
  const incomplete = targetHarness([{
    value: [{ id: hostId, websiteRecordId: recordId }], nextLink: '#?skip=10',
  }], { readReceipt: () => receipt });
  const result = await resolveGovernanceTarget(target, incomplete.dependencies);
  assert.equal(result.outcome, 'unavailable');
  assert.equal(result.continuation, 'local-only');
  assert.equal(incomplete.calls.length, 1);
  assert.equal(incomplete.destinations, 0);
  const missing = targetHarness([{ value: [] }], {
    readReceipt: () => receipt, verifyDestination: () => false,
  });
  assert.equal((await resolveGovernanceTarget(target, missing.dependencies)).outcome, 'conflict');
  assert.equal(missing.calls.length, 1);
});

test('receipt applicability does not weaken malformed-receipt or same-environment conflict checks', async () => {
  const receipt = {
    status: 'Activated', environmentId: envId, websiteRecordId: recordId,
    environmentUrl, siteUrl: 'https://www.contoso.com/',
  };
  for (const change of [
    { environmentId: 'invalid' },
    { environmentId: otherId, websiteRecordId: 'invalid' },
    { websiteRecordId: otherId },
    { environmentUrl: 'https://other.crm.dynamics.com/' },
    { siteUrl: 'https://other.contoso.com/' },
  ]) {
    const h = targetHarness([], { readReceipt: () => ({ ...receipt, ...change }) });
    const result = await resolveGovernanceTarget({
      ...target, environmentUrl, websiteUrl: receipt.siteUrl,
    }, h.dependencies);
    assert.equal(result.outcome, 'conflict');
    assert.equal(h.calls.length, 0);
  }
});

test('legacy receipts recover host IDs from inventory and cannot authorize environment fallback after host loss', async () => {
  const receipt = { status: 'Activated', environmentId: envId, websiteRecordId: recordId };
  const h = targetHarness([{ value: [{ id: hostId, websiteRecordId: recordId }] }], { readReceipt: () => receipt });
  assert.equal((await resolveGovernanceTarget(target, h.dependencies)).outcome, 'portal');
  const missing = targetHarness([{ value: [] }], { readReceipt: () => receipt });
  assert.equal((await resolveGovernanceTarget(target, missing.dependencies)).outcome, 'conflict');
  assert.equal(missing.destinations, 0);
});

test('non-object or unreadable receipts cannot establish absent activation', async () => {
  for (const readReceipt of [
    () => [], () => 'invalid',
    () => { throw new Error('PRIVATE_RECEIPT_DATA'); },
  ]) {
    const h = targetHarness([{ value: [] }], { readReceipt });
    const result = await resolveGovernanceTarget(target, h.dependencies);
    assert.equal(result.outcome, 'conflict');
    assert.equal(h.calls.length, 0);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE_RECEIPT_DATA/);
  }
});

test('ambiguous records, conflicting URLs, and incomplete record identities cannot resolve a target', async () => {
  for (const [sites, extra, outcome] of [
    [[{ id: hostId, websiteRecordId: recordId }, { id: otherId, websiteRecordId: recordId }], {}, 'conflict'],
    [[{ id: hostId, websiteRecordId: recordId, websiteUrl: 'https://other.contoso.com/' }], { websiteUrl: 'https://www.contoso.com/' }, 'conflict'],
    [[{ id: hostId, websiteRecordId: otherId, websiteUrl: 'https://www.contoso.com/' }], { websiteUrl: 'https://www.contoso.com/' }, 'conflict'],
    [[{ id: hostId }], {}, 'unavailable'],
    [[{ id: recordId, websiteRecordId: recordId }], {}, 'conflict'],
  ]) {
    const h = targetHarness([{ value: sites }]);
    assert.equal((await resolveGovernanceTarget({ ...target, ...extra }, h.dependencies)).outcome, outcome);
  }
});

test('inventory retries are bounded, discard partial pages, and exclude permission/malformed failures', async () => {
  for (const [pages, attempts, outcome] of [
    [[{ ok: false, statusCode: 503 }], 3, 'unavailable'],
    [[{ ok: false, statusCode: 403 }], 1, 'unavailable'],
    [[{ value: [{ id: hostId, Id: otherId }] }], 1, 'unavailable'],
    [[{ value: [{ id: hostId }], nextLink: '#?skip=10' }], 1, 'unavailable'],
    [[{ value: [{ id: otherId, websiteRecordId: otherId }], nextLink: '?skip=10' },
      { ok: false, statusCode: 503 }, { value: [] }], 3, 'environment'],
  ]) {
    const h = targetHarness(pages);
    const result = await resolveGovernanceTarget(target, h.dependencies);
    assert.equal(result.outcome, outcome);
    assert.equal(h.calls.length, attempts);
    assert.deepEqual(h.waits, attempts === 3 && outcome === 'unavailable' ? [500, 1000]
      : outcome === 'environment' ? [500] : []);
    if (outcome === 'environment') assert.equal(h.calls[2].query.skip, undefined);
  }
});

test('resolved scopes feed the actual checker; environment 404 warns while verified restrictions still stop', async () => {
  for (const scope of ['portal', 'environment']) {
    for (const blocked of [false, true]) {
      const h = targetHarness([{ value: scope === 'portal' ? [{ id: hostId, websiteRecordId: recordId }] : [] }]);
      const resolved = await resolveGovernanceTarget(target, h.dependencies);
      assert.equal(resolved.outcome, scope);
      const paths = [];
      const decision = await checkAuthGovernance({ ...resolved, providers: ['facebook'] }, {
        resolveContext: () => h.context,
        request: async ({ path }) => {
          paths.push(path);
          if (blocked && path.endsWith('/EnableExternalAuthProviders')) return { ok: true, statusCode: 200, body: scope === 'portal' ? false : 'None' };
          return scope === 'environment'
            ? { ok: false, statusCode: 404 }
            : { ok: true, statusCode: 200, body: true };
        },
      });
      assert.equal(decision.canContinue, !blocked);
      assert.equal(decision.allowed, scope === 'portal' && !blocked);
      assert.ok(paths.every((path) => path.startsWith(scope === 'portal' ? `/websites/${hostId}/governance/` : '/governance/')));
    }
  }
});
