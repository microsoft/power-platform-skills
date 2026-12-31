'use strict'; // @test area=engine-core layer=unit kind=behaviour
// Which rules of the App Spec a verification reports as a warning (engine/operations/app-verify.js VERIFY_LENIENCY): one spec per rule, judged as a
// build judges it (the deploy profile) and run through the engine as a verification. A build refuses each; a verification says it and goes on, since it writes nothing
// and the app may have been built from that very spec by a release that did not have the rule.
//
// `before` in helpers/verify-warning-specs.js is what release 2.20.2 answered, so a difference to it is one that was seen and meant: a spec it
// accepted for a build must still reach its deployment here, whatever a build says of it now.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PLUGIN_ROOT } = require('../../scripts/tests/helpers/plugin-root.js');
const { createEngine, CAPABILITIES } = require('../../../../../plugins/model-apps/engine/index.js');
const { validateAppSpec, migrateAppSpec } = require('../../../../../plugins/model-apps/engine/contract/app-spec.js');
const { SERVICES } = require('./helpers/node-url-facts.js');
const { memoryVerifyEnvironment } = require('./helpers/verify-environment.js');
const { RULES, specOf } = require('./helpers/verify-warning-specs.js');

const ENV = 'https://contoso.crm.dynamics.com';
const engine = () => createEngine({ files: {}, environment: memoryVerifyEnvironment() }, { profile: 'local', capabilities: [...CAPABILITIES], services: SERVICES, diagnostics: 'full' });

async function answers(spec) {
  const built = validateAppSpec(migrateAppSpec(structuredClone(spec)), { profile: 'deploy' }, { pluginVersion: '99.0.0', parseUrl: SERVICES.url.parse });
  const said = [];
  const verified = await engine().run({ op: 'app.verify', input: { spec, env: ENV, specPath: 'app-spec.json', workspaceDir: 'w' } }, { onWarning: (text) => said.push(String(text)) });
  const invalid = !verified.ok && verified.error.code === 'SPEC_INVALID' ? verified.error.details.errors : [];
  return { build: { errors: built.errors, warnings: built.warnings }, verify: { errors: invalid, warnings: said } };
}
const has = (list, says) => (list || []).some((text) => says.test(String(text)));
const disposition = ({ errors, warnings }, says) => (has(errors, says) ? 'error' : has(warnings, says) ? 'warning' : 'accepted');

test('the spec the others start from breaks no rule', async () => {
  const { build, verify } = await answers(specOf());
  assert.deepEqual([build.errors, build.warnings, verify.errors], [[], [], []]);
});

for (const { rule, name, says, change, before } of RULES) {
  test(`${rule}: ${name}: refused for a build, a warning for a verification`, async () => {
    const { build, verify } = await answers(specOf({ change }));
    assert.deepEqual([disposition(build, says), disposition(verify, says)], ['error', 'warning']);
    assert.equal(build.errors.length, 1, 'the spec breaks this rule only');
    assert.deepEqual(verify.errors, [], 'and the verification goes on');
    // Release 2.20.2 reached the deployment too, so nothing it verified is lost.
    assert.ok(['accepted', 'warning'].includes(before.verify), `2.20.2: ${before.verify}`);
  });
}

test('every rule a verification is lenient about has a spec here', () => {
  const source = fs.readFileSync(path.join(PLUGIN_ROOT, 'engine', 'operations', 'app-verify.js'), 'utf8');
  const lenient = [.../VERIFY_LENIENCY = Object\.freeze\(\{([\s\S]*?)\}\)/.exec(source)[1].matchAll(/(\w+): 'warn'/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(RULES.map((r) => r.rule))].sort(), lenient.sort());
});
