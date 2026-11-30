'use strict'; // @test area=build layer=entry kind=transition
// What the build command does today, on the route it runs on, when the two reads it makes before anything else go wrong: the identity
// check (a WhoAmI GET, lib/dataverse-auth.js preflightAuth) and the read of the organization's provisioned languages. These pins are
// the words and the halts a second route must reproduce byte for byte — and, as much, the failures that must NOT halt a build.
//
// The command, its identity check and its language resolution are the real ones; only the request under them, the token and the Azure
// CLI identity are doubles, so no `az` is run and nothing is sent.
const test = require('node:test');
const assert = require('node:assert');
const { appFolder, command, settle, ENV } = require('./helpers/build-command-harness.js');
const { preflightAuth, readProvisionedLanguages } = require('../lib/dataverse-auth.js');
const realEntityProvision = require('../lib/entity-provision.js');
const { useOldRouteSeam } = require('./helpers/old-route-seam.js');
useOldRouteSeam('on the engine host its first failure is: a WhoAmI that throws, or that answers any other failure status, does not halt: the build warns and goes on');

const SPEC = {
  schemaVersion: 2,
  solution: { uniqueName: 'contoso', publisherPrefix: 'contoso' },
  app: { name: 'Bootstrap Probe' },
  entities: [{ schemaName: 'contoso_order', primaryAttribute: { schemaName: 'contoso_name' }, columns: [] }],
  appShell: { areas: [{ label: 'Main', groups: [{ label: 'Main', subAreas: [] }] }] },
};
const IDENTITY = { user: 'maker@contoso.onmicrosoft.com', tenantId: '00000000-0000-0000-0000-000000000000' };

// The identity check over `answer`, a double of the request it sends: a response, or a throw. `sent` counts the WhoAmI GETs.
function identityCheck(answer, sent) {
  return () => preflightAuth(ENV, {
    identityOnSuccess: false, getToken: () => 'token', azIdentity: () => IDENTITY,
    request: async (origin, method, path) => { sent.push(`${method} ${path}`); return answer(); },
  });
}

async function build(answer, { spec = SPEC, language } = {}) {
  const sent = [];
  const run = command(appFolder(spec), { auth: identityCheck(answer, sent), ...(language ? { modules: language } : {}) });
  const out = await settle(run);
  return { run, out, sent, stderr: run.cli.stderrText() };
}

test('a WhoAmI answered 401 halts the build before the language read, with the rejected identity named', async () => {
  const { run, out, sent } = await build(() => ({ status: 401, headers: {} }));
  assert.deepStrictEqual(sent, ['GET WhoAmI'], 'one WhoAmI GET');
  assert.deepStrictEqual(run.calls, ['auth'], 'nothing after the identity check ran');
  assert.strictEqual(out.exitCode, 1);
  assert.strictEqual(run.printed.ok, false);
  assert.deepStrictEqual(run.printed.payload, { ok: false, error:
    `Dataverse rejected the Azure CLI token for ${ENV} (WhoAmI returned 401). The token is being issued to '${IDENTITY.user}' in tenant ${IDENTITY.tenantId}. `
    + 'The most likely cause is that these scripts authenticate through the ACTIVE Azure CLI account rather than '
    + `the selected PAC profile, so \`pac org who\` can succeed while this fails — run \`az login --tenant <the tenant that owns ${ENV}>\` and retry. `
    + 'A revoked token or a disabled account would also land here.' });
});

test('a WhoAmI answered 401 with a claims challenge halts the build, naming the challenge', async () => {
  const challenge = 'Bearer error="insufficient_claims", claims="e30="';
  const { run, sent } = await build(() => ({ status: 401, headers: { 'www-authenticate': challenge } }));
  assert.deepStrictEqual(sent, ['GET WhoAmI']);
  assert.deepStrictEqual(run.calls, ['auth']);
  assert.deepStrictEqual(run.printed.payload, { ok: false, error:
    `Dataverse returned a CLAIMS CHALLENGE for ${ENV} (401 with \`${challenge}\`). This is a `
    + 'Conditional Access / CAE requirement, not a wrong-tenant problem — re-authenticate so the requested claims '
    + 'are satisfied (for example an interactive `az login`); switching tenant will not help.' });
});

test('a WhoAmI that throws, or that answers any other failure status, does not halt: the build warns and goes on', async () => {
  const cases = [
    ['a transport failure', () => { throw new Error('socket hang up'); }, `⚠ the identity check could not reach ${ENV}: socket hang up\n`],
    ['403 with the server message', () => ({ status: 403, data: { error: { message: 'The user is not a member of the organization.' } } }),
      `⚠ the identity check against ${ENV} returned HTTP 403 — The user is not a member of the organization., which is not an `
      + 'authentication failure — proceeding anyway; if the run then fails, investigate that response rather than the Azure CLI tenant.\n'],
    ['503', () => ({ status: 503, data: '' }),
      `⚠ the identity check against ${ENV} returned HTTP 503, which is not an `
      + 'authentication failure — proceeding anyway; if the run then fails, investigate that response rather than the Azure CLI tenant.\n'],
  ];
  for (const [what, answer, warning] of cases) {
    const { run, out, sent, stderr } = await build(answer);
    assert.deepStrictEqual(sent, ['GET WhoAmI'], what);
    assert.ok(stderr.startsWith(warning), `${what}: the warning, first on stderr`);
    assert.deepStrictEqual(run.calls.filter((c, i, a) => a.indexOf(c) === i).slice(0, 4), ['auth', 'language', 'sdk', 'engine'], `${what}: the build went on`);
    assert.strictEqual(out.exitCode, 0, what);
    assert.strictEqual(run.printed.ok, true, what);
  }
});

test('the provisioned languages are read only for an explicit language, and a failed read does not halt the build', async () => {
  // The real language resolution, over an organization whose base language reads as 1033 and a provisioned-languages read that fails.
  const languageOver = (failure, probes) => ({ './lib/entity-provision.js': { ...realEntityProvision,
    resolveAuthoringLanguage: (args) => realEntityProvision.resolveAuthoringLanguage({ ...args, readOrg: async () => 1033,
      provisionedLanguages: () => { probes.push('RetrieveProvisionedLanguages'); return readProvisionedLanguages(ENV, failure); } }) } });
  const ok = () => ({ status: 200, data: { UserId: 'u' } });

  const none = [];
  const plain = await build(ok, { language: languageOver(async () => { throw new Error('unreachable'); }, none) });
  assert.strictEqual(plain.run.printed.ok, true);
  assert.deepStrictEqual(none, [], 'no explicit language: the provisioned languages are not read');

  for (const [what, failure] of [['a throwing read', async () => { throw new Error('socket hang up'); }], ['a 500', async () => ({ status: 500, data: {} })]]) {
    const probes = [];
    const { run, out } = await build(ok, { spec: { ...SPEC, languageCode: 1036 }, language: languageOver(failure, probes) });
    assert.deepStrictEqual(probes, ['RetrieveProvisionedLanguages'], `${what}: read once, for the explicit language`);
    assert.strictEqual(out.exitCode, 0, `${what}: the build went on`);
    assert.strictEqual(run.printed.ok, true, what);
  }
});
