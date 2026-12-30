'use strict'; // @test area=cli layer=entry kind=behaviour

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadCli } = require('./helpers/cli-harness.js');
const { assertWorkspaceFlagIsIgnored, assertMissingWorkspaceValueIsRefused } = require('./helpers/workspace-flag-probe.js');
const dataverse = require('../lib/pcf-dataverse.js');

const scriptPath = path.join(__dirname, '..', 'verify-pcf.js');
const fixtureRoot = path.join(__dirname, 'fixtures', 'pcf-verify');

test('verification intent fixtures are bundled inside the installed plugin', () => {
  const pluginRoot = path.join(__dirname, '..', '..');
  assert.ok(!path.relative(pluginRoot, fixtureRoot).startsWith('..'), 'verification fixtures must not come from outside the plugin');
  for (const name of ['001-intent-field-clean', '003-intent-quickcreate-subgrid']) {
    assert.ok(fs.existsSync(path.join(fixtureRoot, name, 'pcf-intent.json')), `${name} fixture is missing`);
  }
});

async function run(argv, stubs) {
  const cli = loadCli(scriptPath, { argv, requires: stubs });
  assert.equal(typeof cli.main, 'function');
  try {
    await cli.main();
  } catch (err) {
    if (!String(err && err.message).startsWith('process.exit(')) throw err;
  }
  return cli;
}

function typedFormStubs(forms) {
  const queries = [];
  const stubs = {
    './lib/pcf-dataverse': {
      ...dataverse,
      makePcfSdk: async () => ({
        queryRecords: async (table, options) => {
          assert.equal(table, 'systemform');
          queries.push(options);
          // Match the real reader's equality chain, e.g. "(type eq 2 or type eq 7)", so dropping
          // the intent's type changes which same-named Dataverse rows this boundary returns.
          const types = [...options.filter.matchAll(/\btype eq (\d+)/g)].map((match) => Number(match[1]));
          return forms.filter((form) => types.length === 0 || types.includes(form.type));
        },
      }),
      findCustomControl: async (_sdk, name) => ({ name, version: '1.0.0', componentState: 0 }),
      readFormXml: async () => '<form />',
    },
    './lib/pcf-binding-verify': {
      verifyBinding: () => ({ ok: true, status: 'bound', issues: [], cells: [] }),
    },
  };
  return { queries, stubs };
}

test('verify-pcf refuses a main intent when only a same-named quick-create form exists', async () => {
  const { queries, stubs } = typedFormStubs([{
    formid: '22222222-2222-4222-8222-222222222222', name: 'Account', type: 7,
  }]);
  const cli = await run([
    '--env', 'https://contoso.crm.dynamics.com',
    '--control', 'new_Contoso.Controls.StarRating',
    '--intent', `@${path.join(fixtureRoot, '001-intent-field-clean', 'pcf-intent.json')}`,
  ], stubs);

  assert.equal(cli.exitCode, 1, 'a quick-create binding does not satisfy a main-form intent');
  const payload = JSON.parse(cli.stdoutText());
  assert.equal(payload.ok, false);
  assert.match(payload.error, /No form matched/);
  assert.deepEqual(payload.bindings, []);
  assert.match(queries[0].filter, /\(type eq 2\)/);
  assert.doesNotMatch(queries[0].filter, /type eq 7/);
});

for (const [formType, type] of [['main', 2], ['quick-create', 7], ['quick-view', 6], ['card', 11], ['other', 100]]) {
  test(`verify-pcf selects only the explicit ${formType} type among same-named forms`, async () => {
    const forms = [2, 7, 6, 11, 100].map((code) => ({
      formid: `00000000-0000-4000-8000-${String(code).padStart(12, '0')}`,
      name: 'Shared',
      type: code,
    }));
    const { queries, stubs } = typedFormStubs(forms);
    const intent = { bindings: [{
      table: 'account', form: 'Shared', formType, target: { column: 'new_rating' }, clients: ['web'],
    }] };
    const cli = await run([
      '--env', 'https://contoso.crm.dynamics.com',
      '--control', 'new_Contoso.Controls.StarRating',
      '--intent', JSON.stringify(intent),
    ], stubs);

    assert.equal(cli.exitCode, 0, cli.stdoutText());
    const payload = JSON.parse(cli.stdoutText());
    assert.equal(payload.ok, true);
    assert.equal(payload.bindings[0].form.id, forms.find((form) => form.type === type).formid);
    assert.match(queries[0].filter, new RegExp(`\\(type eq ${type}\\)`));
    assert.doesNotMatch(queries[0].filter, /\bor\b/);
  });
}

test('verify-pcf rejects an unknown explicit intent form type before creating an SDK', async () => {
  let madeSdk = false;
  const cli = await run([
    '--env', 'https://contoso.crm.dynamics.com',
    '--control', 'new_Contoso.Controls.StarRating',
    '--intent', JSON.stringify({ bindings: [{
      table: 'account', form: 'Shared', formType: 'side-pane', target: { column: 'new_rating' },
    }] }),
  ], {
    './lib/pcf-dataverse': {
      makePcfSdk: async () => { madeSdk = true; throw new Error('SDK must not be created'); },
    },
  });

  assert.equal(madeSdk, false);
  assert.equal(cli.exitCode, 1);
  assert.equal(cli.stdoutText(), '');
  assert.match(cli.stderrText(), /Usage:/);
  assert.match(cli.stderrText(), /formType.*side-pane/);
});

test('verify-pcf reads a static value with colons, and a type only from a known PCF property type', async () => {
  const seen = [];
  const stubs = {
    './lib/pcf-dataverse': {
      makePcfSdk: async () => ({ tag: 'sdk' }),
      findCustomControl: async (sdk, name) => ({ id: '11111111-1111-4111-8111-111111111111', name, version: '1.2.3', componentState: 0 }),
      findForm: async () => ({ formid: '22222222-2222-4222-8222-222222222222', name: 'Main' }),
      readFormXml: async () => '<form />',
    },
    './lib/pcf-binding-verify': {
      verifyBinding: (formxml, expected) => {
        seen.push(expected.parameters);
        return { ok: true, status: 'bound', issues: [], cells: [] };
      },
    },
  };

  await run([
    '--env', 'https://contoso.crm.dynamics.com',
    '--control', 'new_Contoso.Controls.StarRating',
    '--table', 'new_review',
    '--form', 'Main',
    '--column', 'new_rating',
    '--param', 'site=static:https://contoso.example',
    '--param', 'label=static:Mode:Fast',
    '--param', 'max=static:5:Whole.None',
    '--param', 'note=static:a:Whole.None:SingleLine.Text',
  ], stubs);

  assert.ok(seen.length > 0, 'verifyBinding must receive the parsed parameters');
  assert.deepEqual(seen[0], {
    site: { static: 'https://contoso.example' },
    label: { static: 'Mode:Fast' },
    max: { static: '5', type: 'Whole.None' },
    note: { static: 'a:Whole.None', type: 'SingleLine.Text' },
  });
});

test('verify-pcf reports a registered control separately from draft-only binding evidence', async () => {
  const calls = [];
  const stubs = {
    './lib/pcf-dataverse': {
      makePcfSdk: async (env, workspace) => {
        calls.push(['makePcfSdk', env, workspace]);
        return { tag: 'sdk' };
      },
      findCustomControl: async (sdk, name) => {
        calls.push(['findCustomControl', sdk, name]);
        return { id: '11111111-1111-4111-8111-111111111111', name, version: '1.2.3', componentState: 0 };
      },
      findForm: async (sdk, query) => {
        calls.push(['findForm', sdk, query]);
        return { formid: '22222222-2222-4222-8222-222222222222', name: 'Main' };
      },
      readFormXml: async (sdk, formId, opts) => {
        calls.push(['readFormXml', sdk, formId, opts]);
        return opts.layer === 'draft' ? '<draft />' : '<published />';
      },
    },
    './lib/pcf-binding-verify': {
      verifyBinding: (formxml, expected) => {
        calls.push(['verifyBinding', formxml, expected]);
        if (formxml === '<draft />') return { ok: true, status: 'bound', issues: [], cells: [] };
        return {
          ok: false,
          status: 'not-bound',
          issues: [{ code: 'PCF_BIND_CLIENT_MISSING', level: 'error', message: 'web is not bound' }],
          cells: [],
        };
      },
    },
  };

  const cli = await run([
    '--env', 'https://contoso.crm.dynamics.com',
    '--control', 'new_Contoso.Controls.StarRating',
    '--version', '1.2.3',
    '--table', 'new_review',
    '--form', 'Main',
    '--column', 'new_rating',
    '--clients', 'web,phone',
    '--param', 'value=column:new_rating',
    '--param', 'max=static:5:Whole.None',
  ], stubs);

  assert.equal(cli.exitCode, 1);
  const payload = JSON.parse(cli.stdoutText());
  assert.equal(payload.ok, false);
  assert.deepEqual(payload.control.registered, { ok: true, version: '1.2.3', expected: '1.2.3', componentState: 0 });
  assert.equal(payload.bindings.length, 1);
  assert.equal(payload.bindings[0].draft.status, 'bound');
  assert.equal(payload.bindings[0].published.status, 'not-bound');
  assert.match(payload.bindings[0].message, /bound but not published/i);
  assert.equal(payload.runtime, 'not-checked');

  const verifyCalls = calls.filter((call) => call[0] === 'verifyBinding');
  assert.deepEqual(verifyCalls.map((call) => call[1]), ['<draft />', '<published />']);
  assert.deepEqual(verifyCalls[0][2].clients, ['web', 'phone']);
  assert.deepEqual(verifyCalls[0][2].parameters, {
    value: { column: 'new_rating' },
    max: { static: '5', type: 'Whole.None' },
  });
});

// --workspace once named the folder for the SDK's metadata cache. pcf opens no SDK workspace any more, so the flag is left out of the
// usage text but is still accepted, with its value, and ignored: a call written for the released version must not break. Each way of
// passing it (see helpers/workspace-flag-probe.js) exits and prints as the same call without it, and writes nothing — for a form the
// control is not bound on (exit 1) and for one it is (exit 0).
const VERIFY_BASE_ARGS = [
  '--env', 'https://contoso.crm.dynamics.com', '--control', 'new_Contoso.StarRating',
  '--table', 'account', '--form', 'Information', '--column', 'name',
];

// The default form of the fake org has `name` on the plain text box; here the control is also declared for the web client
// (<controlDescription> with one <customControl> per form factor), which is what a bound field looks like in FormXML.
const BOUND_FORMXML = `<form><tabs><tab><columns><column><sections><section><rows><row>
  <cell><control id="name" classid="{F9A8A302-114E-466A-B582-6771B2AE0D92}" datafieldname="name" uniqueid="{11111111-1111-4111-8111-111111111111}" /></cell>
</row></rows></section></sections></column></columns></tab></tabs>
<controlDescriptions>
  <controlDescription forControl="{11111111-1111-4111-8111-111111111111}">
    <customControl id="{4273EDBD-AC1D-40d3-9FB2-095C621B552D}" />
    <customControl formFactor="0" name="MscrmControls.Field.TextBox" />
    <customControl formFactor="1" name="MscrmControls.Field.TextBox" />
    <customControl formFactor="2" name="new_Contoso.StarRating"><parameters><value>name</value></parameters></customControl>
  </controlDescription>
</controlDescriptions></form>`;

test('verify-pcf answers a call with --workspace <dir> as the call without it when the control is not bound', () => {
  const without = assertWorkspaceFlagIsIgnored(scriptPath, '--workspace', VERIFY_BASE_ARGS);
  const payload = JSON.parse(without.stdout);
  assert.equal(payload.error, undefined, without.stderr);
  assert.equal(payload.control.registered.ok, true);
  assert.equal(payload.bindings.length, 1);
  assert.equal(payload.bindings[0].form.name, 'Information');
  assert.equal(without.status, 1);
});

test('verify-pcf answers a call with --workspace <dir> as the call without it when the control is bound', () => {
  const without = assertWorkspaceFlagIsIgnored(scriptPath, '--workspace', VERIFY_BASE_ARGS, { env: { PCF_FAKE_ORG_FORMXML: BOUND_FORMXML } });
  const payload = JSON.parse(without.stdout);
  assert.equal(payload.error, undefined, without.stderr);
  assert.equal(payload.bindings[0].draft.status, 'bound');
  assert.equal(without.status, 0, without.stdout);
});

test('verify-pcf still refuses --workspace with no value, as released', () => {
  assertMissingWorkspaceValueIsRefused(scriptPath, '--workspace', VERIFY_BASE_ARGS);
});

test('verify-pcf usage text does not show --workspace', async () => {
  const cli = await run([]);
  assert.equal(cli.exitCode, 1);
  assert.match(cli.stderrText(), /^Usage:\n {2}node scripts\/verify-pcf\.js --env <url>/);
  assert.doesNotMatch(cli.stderrText(), /workspace/);
});

test('verify-pcf usage errors print usage and do not create an SDK', async () => {
  let madeSdk = false;
  const cli = await run(['--env', 'https://contoso.crm.dynamics.com', '--control', 'new_Contoso.Controls.StarRating', '--table', 'new_review', '--form', 'Main'], {
    './lib/pcf-dataverse': {
      makePcfSdk: async () => { madeSdk = true; },
    },
    './lib/pcf-binding-verify': { verifyBinding: () => ({ ok: true, status: 'bound', issues: [], cells: [] }) },
  });

  assert.equal(cli.exitCode, 1);
  assert.match(cli.stderrText(), /Usage:/);
  assert.match(cli.stderrText(), /--column or --control-id is required/);
  assert.equal(madeSdk, false);
  assert.equal(cli.stdoutText(), '');
});

test('verify-pcf rejects unknown --clients values before creating an SDK', async () => {
  let madeSdk = false;
  const cli = await run([
    '--env', 'https://contoso.crm.dynamics.com',
    '--control', 'new_Contoso.Controls.StarRating',
    '--table', 'new_review',
    '--form', 'Main',
    '--column', 'new_rating',
    '--clients', 'web,console',
  ], {
    './lib/pcf-dataverse': {
      makePcfSdk: async () => { madeSdk = true; },
    },
    './lib/pcf-binding-verify': { verifyBinding: () => ({ ok: true, status: 'bound', issues: [], cells: [] }) },
    });

    assert.equal(cli.exitCode, 1);
    assert.match(cli.stderrText(), /--clients contains unknown value 'console'/);
    assert.match(cli.stderrText(), /web,phone,tablet/);
  assert.equal(madeSdk, false);
  assert.equal(cli.stdoutText(), '');
});

test('verify-pcf rejects intent bindings whose client list normalizes to empty before creating an SDK', async () => {
  let madeSdk = false;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pcf-verify-empty-clients-'));
  const intentPath = path.join(dir, 'pcf-intent.json');
  fs.writeFileSync(intentPath, JSON.stringify({
    schemaVersion: 1,
    component: { namespace: 'Contoso.Controls', name: 'StarRating', type: 'field' },
    bindings: [{
      table: 'new_review',
      form: 'Main',
      target: { column: 'new_rating' },
      clients: [' '],
    }],
  }));
  try {
    const cli = await run([
      '--env', 'https://contoso.crm.dynamics.com',
      '--control', 'new_Contoso.Controls.StarRating',
      '--intent', `@${intentPath}`,
    ], {
      './lib/pcf-dataverse': {
        makePcfSdk: async () => { madeSdk = true; },
      },
      './lib/pcf-binding-verify': { verifyBinding: () => ({ ok: true, status: 'bound', issues: [], cells: [] }) },
    });

    assert.equal(cli.exitCode, 1);
    assert.match(cli.stderrText(), /intent binding clients must include at least one of: web,phone,tablet/);
    assert.equal(madeSdk, false);
    assert.equal(cli.stdoutText(), '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('verify-pcf validates every repeated --param before creating an SDK', async () => {
  let madeSdk = false;
  const cli = await run([
    '--env', 'https://contoso.crm.dynamics.com',
    '--control', 'new_Contoso.Controls.StarRating',
    '--table', 'new_review',
    '--form', 'Main',
    '--column', 'new_rating',
    '--param', 'not-a-param',
    '--param', 'value=column:new_rating',
  ], {
    './lib/pcf-dataverse': {
      makePcfSdk: async () => { madeSdk = true; },
    },
    './lib/pcf-binding-verify': { verifyBinding: () => ({ ok: true, status: 'bound', issues: [], cells: [] }) },
  });

  assert.equal(cli.exitCode, 1);
  // Named by its place among the --param flags: it has no name, and what stands there can be a value, so nothing of it is repeated.
  assert.match(cli.stderrText(), /\ninvalid --param 1\n$/);
  assert.doesNotMatch(cli.stderrText(), /not-a-param/);
  assert.equal(madeSdk, false);
  assert.equal(cli.stdoutText(), '');
});

test('verify-pcf emits JSON on operational form-read failures', async () => {
  const stubs = {
    './lib/pcf-dataverse': {
      makePcfSdk: async () => ({ tag: 'sdk' }),
      findCustomControl: async (sdk, name) => ({ name, version: '1.2.3', componentState: 0 }),
      findForm: async () => {
        throw new Error('No form matched');
      },
    },
    './lib/pcf-binding-verify': {
      verifyBinding: () => ({ ok: true, status: 'bound', issues: [], cells: [] }),
    },
  };

  const cli = await run([
    '--env', 'https://contoso.crm.dynamics.com',
    '--control', 'new_Contoso.Controls.StarRating',
    '--version', '1.2.3',
    '--table', 'new_review',
    '--form', 'Missing',
    '--column', 'new_rating',
  ], stubs);

  assert.equal(cli.exitCode, 1);
  const payload = JSON.parse(cli.stdoutText());
  assert.equal(payload.ok, false);
  assert.equal(payload.control.registered.ok, true);
  assert.equal(payload.error, 'No form matched');
  assert.deepEqual(payload.bindings, []);
  assert.equal(payload.runtime, 'not-checked');
});

test('verify-pcf reads canonical intent target.column bindings and reaches FormXML verification', async () => {
  const calls = [];
  const stubs = {
    './lib/pcf-dataverse': {
      makePcfSdk: async () => ({ tag: 'sdk' }),
      findCustomControl: async (sdk, name) => ({ name, version: '1.0.0', componentState: 0 }),
      findForm: async (sdk, query) => {
        calls.push(['findForm', query]);
        return { formid: '22222222-2222-4222-8222-222222222222', name: query.form };
      },
      readFormXml: async (sdk, formId, opts) => `<${opts.layer} />`,
    },
    './lib/pcf-binding-verify': {
      verifyBinding: (formxml, expected) => {
        calls.push(['verifyBinding', formxml, expected]);
        return { ok: true, status: 'bound', issues: [], cells: [] };
      },
    },
  };

  const cli = await run([
    '--env', 'https://contoso.crm.dynamics.com',
    '--control', 'new_Contoso.Controls.StarRating',
    '--intent', `@${path.join(fixtureRoot, '001-intent-field-clean', 'pcf-intent.json')}`,
  ], stubs);

  assert.equal(cli.exitCode, 0);
  assert.deepEqual(calls.find((call) => call[0] === 'findForm')[1], { table: 'account', form: 'Account', types: [2] });
  assert.equal(calls.find((call) => call[0] === 'verifyBinding')[2].column, 'new_rating');
  assert.deepEqual(JSON.parse(cli.stdoutText()).bindings[0].target, { column: 'new_rating' });
});

test('verify-pcf reads canonical intent target.controlId dataset-subgrid bindings', async () => {
  const calls = [];
  const stubs = {
    './lib/pcf-dataverse': {
      makePcfSdk: async () => ({ tag: 'sdk' }),
      findCustomControl: async (sdk, name) => ({ name, version: '1.0.0', componentState: 0 }),
      findForm: async (sdk, query) => {
        calls.push(['findForm', query]);
        return { formid: '33333333-3333-4333-8333-333333333333', name: query.form };
      },
      readFormXml: async (sdk, formId, opts) => `<${opts.layer} />`,
    },
    './lib/pcf-binding-verify': {
      verifyBinding: (formxml, expected) => {
        calls.push(['verifyBinding', formxml, expected]);
        return { ok: true, status: 'bound', issues: [], cells: [] };
      },
    },
  };

  const cli = await run([
    '--env', 'https://contoso.crm.dynamics.com',
    '--control', 'new_Contoso.Controls.StarRating',
    '--intent', `@${path.join(fixtureRoot, '003-intent-quickcreate-subgrid', 'pcf-intent.json')}`,
  ], stubs);

  assert.equal(cli.exitCode, 0);
  assert.deepEqual(calls.find((call) => call[0] === 'findForm')[1].types, [7]);
  const verifyExpected = calls.find((call) => call[0] === 'verifyBinding')[2];
  assert.equal(verifyExpected.kind, 'dataset-subgrid');
  assert.equal(verifyExpected.controlId, 'Contacts');
  assert.deepEqual(JSON.parse(cli.stdoutText()).bindings[0].target, { controlId: 'Contacts' });
});
