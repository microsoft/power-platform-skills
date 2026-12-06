'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

const {
  makePcfSdk,
  findCustomControl,
  listCustomControls,
  findForm,
  readFormXml,
  dependentsOf,
  formsContainingControl,
  solutionPrefix,
} = require('../lib/pcf-dataverse.js');

function fakeSdk({ rows = {}, gets = {} } = {}) {
  const calls = [];
  return {
    calls,
    queryRecords: async (table, options) => {
      calls.push({ table, options });
      const value = rows[table];
      return typeof value === 'function' ? value(options) : (value || []);
    },
    // The SDK's governed read (Discovery readResource): a 2xx answers { kind, status, body, paging }, and any other status
    // throws the SDK's ConnectionError, worded as the real one is (pcf-dataverse-real-bundle.test.js reads it from the bundle),
    // and carrying the answered body as its non-enumerable `cause`, which is where the where-used reason is read from.
    readResource: async (request) => {
      calls.push({ get: request.path, ...(request.plane ? { plane: request.plane } : {}) });
      const value = gets[request.path];
      const res = typeof value === 'function' ? value(request.path) : value;
      if (res && res.status >= 200 && res.status < 300) return { kind: 'json', status: res.status, body: res.body, paging: { complete: true, pagesRead: 1 } };
      const status = res ? res.status : 404;
      const said = res && res.body && res.body.error && res.body.error.message;
      const err = Object.assign(new Error(`HTTP ${status} from https://contoso.crm.dynamics.com/api/data/v9.0${request.path}: ${said || 'request failed'}`), { code: 'CONNECTION_ERROR', statusCode: status });
      Object.defineProperty(err, 'cause', { value: res ? res.body : undefined, enumerable: false });
      throw err;
    },
  };
}

function walkProductionPcfModules(root) {
  const files = [];
  const visit = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'tests' || entry.name === 'vendor') continue;
        visit(full);
      } else if (entry.isFile() && /^pcf-|^verify-pcf$|^lint-pcf$|^write-pcf-plan$/.test(path.basename(entry.name, '.js')) && entry.name.endsWith('.js')) {
        files.push(full);
      }
    }
  };
  visit(root);
  return files;
}

function stripJsComments(text) {
  return String(text || '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

test('makePcfSdk binds the vendored SDK\'s record queries and governed reads to the provided client, and opens no workspace', async () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pcf-sdk-')), 'workspace');
  try {
    const sent = [];
    const httpClient = {
      get: async (url) => { sent.push(String(url)); return { status: 200, headers: {}, body: { formxml: '<f />' } }; },
      post: async () => ({ status: 204, headers: {}, body: {} }),
      patch: async () => ({ status: 204, headers: {}, body: {} }),
      put: async () => ({ status: 204, headers: {}, body: {} }),
      delete: async () => ({ status: 204, headers: {}, body: {} }),
    };

    const sdk = await makePcfSdk('https://contoso.crm.dynamics.com', dir, httpClient);

    assert.equal(typeof sdk.queryRecords, 'function');
    assert.equal(await readFormXml(sdk, '22222222-2222-2222-2222-222222222222'), '<f />');
    assert.deepEqual(sent, ['https://contoso.crm.dynamics.com/api/data/v9.0/systemforms(22222222-2222-2222-2222-222222222222)?$select=formxml'], 'the read goes through the client it was given');
    assert.equal(fs.existsSync(dir), false, 'PCF only reads, so nothing is written to a workspace');
  } finally {
    fs.rmSync(path.dirname(dir), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('findCustomControl queries customcontrol by escaped name and maps the row', async () => {
  const sdk = fakeSdk({
    rows: {
      customcontrol: [{
        customcontrolid: '11111111-1111-1111-1111-111111111111',
        name: "Contoso's Star",
        version: '1.2.3',
        componentstate: 0,
        ismanaged: false,
      }],
    },
  });

  const row = await findCustomControl(sdk, "Contoso's Star");

  assert.deepEqual(row, {
    id: '11111111-1111-1111-1111-111111111111',
    name: "Contoso's Star",
    version: '1.2.3',
    componentState: 0,
    isManaged: false,
  });
  assert.deepEqual(sdk.calls, [{
    table: 'customcontrol',
    options: {
      select: ['customcontrolid', 'name', 'version', 'componentstate', 'ismanaged'],
      filter: "name eq 'Contoso''s Star'",
      top: 2,
    },
  }]);
});

test('findCustomControl returns null for no rows and errors on duplicates', async () => {
  assert.equal(await findCustomControl(fakeSdk({ rows: { customcontrol: [] } }), 'Missing'), null);
  await assert.rejects(
    findCustomControl(fakeSdk({ rows: { customcontrol: [{ customcontrolid: '1' }, { customcontrolid: '2' }] } }), 'Dup'),
    /More than one custom control named 'Dup'/,
  );
});

test('listCustomControls paginates and excludes managed controls by default', async () => {
  const sdk = fakeSdk({ rows: { customcontrol: [{ customcontrolid: '1' }] } });
  const rows = await listCustomControls(sdk, {});

  assert.deepEqual(rows, [{ id: '1', name: undefined, version: undefined, componentState: undefined, isManaged: undefined }]);
  assert.deepEqual(sdk.calls[0], {
    table: 'customcontrol',
    options: {
      select: ['customcontrolid', 'name', 'version', 'componentstate', 'ismanaged'],
      filter: 'ismanaged eq false',
      paginate: true,
    },
  });
});

test('listCustomControls can include managed controls without adding a top cap', async () => {
  const sdk = fakeSdk({ rows: { customcontrol: [] } });
  await listCustomControls(sdk, { includeManaged: true });

  assert.deepEqual(sdk.calls[0], {
    table: 'customcontrol',
    options: {
      select: ['customcontrolid', 'name', 'version', 'componentstate', 'ismanaged'],
      paginate: true,
    },
  });
});

test('findForm resolves by table, form name, and types', async () => {
  const sdk = fakeSdk({
    rows: {
      systemform: [{ formid: '22222222-2222-2222-2222-222222222222', name: 'Main', type: 2 }],
    },
  });

  const row = await findForm(sdk, { table: 'account', form: "Maker's Main", types: [2, 7] });

  assert.deepEqual(row, { formid: '22222222-2222-2222-2222-222222222222', name: 'Main', type: 2 });
  assert.deepEqual(sdk.calls[0], {
    table: 'systemform',
    options: {
      select: ['formid', 'name', 'type'],
      filter: "objecttypecode eq 'account' and (type eq 2 or type eq 7) and name eq 'Maker''s Main'",
      paginate: true,
    },
  });
});

test('PCF production modules do not build OData filters with the unsupported in operator', () => {
  const scriptsRoot = path.join(__dirname, '..');
  const offenders = walkProductionPcfModules(scriptsRoot)
    .filter((file) => /\bin\s*\(/.test(stripJsComments(fs.readFileSync(file, 'utf8'))))
    .map((file) => path.relative(scriptsRoot, file));

  assert.deepEqual(offenders, []);
});

// Every marketplace install of pcf copies this folder, so it holds only what pcf loads or a check reads: the SDK's hosted core
// (lib/sdk-core.js), the record of the commit it was built from, and the rules that keep its bytes exact in a checkout. The v1
// bundle (1.5 MB) that model-apps keeps as a test oracle has no reader in pcf, so pcf does not carry a copy of it.
test('the pcf vendor folder ships only the SDK hosted core and its records: no bundle that pcf never loads', () => {
  assert.deepEqual(fs.readdirSync(path.join(__dirname, '..', 'vendor')).sort(), ['.gitattributes', 'cds-maker-sdk.provenance.json', 'cds-maker-sdk.v2.core.cjs']);
});

// pcf runs on the SDK bundle's native families and never loads another bundle. Checked in a child process, so no other test's
// require can add or hide a bundle.
test('making the PCF SDK and loading every pcf library module loads the SDK bundle and never the retired bundle', () => {
  const { spawnSync } = require('node:child_process');
  const child = `
    const fs = require('fs'); const path = require('path');
    const lib = process.argv[1];
    for (const name of fs.readdirSync(lib)) if (/\\.js$/.test(name)) require(path.join(lib, name));
    const http = { get: async () => ({ status: 200, headers: {}, body: { value: [] } }) };
    for (const verb of ['post', 'patch', 'put', 'delete']) http[verb] = http.get;
    require(path.join(lib, 'pcf-dataverse.js')).makePcfSdk('https://contoso.crm.dynamics.com', 'unused', http).then(() => {
      process.stdout.write(JSON.stringify(Object.keys(require.cache).filter((f) => /cds-maker-sdk[^\\\\/]*\\.cjs$/.test(f)).map((f) => path.basename(f))));
    });
  `;
  const run = spawnSync(process.execPath, ['-e', child, path.join(__dirname, '..', 'lib')], {
    env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_PCF_OPTOUT: '1', POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
    encoding: 'utf8',
    timeout: 60000,
  });
  assert.equal(run.status, 0, run.stderr.slice(0, 2000));
  assert.deepEqual(JSON.parse(run.stdout), ['cds-maker-sdk.v2.core.cjs']);
});

test('findForm resolves by GUID and reports zero or several matches with candidates', async () => {
  const id = '22222222-2222-2222-2222-222222222222';
  const byId = fakeSdk({ rows: { systemform: [{ formid: id, name: 'Main', type: 2 }] } });
  assert.deepEqual(await findForm(byId, { table: 'account', form: id }), { formid: id, name: 'Main', type: 2 });
  assert.match(byId.calls[0].options.filter, /formid eq 22222222-2222-2222-2222-222222222222/);

  await assert.rejects(findForm(fakeSdk({ rows: { systemform: [] } }), { table: 'account', form: 'Missing' }), /No form matched/);
  await assert.rejects(
    findForm(fakeSdk({ rows: { systemform: [{ formid: '1', name: 'Main', type: 2 }, { formid: '2', name: 'Main Copy', type: 2 }] } }), { table: 'account', form: 'Main' }),
    /Several forms matched.*Main.*Main Copy/s,
  );
});

test('readFormXml reads draft and published layers with explicit status checks', async () => {
  const formId = '22222222-2222-2222-2222-222222222222';
  const sdk = fakeSdk({
    gets: {
      [`/systemforms(${formId})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formxml`]: { status: 200, body: { formxml: '<draft />' } },
      [`/systemforms(${formId})?$select=formxml`]: { status: 200, body: { formxml: '<published />' } },
    },
  });

  assert.equal(await readFormXml(sdk, formId, { layer: 'draft' }), '<draft />');
  assert.equal(await readFormXml(sdk, formId, { layer: 'published' }), '<published />');
  assert.deepEqual(sdk.calls.map((c) => c.get), [
    `/systemforms(${formId})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formxml`,
    `/systemforms(${formId})?$select=formxml`,
  ]);
  assert.deepEqual(sdk.calls.map((c) => c.plane), ['unpublished', 'published'], 'the draft is read on the unpublished plane RetrieveUnpublished requires');

  await assert.rejects(readFormXml(fakeSdk({ gets: { [`/systemforms(${formId})?$select=formxml`]: { status: 404, body: {} } } }), formId, { layer: 'published' }), /HTTP 404/);
});

test('readFormXml rejects unsupported layers instead of falling back to published', async () => {
  await assert.rejects(
    readFormXml(fakeSdk(), '22222222-2222-2222-2222-222222222222', { layer: 'preview' }),
    /Unsupported FormXML layer 'preview'/,
  );
});

test('dependentsOf returns rows on 2xx and ok:false on failures', async () => {
  const controlId = '33333333-3333-3333-3333-333333333333';
  const path = `/RetrieveDependentComponents(ObjectId=@o,ComponentType=@t)?@o=${controlId}&@t=66`;
  const sdk = fakeSdk({
    gets: {
      [path]: { status: 200, body: { value: [{ dependentcomponenttype: 60, dependentcomponentobjectid: '44444444-4444-4444-4444-444444444444', dependencytype: 2 }] } },
    },
  });

  assert.deepEqual(await dependentsOf(sdk, controlId), { ok: true, rows: [{ type: 60, objectId: '44444444-4444-4444-4444-444444444444' }] });
  assert.deepEqual(sdk.calls, [{ get: path }]);
  assert.deepEqual(await dependentsOf(fakeSdk({ gets: { [path]: { status: 500, body: { error: { message: 'boom' } } } } }), controlId), { ok: false, reason: 'HTTP 500: boom' });
});

test('formsContainingControl uses contains fallback with ok/reason shape', async () => {
  const sdk = fakeSdk({ rows: { systemform: [{ formid: '1', name: 'Main' }] } });

  assert.deepEqual(await formsContainingControl(sdk, "Contoso's Star"), { ok: true, rows: [{ formid: '1', name: 'Main' }] });
  assert.deepEqual(sdk.calls[0], {
    table: 'systemform',
    options: {
      select: ['formid', 'name'],
      filter: "contains(formxml,'Contoso''s Star')",
      paginate: true,
    },
  });
  assert.equal((await formsContainingControl({ queryRecords: async () => { throw new Error('no permission'); } }, 'Star')).ok, false);
});

test('solutionPrefix resolves unmanaged solution publisher prefix', async () => {
  const sdk = fakeSdk({
    rows: {
      solution: [{ solutionid: 'solution-one', _publisherid_value: 'publisher-one', ismanaged: false }],
      publisher: [{ publisherid: 'publisher-one', customizationprefix: 'new' }],
    },
  });

  assert.equal(await solutionPrefix(sdk, 'contoso_core'), 'new');
  assert.deepEqual(sdk.calls, [
    {
      table: 'solution',
      options: {
        select: ['solutionid', '_publisherid_value', 'ismanaged'],
        filter: "uniquename eq 'contoso_core'",
        top: 2,
      },
    },
    {
      table: 'publisher',
      options: {
        select: ['publisherid', 'customizationprefix'],
        filter: 'publisherid eq publisher-one',
        top: 1,
      },
    },
  ]);
});

test('solutionPrefix reports missing, duplicate, managed, and publisher failures', async () => {
  await assert.rejects(solutionPrefix(fakeSdk({ rows: { solution: [] } }), 'missing'), /Solution 'missing' was not found/);
  await assert.rejects(solutionPrefix(fakeSdk({ rows: { solution: [{}, {}] } }), 'dup'), /More than one solution/);
  await assert.rejects(solutionPrefix(fakeSdk({ rows: { solution: [{ _publisherid_value: 'publisher-one', ismanaged: true }] } }), 'managed'), /managed solution/);
  await assert.rejects(solutionPrefix(fakeSdk({ rows: { solution: [{ _publisherid_value: 'publisher-one', ismanaged: false }], publisher: [] } }), 'nopub'), /publisher.*could not be resolved/);
});
