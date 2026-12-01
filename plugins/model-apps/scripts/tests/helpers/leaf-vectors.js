'use strict';
// Golden vectors for the impure leaf modules the fold makes loadable in the engine (hash, content-hash, the App Spec host facts, the
// command-state approvals, the AI app-scope proof, the culture table, the feature flags). Each group is ONE self-contained function of the
// module(s) it is handed, with no closure and no host API in its body, so the same text runs in Node over the library modules and in a bare
// V8 realm over the engine modules; its answer is a JSON text, compared byte for byte with scripts/tests/fixtures/leaf-goldens.json.
//
// The goldens were captured from the code as it was BEFORE these modules were made pure (these vectors over that commit's library
// modules; leaf-goldens.test.js --write is the writer), so a vector that changes is a behaviour change, never a re-baseline: the file is
// written once.
//
// What a vector holds: an answer, or a thrown error's name, message and code. Inputs that only Node can make (a Buffer) are in the
// `node*` groups, which run in Node only.

function hashVectors(hash) {
  const out = [];
  const run = (label, make) => {
    try {
      out.push([label, { ok: hash.sha256(make()) }]);
    } catch (error) {
      out.push([label, { error: { name: error && error.name, message: String(error && error.message), code: error && error.code } }]);
    }
  };
  run('empty string', () => '');
  run('ascii', () => 'abc');
  run('latin and accents', () => 'h\u00e9llo w\u00f6rld');
  run('astral pair', () => '\ud83d\ude00 ok');
  run('lone high surrogate', () => 'a\ud800b');
  run('lone low surrogate at end', () => 'z\udc00');
  run('long text', () => 'page source line\n'.repeat(5000));
  run('number', () => 42);
  run('negative zero', () => -0);
  run('null', () => null);
  run('undefined', () => undefined);
  run('true', () => true);
  run('plain object', () => ({ a: 1 }));
  run('array', () => [1, 2, 3]);
  run('symbol', () => Symbol('s'));
  run('Uint8Array', () => new Uint8Array([1, 2, 3]));
  run('empty Uint8Array', () => new Uint8Array(0));
  run('Uint8Array view', () => new Uint8Array([9, 8, 7, 6, 5]).subarray(1, 4));
  run('Uint16Array', () => new Uint16Array([1, 2]));
  run('ArrayBuffer', () => new ArrayBuffer(3));
  run('DataView', () => new DataView(new ArrayBuffer(2)));
  run('view a resizable buffer shrank past', () => {
    const buffer = new ArrayBuffer(8, { maxByteLength: 16 });
    const view = new Uint8Array(buffer, 0, 8);
    buffer.resize(4);
    return view;
  });
  run('no primitive', () => Object.create(null));
  run('throwing toString', () => ({ toString() { throw new RangeError('no text'); } }));
  return JSON.stringify(out);
}

function contentHashVectors(contentHash) {
  const files = { 'pages/home.tsx': 'export default 1;\n', 'pages/a.tsx': new Uint8Array([104, 105]), 'web/app.js': 'x()', 'pages/gone.tsx': null };
  const readFile = (rel) => {
    if (rel === 'pages/broken.tsx') throw new Error('EACCES');
    return Object.prototype.hasOwnProperty.call(files, rel) ? files[rel] : undefined;
  };
  const spec = {
    app: { uniqueName: 'new_app' },
    pages: [
      { key: 'home', source: { kind: 'tsx', codeFile: 'pages/home.tsx' } },
      { key: 'a', codeFile: ' pages/a.tsx ' },
      { key: 'intent', name: 'Intent page' },
      { key: 'gone', source: { kind: 'tsx', codeFile: 'pages/gone.tsx' } },
      { key: 'broken', source: { kind: 'tsx', codeFile: 'pages/broken.tsx' } },
      { key: 'missing', source: { kind: 'tsx', codeFile: 'pages/missing.tsx' } },
      null,
      'text',
    ],
    webResources: [
      { name: 'new_/app.js', contentPath: 'web/app.js' },
      { name: 'new_/inline.js', content: 'y()' },
      { name: 'new_/none.js', contentPath: '' },
      null,
    ],
  };
  const annotated = contentHash.annotateContentHashes(spec, readFile);
  const same = {
    pages: annotated.pages.map((p, i) => p === spec.pages[i]),
    webResources: annotated.webResources.map((w, i) => w === spec.webResources[i]),
    spec: annotated === spec,
  };
  const passThrough = [null, 'x', 5].map((s) => contentHash.annotateContentHashes(s, readFile));
  const noReader = contentHash.annotateContentHashes(spec, null) === spec;
  const recorded = [
    contentHash.recordedContentSha(annotated, 'home'),
    contentHash.recordedContentSha(annotated, 'gone'),
    contentHash.recordedContentSha(annotated, 'intent'),
    contentHash.recordedContentSha({ pages: [{ name: 'byname', __contentSha: 'abc' }] }, 'byname'),
    contentHash.recordedContentSha(null, 'home'),
  ];
  const paths = [
    { source: { kind: 'tsx', codeFile: ' pages/x.tsx ' } },
    { codeFile: 'pages/legacy.tsx' },
    { source: { kind: 'intent' } },
    { source: { kind: 'tsx', codeFile: '' } },
    {},
  ].map((p) => contentHash.pageContentPath(p));
  return JSON.stringify({ annotated, same, passThrough, noReader, recorded, paths });
}

// The version facts a host derives from the plugin's own manifest. `hostFor(version)` answers the host binding whose manifest holds that
// version (null: unreadable). The App Spec contract is handed in too, to make the refusals the host puts back in its own words.
function appSpecVersionVectors(hostFor, contract) {
  const versions = [null, '', 'not-a-version', '9oops', '9', '2.27.0', '2.27.0-beta.1', '3.x', '-1', '9.1.0+build', ' 7 .x', '1000000000000000000000oops', 5];
  const floors = ['2.13.0', '9.0.0', '10.0.0'];
  return JSON.stringify(versions.map((version) => {
    const host = hostFor(version);
    const handed = host.enginePluginVersion();
    return {
      version,
      pluginVersion: host.pluginVersion(),
      again: host.pluginVersion(),
      usable: host.usablePluginVersion(),
      comparable: host.comparablePluginVersion(),
      engine: handed,
      factsVersion: host.facts.pluginVersion,
      floors: floors.map((floor) => {
        const spec = { minimumPluginVersion: floor };
        const engineErrors = contract.validateAppSpec(spec, { profile: 'structural' }, { pluginVersion: handed }).errors;
        return {
          own: host.validateAppSpec(spec, { profile: 'structural' }).errors,
          rewritten: host.ownVersionWords(engineErrors),
        };
      }),
      notAList: host.ownVersionWords('x'),
    };
  }));
}

// The command-state approvals and the platform-answer vocabulary that sit beside them. Every origin goes through the host's URL parser.
function commandStateVectors(C) {
  const ROW = '11111111-1111-4111-8111-111111111111';
  const ROW2 = '22222222-2222-4222-8222-222222222222';
  const APP = '33333333-3333-4333-8333-333333333333';
  const TABLE = '44444444-4444-4444-8444-444444444444';
  const catching = (fn) => {
    try {
      return { ok: fn() };
    } catch (error) {
      return { error: { name: error && error.name, message: String(error && error.message), code: error && error.code } };
    }
  };
  const origins = ['https://contoso.crm.dynamics.com', 'HTTPS://CONTOSO.crm.dynamics.com/main.aspx?x=1', 'http://contoso.crm.dynamics.com', 'https://contoso.crm.dynamics.com:443/',
    'https://contoso.crm.dynamics.com:8443', 'contoso.crm.dynamics.com', '', 'https://', 'https://user:pw@contoso.example/a', 'https://xn--bcher-kva.example', 'https://B\u00fccher.example',
    'https://[::1]/', 'https://192.168.0.1', ' https://padded.example ', null, undefined, 42];
  const base = { origin: 'https://contoso.crm.dynamics.com', appId: APP, tableId: TABLE, entity: 'new_ticket', location: 0, rowId: ROW, ifMatch: 'W/"1001"', desired: { hidden: true } };
  const keys = [base, { ...base, origin: 'HTTPS://CONTOSO.crm.dynamics.com/main.aspx', entity: 'NEW_TICKET', appId: APP.toUpperCase() }, { ...base, origin: 'http://x.example' },
    { ...base, location: 1, rowId: `{${ROW2}}` }, { ...base, location: 2, desired: { hidden: false, isdisabled: true } }, { ...base, origin: 'not a url' }]
    .map((k) => ({ row: catching(() => C.commandStateApprovalKey(k)), table: catching(() => C.commandTablePublishApprovalKey(k)) }));
  const spec = { minimumPluginVersion: '2.24.0', app: { uniqueName: 'new_app', displayName: 'App' }, entities: [{ schemaName: 'new_Ticket', displayName: 'Ticket' }],
    commandStates: [{ entity: 'new_ticket', location: 'MainTab', scope: 'table', rowId: ROW, hidden: true }] };
  const row = C.commandStateApprovalKey(base);
  const table = C.commandTablePublishApprovalKey(base);
  const claimed = C.commandStateAuthorizationKeys([row, table, 'overwrite:view:new_ticket/x', row.replace(ROW, ROW2), table.replace('new_ticket', 'new_other'),
    'OVERWRITE:command-state:new_ticket/MainTab/*', `${table}0`], spec);
  const none = C.commandStateAuthorizationKeys([row, table, 'x'], { commandStates: [{}] });
  const plain = (r) => ({ rows: [...r.rows], tables: [...r.tables], rest: r.rest, problems: r.problems });
  const services = [{}, { problem: 'failed', status: 503 }, { problem: 'throttled', status: 429, dataverseCode: '0x80072321' }, { dataverseCode: 'nope', systemCode: 'SYSTEM_BUSY' },
    { problem: 'unknown-kind', field: 'appactionid' }, { field: 'not-a-field', systemCode: 'x' }, undefined].map((a) => catching(() => C.serviceAnswerText(a)));
  const guids = [ROW, ROW.toUpperCase(), `{${ROW}}`, ` ${ROW} `, 'nope', null, 7].map((g) => catching(() => C.guidOf(g)));
  const codes = [[], ['row-unreadable'], ['shape-unreadable', 'managed'], ['version-unavailable', 'app-scoped'], C.REASONS.slice(), ['unknown']].map((r) => catching(() => C.codeForReasons(r)));
  const errors = [['command-state-row-unreadable', 'the row could not be read', { row: ROW }], ['x', 'no detail'], ['y', 'undefined detail', undefined]].map((args) => catching(() => {
    const e = new C.CommandStateError(...args);
    return { name: e.name, message: e.message, code: e.code, detail: e.detail, keys: Object.keys(e), isError: e instanceof Error, display: C.checkedDisplay(C.withCheckedDisplay(e, 'shown')) };
  }));
  const display = [new Error('plain'), 'text', null, { message: 'm', code: 'c' }, Object.freeze({ message: 'frozen', code: 'ECONNRESET' }), { code: 'lower-case' }]
    .map((e) => catching(() => C.checkedDisplay(C.withCheckedDisplay(e, 'checked words'))));
  const plainDisplay = [new Error('plain'), 'text', null, { message: 'm', code: 'c' }].map((e) => catching(() => C.checkedDisplay(e)));
  const tokens = [row, table, row.toUpperCase(), 'overwrite:view:x', 5, null].map((t) => C.isCommandStateToken(t));
  const versions = ['W/"1"', 'W/"x"', '"1"', 'W/"0012"'].map((v) => C.ROW_VERSION.test(v));
  return JSON.stringify({
    origins: origins.map((o) => catching(() => C.canonicalOrigin(o))),
    keys, claimed: plain(claimed), none: plain(none), services, guids, codes, errors, display, plainDisplay, tokens, versions,
    constants: { BAR_BY_LOCATION: C.BAR_BY_LOCATION, UNSUPPORTED_BAR: C.UNSUPPORTED_BAR, ROW_SELECT: C.ROW_SELECT, REASONS: C.REASONS, CODE_BY_REASON: C.CODE_BY_REASON,
      SERVICE_PROBLEMS: C.SERVICE_PROBLEMS, SERVICE_FIELDS: [...C.SERVICE_FIELDS] },
  });
}

// The app-scope override proof: what it reads, in which order, how long it waits between reads, and what it answers. `prove` is the
// proof as the side under test calls it, `(read, appModuleId, setting, opts) => answer`; `waits` is the list that side appends each
// wait's milliseconds to (Node: a recording setTimeout; the engine: its injected wait).
async function aiProofVectors(prove, waits) {
  const run = async (label, replies, opts) => {
    const reads = [];
    let i = 0;
    const read = {
      queryRecords: async (table, query) => {
        reads.push([table, query]);
        const reply = replies[i++];
        if (reply instanceof Error) throw reply;
        return reply;
      },
    };
    const started = waits.length;
    const answer = await prove(read, '55555555-5555-4555-8555-555555555555', "NLGrid'Search", opts);
    return [label, { answer, reads, waits: waits.slice(started) }];
  };
  const def = [{ settingdefinitionid: '66666666-6666-4666-8666-666666666666' }];
  const out = [];
  out.push(await run('present at once', [def, [{ value: '2' }]], undefined));
  out.push(await run('absent, one attempt', [def, []], {}));
  out.push(await run('absent then present, default delay', [def, [], [{ value: '1' }]], { attempts: 3 }));
  out.push(await run('absent then present, no delay', [def, [], [{ value: '1' }]], { attempts: 3, delayMs: 0 }));
  out.push(await run('absent three times with a delay', [def, [], [], []], { attempts: 3, delayMs: 2 }));
  out.push(await run('attempts and delay clamped', [def, ...Array.from({ length: 12 }, () => [])], { attempts: 50, delayMs: 99999 }));
  out.push(await run('negative delay', [def, [], []], { attempts: 2, delayMs: -5 }));
  out.push(await run('definition unknown', [[]], { attempts: 3 }));
  out.push(await run('definition read fails', [new Error('boom')], {}));
  out.push(await run('row read fails', [def, new Error('denied')], { attempts: 2, delayMs: 1 }));
  out.push(await run('row read fails after a wait', [def, [], new Error('late')], { attempts: 2, delayMs: 1 }));
  out.push(await run('null rows', [def, null], {}));
  return JSON.stringify(out);
}

// The culture table, with a stand-in for Intl's display names so the vectors do not depend on a Node's ICU data.
function cultureVectors(cultures) {
  const names = { of: (code) => (code === 'zz-ZZ' ? undefined : code === 'xx' ? (() => { throw new RangeError('bad'); })() : `name of ${code}`) };
  const lcids = [1033, 1025, 1037, 1041, 2052, 3082, 1065, 9999, 0, -1, 1.5, '1033', null];
  return JSON.stringify({
    cultures: lcids.map((l) => cultures.cultureForLcid(l)),
    described: lcids.filter((l) => Number.isInteger(l)).map((l) => cultures.describeLanguage(l, names)),
    noNames: cultures.describeLanguage(1025, null),
    names: ['en-US', 'ar-SA', 'zz-ZZ', 'xx', '', 5].map((c) => cultures.languageName(c, names)),
    lines: [cultures.describeLanguage(1025, names), cultures.describeLanguage(9999, names)].map((l) => cultures.languageLine(l)),
    environment: cultures.describeEnvironmentLanguages({ baseLanguage: 1033, provisioned: [1025, 1033, 9999] }, names),
    refused: (() => { try { cultures.describeEnvironmentLanguages({ baseLanguage: '1033' }); return 'no throw'; } catch (e) { return [e.name, e.message]; } })(),
    codes: cultures.CODES,
    rtl: [...cultures.RTL_LCIDS],
  });
}

// The flag catalog and its rules, with every value handed in: an env object and a flags object, so nothing is read.
function featureFlagVectors(flags) {
  const env = (pairs) => Object.assign(Object.create(null), pairs);
  const names = ['custom-telemetry', 'dataverse-operations', 'custom-api', 'unknown', '__proto__', 'constructor', 'toString'];
  const files = [{}, { 'custom-telemetry': true, 'dataverse-operations': true }, { 'custom-telemetry': 'true', 'dataverse-operations': 1 }, { _comment: 'x', 'dataverse-operations': false }];
  const envs = [env({}), env({ GENPAGE_ENABLE_DATAVERSE_OPERATIONS: '1' }), env({ GENPAGE_ENABLE_DATAVERSE_OPERATIONS: ' Off ', GENPAGE_ENABLE_CUSTOM_TELEMETRY: 'yes' }),
    env({ GENPAGE_ENABLE_CUSTOM_TELEMETRY: 'maybe', GENPAGE_ENABLE_UNKNOWN: '1', GENPAGE_ENABLE_CUSTOM_API: '1' })];
  const enabled = [];
  for (const e of envs) for (const f of files) enabled.push(names.map((n) => flags.isEnabled(n, { env: e, flags: f })));
  return JSON.stringify({
    enabled,
    dataverse: envs.map((e) => flags.isDataverseOperationsEnabled({ env: e, flags: {} })),
    described: envs.flatMap((e) => files.map((f) => flags.describe({ env: e, flags: f }))),
    validated: [{}, null, { _x: 1, 'custom-telemetry': 'on', typo: true, 'dataverse-operations': false }].map((f) => flags.validateFlags(f)),
    envNames: ['dataverse-operations', 'a.b--c', '', 5].map((n) => flags.envVarName(n)),
    bools: [null, undefined, '', ' ', '1', 'TRUE', ' yes ', 'On', '0', 'false', 'NO', 'off', 'maybe', 0, 1, true].map((v) => flags.parseBool(v)),
    message: flags.dataverseOperationsDisabledMessage(),
    known: flags.KNOWN_FLAGS,
    catalog: flags.FLAGS,
  });
}

// Node only: what takes a value or a host a bare realm cannot make — a Buffer's hash, the on-disk source checks (Node's path rules),
// the URL rule over Node's parser, the flag gate's exit, and the export lists the importers see.
function nodeVectors({ hash, contentHash, appSpec, commandState, featureFlags, appComponents, aiAppSettings, lcidCultures }) {
  const buffers = [Buffer.from('abc'), Buffer.alloc(0), Buffer.from([0, 255, 128]), Buffer.from('xabcx').subarray(1, 4)].map((b) => hash.sha256(b));
  // The on-disk checks, with the source seam in both of its forms: an isFile function, and an { isFile, realpath } pair. The messages
  // name no absolute path, so the vector is the same on every OS.
  const isFile = (absolute) => /(home|app)\.(tsx|js)$/.test(String(absolute));
  const errorSpec = {
    pages: [
      { key: 'home', source: { kind: 'tsx', codeFile: 'pages/home.tsx' } },
      { key: 'missing', source: { kind: 'tsx', codeFile: 'pages/missing.tsx' } },
      { name: 'Escape', source: { kind: 'tsx', codeFile: '../escape.tsx' } },
    ],
    webResources: [
      { name: 'new_/app.js', contentPath: 'web/app.js' },
      { name: 'new_/gone.js', contentPath: 'web/gone.js' },
      { name: 'new_/inline.js', content: 'y', contentPath: 'web/never.js' },
      { name: 'new_/b64.js', contentBase64: 'eA==', contentPath: 'web/never.js' },
      { name: 'new_/bad.js', contentPath: '../out.js' },
      null,
    ],
  };
  const sourceErrors = {
    pagesFn: contentHash.pageSourceFileErrors(errorSpec, '/app', isFile),
    webFn: contentHash.webResourceSourceFileErrors(errorSpec, '/app', isFile),
    allPair: contentHash.appSourceFileErrors(errorSpec, '/app', { isFile, realpath: (p) => p }),
    noDir: contentHash.appSourceFileErrors(errorSpec, '', isFile),
    noSpec: contentHash.appSourceFileErrors(null, '/app', isFile),
  };
  const urls = ['https://contoso.example/a', 'http://contoso.example', 'javascript:alert(1)', 'not a url', '', null, 'https://user@contoso.example', 'HTTPS://X.EXAMPLE'];
  const safe = urls.map((u) => appSpec.isSafeHttpUrl(u));
  const parsed = ['https://contoso.example/a?b#c', 'nope'].map((t) => {
    try {
      const u = appSpec.facts.parseUrl(t);
      return { href: u.href, origin: u.origin, isUrl: u instanceof URL };
    } catch (error) {
      return { error: error.name, code: error.code };
    }
  });
  const calls = [];
  const gate = {
    off: featureFlags.exitIfDataverseOperationsDisabled({ env: {}, flags: {}, exit: (code) => { calls.push(['exit', code]); return `exited ${code}`; }, write: (s) => calls.push(['write', s]) }),
    on: String(featureFlags.exitIfDataverseOperationsDisabled({ env: { GENPAGE_ENABLE_DATAVERSE_OPERATIONS: '1' }, flags: {}, exit: () => calls.push(['exit when on']) })),
    calls,
  };
  const keysOf = (m) => Object.keys(m).map((k) => `${k}:${typeof m[k]}`);
  return JSON.stringify({
    buffers, sourceErrors, safe, parsed, gate,
    exports: {
      hash: keysOf(hash), contentHash: keysOf(contentHash), appSpec: keysOf(appSpec), appSpecFacts: Object.keys(appSpec.facts), commandState: keysOf(commandState),
      featureFlags: keysOf(featureFlags), appComponents: keysOf(appComponents), aiAppSettings: keysOf(aiAppSettings), lcidCultures: keysOf(lcidCultures),
    },
  });
}

module.exports = { hashVectors, contentHashVectors, appSpecVersionVectors, commandStateVectors, aiProofVectors, cultureVectors, featureFlagVectors, nodeVectors };
