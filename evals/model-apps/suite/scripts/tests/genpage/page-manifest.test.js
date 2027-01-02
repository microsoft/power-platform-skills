'use strict'; // @test area=genpage layer=unit kind=behaviour
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const {
  MANIFEST_SCHEMA_VERSION,
  manifestResourceName,
  buildManifest,
  serializeManifest,
  parseManifest,
  parseManifestBase64,
  reconcilePageIds,
} = require(path.join(PLUGIN_ROOT, 'engine', 'features', 'pages', 'manifest.js'));

// ---------- manifestResourceName ----------

test('manifestResourceName appends _pagemanifest to the app unique name', () => {
  assert.strictEqual(manifestResourceName('contoso_workorders'), 'contoso_workorders_pagemanifest');
});

// ---------- buildManifest ----------

test('buildManifest carries full page semantics keyed by key||name, omitting undefined fields', () => {
  const spec = {
    design: { theme: 'ocean' },
    pages: [
      {
        key: 'overview',
        name: 'Overview',
        purpose: 'At-a-glance',
        dataSources: ['contoso_wo'],
        navigatesTo: [{ targetKey: 'wo-detail', data: { id: 'string' } }],
        pageInput: { data: { id: 'string' } },
      },
      { name: 'Legacy' }, // no key → falls back to name; no optional fields → omitted
    ],
  };
  const m = buildManifest(spec, new Map([['overview', 'gp-1']]));
  assert.strictEqual(m.schemaVersion, MANIFEST_SCHEMA_VERSION);
  assert.deepStrictEqual(m.design, { theme: 'ocean' });
  assert.deepStrictEqual(m.pages[0], {
    key: 'overview',
    name: 'Overview',
    pageId: 'gp-1',
    purpose: 'At-a-glance',
    dataSources: ['contoso_wo'],
    navigatesTo: [{ targetKey: 'wo-detail', data: { id: 'string' } }],
    pageInput: { data: { id: 'string' } },
  });
  assert.deepStrictEqual(m.pages[1], { key: 'Legacy', name: 'Legacy' });
});

// ---------- serializeManifest / parseManifest round-trip ----------

test('serializeManifest then parseManifest round-trips', () => {
  const m = buildManifest({ pages: [{ key: 'a', name: 'A' }] }, new Map());
  assert.deepStrictEqual(parseManifest(serializeManifest(m)), m);
});

// ---------- parseManifest: structure ----------

test('parseManifest is fail-closed on structure: bad JSON / wrong schemaVersion / non-array pages / missing version', () => {
  assert.strictEqual(parseManifest('not json{'), null);
  assert.strictEqual(parseManifest(JSON.stringify({ schemaVersion: 999, pages: [] })), null);
  assert.strictEqual(parseManifest(JSON.stringify({ schemaVersion: 1, pages: 'x' })), null);
  assert.strictEqual(parseManifest(JSON.stringify({ pages: [] })), null);
});

// ---------- parseManifest: page schema ----------

test('parseManifest is fail-closed on page schema: missing key/name, duplicate key, malformed optional', () => {
  assert.strictEqual(parseManifest(JSON.stringify({ schemaVersion: 1, pages: [{ name: 'NoKey' }] })), null);
  assert.strictEqual(parseManifest(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'a' }] })), null); // no name
  assert.strictEqual(parseManifest(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'a', name: 'A' }, { key: 'a', name: 'A2' }] })), null); // duplicate key
  assert.strictEqual(parseManifest(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'a', name: 'A', dataSources: 'x' }] })), null); // dataSources not array
  assert.strictEqual(parseManifest(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'a', name: 'A', navigatesTo: 'x' }] })), null); // navigatesTo not array
  assert.strictEqual(parseManifest(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'a', name: 'A', pageInput: [] }] })), null); // pageInput not object
  assert.strictEqual(parseManifest(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'a', name: 'A', pageId: '' }] })), null); // empty pageId
});

// ---- per-element dataSources validation ----

test('parseManifest REJECTS a non-string dataSources element', () => {
  assert.strictEqual(
    parseManifest(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'a', name: 'A', dataSources: [123] }] })),
    null, 'number element',
  );
  assert.strictEqual(
    parseManifest(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'a', name: 'A', dataSources: [null] }] })),
    null, 'null element',
  );
  assert.strictEqual(
    parseManifest(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'a', name: 'A', dataSources: [{}] }] })),
    null, 'object element',
  );
});

// ---- per-entry navigatesTo validation ----

test('parseManifest REJECTS a malformed navigatesTo entry', () => {
  // missing targetKey
  assert.strictEqual(
    parseManifest(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'a', name: 'A', navigatesTo: [{}] }] })),
    null, 'no targetKey',
  );
  // targetKey not a string
  assert.strictEqual(
    parseManifest(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'a', name: 'A', navigatesTo: [{ targetKey: 123 }] }] })),
    null, 'targetKey number',
  );
  // data present but not a plain object
  assert.strictEqual(
    parseManifest(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'a', name: 'A', navigatesTo: [{ targetKey: 'x', data: 'bad' }] }] })),
    null, 'data string',
  );
  // data is an array (not a plain object)
  assert.strictEqual(
    parseManifest(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'a', name: 'A', navigatesTo: [{ targetKey: 'x', data: [] }] }] })),
    null, 'data array',
  );
});

// ---- key grammar ----

test('parseManifest REJECTS a bad key grammar', () => {
  // uppercase — grammar is lowercase alphanumeric + hyphens only
  assert.strictEqual(
    parseManifest(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'Overview', name: 'A' }] })), null, 'uppercase',
  );
  // underscore not allowed
  assert.strictEqual(
    parseManifest(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'wo_detail', name: 'A' }] })), null, 'underscore',
  );
  // must not start with dash
  assert.strictEqual(
    parseManifest(JSON.stringify({ schemaVersion: 1, pages: [{ key: '-lead', name: 'A' }] })), null, 'leading dash',
  );
  // must not end with dash
  assert.strictEqual(
    parseManifest(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'lead-', name: 'A' }] })), null, 'trailing dash',
  );
  // space not allowed
  assert.strictEqual(
    parseManifest(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'a b', name: 'A' }] })), null, 'space',
  );
});

// ---- purpose type ----

test('parseManifest REJECTS a non-string purpose field', () => {
  assert.strictEqual(
    parseManifest(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'a', name: 'A', purpose: 123 }] })),
    null, 'number purpose',
  );
  assert.strictEqual(
    parseManifest(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'a', name: 'A', purpose: {} }] })),
    null, 'object purpose',
  );
});

// ---- source discriminated validation ----

test('parseManifest REJECTS a malformed source field', () => {
  // source is not an object
  assert.strictEqual(
    parseManifest(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'a', name: 'A', source: 'tsx' }] })),
    null, 'source string',
  );
  // source.kind not recognized
  assert.strictEqual(
    parseManifest(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'a', name: 'A', source: { kind: 'bad' } }] })),
    null, 'bad kind',
  );
  // kind:tsx without a codeFile
  assert.strictEqual(
    parseManifest(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'a', name: 'A', source: { kind: 'tsx' } }] })),
    null, 'tsx no codeFile',
  );
});

test('parseManifest ACCEPTS valid source shapes', () => {
  assert.notStrictEqual(
    parseManifest(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'a', name: 'A', source: { kind: 'intent' } }] })),
    null, 'intent shape',
  );
  assert.notStrictEqual(
    parseManifest(JSON.stringify({ schemaVersion: 1, pages: [{ key: 'a', name: 'A', source: { kind: 'tsx', codeFile: 'pages/a.tsx' } }] })),
    null, 'tsx shape',
  );
});

// ---- top-level design ----

test('parseManifest REJECTS an invalid top-level design field', () => {
  assert.strictEqual(
    parseManifest(JSON.stringify({ schemaVersion: 1, pages: [], design: 'string' })),
    null, 'design string',
  );
  assert.strictEqual(
    parseManifest(JSON.stringify({ schemaVersion: 1, pages: [], design: [] })),
    null, 'design array',
  );
  assert.strictEqual(
    parseManifest(JSON.stringify({ schemaVersion: 1, pages: [], design: null })),
    null, 'design null',
  );
});

// ---------- parseManifestBase64 ----------

test('parseManifestBase64 decodes then parses (fail-closed on garbage)', () => {
  const m = buildManifest({ pages: [{ key: 'a', name: 'A' }] }, new Map());
  const b64 = Buffer.from(serializeManifest(m), 'utf8').toString('base64');
  assert.deepStrictEqual(parseManifestBase64(b64), m);
  assert.strictEqual(parseManifestBase64('@@ not base64 json @@'), null);
});

// parseManifestBase64 decodes with the engine's base64 and UTF-8, not Buffer, so it is held to what the Buffer reading gave on texts
// where Node's lenient decode matters: whitespace and wrapped lines, the url-safe alphabet, a '=' mid-text, a cut tail, a byte order mark,
// bytes that are not UTF-8 (each read as U+FFFD), code units above 0xFF, and the empty text.
// A code unit above 0xFF is read by its low byte ('\u0141' as 'A', '\u013d' as '='), as Buffer.from read it until Node 22.24.0,
// whose Buffer.from no longer does. So the Buffer reading is taken of the text's low bytes, which every Node reads the same way, and
// the texts with such units are also pinned to their literal answer.
test('parseManifestBase64 reads every text as Buffer.from(text, \'base64\').toString(\'utf8\') did, a code unit above 0xFF by its low byte', () => {
  const lowBytes = (text) => text.replace(/[\u0100-\uffff]/g, (c) => String.fromCharCode(c.charCodeAt(0) & 0xff));
  const bufferReading = (b64) => (typeof b64 === 'string' && b64 ? parseManifest(Buffer.from(lowBytes(b64), 'base64').toString('utf8')) : null);
  const manifests = [
    buildManifest({ pages: [{ key: 'a', name: 'A' }] }, new Map()),
    buildManifest({ pages: [{ key: 'orders', name: 'Commandes \u00e9t\u00e9 \u{1f4e6}', purpose: '\u65e5\u672c' }] }, new Map([['orders', '13ecbc57-a3a4-4132-b0a2-a6c6b12691e8']])),
  ];
  const texts = [undefined, null, 42, '', '=', '====', 'QQ', 'QQ=x'];
  for (const m of manifests) {
    const bytes = Buffer.from(serializeManifest(m), 'utf8');
    const b64 = bytes.toString('base64');
    // Every 'A' as U+0141 reads as the same text, so the manifest parses; the first 'A' as U+013D ('=' by its low byte) cuts the JSON.
    assert.ok(b64.includes('A') && b64.indexOf('A') < b64.length - 4, 'the sample has an A to replace');
    assert.deepStrictEqual(parseManifestBase64(b64.replace(/A/g, '\u0141')), m);
    assert.strictEqual(parseManifestBase64(b64.replace(/A/, '\u013d')), null);
    texts.push(b64, b64.replace(/.{8}/g, '$&\r\n'), ` ${b64}\t`, b64.replace(/\+/g, '-').replace(/\//g, '_'), b64.replace(/=+$/, ''));
    texts.push(b64.slice(0, 12) + '=' + b64.slice(12), b64.slice(0, -3), b64.replace(/A/g, '\u0141'), b64.replace(/A/, '\u013d'));
    texts.push(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), bytes]).toString('base64'));
    const name = bytes.indexOf('"A"') >= 0 ? bytes.indexOf('"A"') + 1 : bytes.indexOf('Commandes');
    for (const bad of [[0xff], [0xc3], [0xe2, 0x82], [0xed, 0xa0, 0x80], [0xf4, 0x90, 0x80, 0x80], [0xc0, 0xaf]]) {
      texts.push(Buffer.concat([bytes.subarray(0, name), Buffer.from(bad), bytes.subarray(name)]).toString('base64'));
    }
  }
  const seen = { parsed: 0, refused: 0 };
  for (const text of texts) {
    const expected = bufferReading(text);
    assert.deepStrictEqual(parseManifestBase64(text), expected, JSON.stringify(text));
    seen[expected ? 'parsed' : 'refused'] += 1;
  }
  assert.ok(seen.parsed >= 15 && seen.refused >= 8, `the corpus holds both answers: ${JSON.stringify(seen)}`);
});

// ---------- reconcilePageIds (4-arg: pages, manifest, existenceIds, sitemapIds) ----------
// Three-authority + provenance model: spec pageId (provenance-gated), manifest id
// (existence-confirmed, crash-safe), absent (create). No name-based lookup.
// Returns { keyToId, absentKeys, conflicts }.

const GP_O = '13ecbc57-a3a4-4132-b0a2-a6c6b12691e8';
const GP_D = '5c0a4889-45fd-46ea-91a8-ff876914d644';
const MAN_2 = {
  schemaVersion: 1,
  pages: [
    { key: 'overview', name: 'Overview', pageId: GP_O },
    { key: 'order-detail', name: 'Order Detail', pageId: GP_D },
  ],
};
const STORED_NAMES = new Map([[GP_O, 'Overview'], [GP_D, 'Order Detail']]);
const CREATED_IDS = new Map([['overview', new Set([GP_O])], ['order-detail', new Set([GP_D])]]);

// (f) manifest id ∈ existenceIds → reuse — case-insensitive match
test('reconcilePageIds: manifest id ∈ existence → reuse', () => {
  const pages = [{ key: 'overview', name: 'Overview' }, { key: 'order-detail', name: 'Order Detail' }];
  const { keyToId, absentKeys, conflicts } = reconcilePageIds(pages, MAN_2, [GP_O.toUpperCase(), GP_D], [], STORED_NAMES, CREATED_IDS);
  assert.strictEqual(keyToId.get('overview'), GP_O);
  assert.strictEqual(keyToId.get('order-detail'), GP_D);
  assert.deepStrictEqual(absentKeys, []);
  assert.deepStrictEqual(conflicts, []);
});

// Crash-safety: manifest id ∈ existence but NOT yet in sitemap (finalizer died) → reuse, not re-create
test('reconcilePageIds: crash-safety — manifest id in existence but not in sitemap → reused', () => {
  const { keyToId, absentKeys } = reconcilePageIds(
    [{ key: 'overview', name: 'Overview' }], MAN_2, [GP_O], [], STORED_NAMES, CREATED_IDS,
  );
  assert.strictEqual(keyToId.get('overview'), GP_O, 'reused from existence — not re-created');
  assert.deepStrictEqual(absentKeys, []);
});

// (g) manifest id NOT in existenceIds → absent (crash-safe / deleted in Maker)
test('reconcilePageIds: manifest id NOT in existence → absent (create)', () => {
  const { keyToId, absentKeys } = reconcilePageIds(
    [{ key: 'overview', name: 'Overview' }], MAN_2, [], [],
  );
  assert.strictEqual(keyToId.has('overview'), false);
  assert.deepStrictEqual(absentKeys, ['overview']);
});

// No manifest + no spec pageId → absent (no name lookup in the new implementation)
test('reconcilePageIds: no manifest, no spec pageId → absent', () => {
  const { absentKeys } = reconcilePageIds([{ key: 'new', name: 'New' }], null, [], []);
  assert.deepStrictEqual(absentKeys, ['new']);
});

// Two creation receipts of one key, both pages live: an earlier build made the page twice and cannot say which is the app's. Reading
// that as "absent" would make a third; reading it as the first would take over one of the two unasked.
test('reconcilePageIds: two live creation receipts for one key are a conflict, never absent and never a guess', () => {
  const twice = new Map([['overview', new Set([GP_O, GP_D])]]);
  const names = new Map([[GP_O, 'Overview'], [GP_D, 'Overview']]);
  const page = [{ key: 'overview', name: 'Overview' }];
  const { keyToId, absentKeys, conflicts } = reconcilePageIds(page, null, [GP_O, GP_D], [], names, twice);
  assert.deepStrictEqual(conflicts, [{ key: 'overview', reason: 'multiple-created-page-ids', pageIds: [GP_O, GP_D] }]);
  assert.deepStrictEqual(absentKeys, [], 'not created a third time');
  assert.strictEqual(keyToId.has('overview'), false, 'neither page is taken');
  // One of the two deleted since: the other is the only candidate, and its receipt and name prove it.
  const settled = reconcilePageIds(page, null, [GP_D], [], names, twice);
  assert.deepStrictEqual([settled.keyToId.get('overview'), settled.absentKeys, settled.conflicts], [GP_D, [], []]);
});

// (a) spec pageId ∈ sitemapIds → binds (edit-snapshot adoption, ownership proven by membership)
test('reconcilePageIds: spec pageId ∈ sitemapIds → binds (edit-snapshot adoption)', () => {
  const STRAY = 'aabbccdd-1234-4567-89ab-ccddeeff0011';
  const { keyToId, conflicts } = reconcilePageIds(
    [{ key: 'overview', name: 'Overview', pageId: STRAY }],
    null, [STRAY], [STRAY],
  );
  assert.strictEqual(keyToId.get('overview'), STRAY);
  assert.deepStrictEqual(conflicts, []);
});

// (b) spec pageId === manifest id → binds (manifest agreement — consistent edit-snapshot)
test('reconcilePageIds: spec pageId === manifest id → binds (manifest agreement)', () => {
  const { keyToId, conflicts } = reconcilePageIds(
    [{ key: 'overview', name: 'Overview', pageId: GP_O }],
    MAN_2, [GP_O], [], STORED_NAMES, CREATED_IDS,
  );
  assert.strictEqual(keyToId.get('overview'), GP_O);
  assert.deepStrictEqual(conflicts, []);
});

// (c) spec pageId ∈ existence but NOT in sitemap, != stale manifest id → unprovenanced → NOT bound
test('reconcilePageIds: a live unproven spec pageId halts rather than falling to absent', () => {
  const STRAY = 'aabbccdd-1234-4567-89ab-ccddeeff0011';
  // GP_D is the manifest id for 'overview' in MAN_STALE; it is stale (not in existenceIds).
  // STRAY is live env-wide but is NOT in this app's sitemap and != GP_D → unprovenanced.
  const MAN_STALE = { schemaVersion: 1, pages: [{ key: 'overview', name: 'Overview', pageId: GP_D }] };
  const { keyToId, absentKeys, conflicts } = reconcilePageIds(
    [{ key: 'overview', name: 'Overview', pageId: STRAY }],
    MAN_STALE, [STRAY], [],
  );
  assert.notStrictEqual(keyToId.get('overview'), STRAY, 'stray id must NOT be bound');
  assert.deepStrictEqual(absentKeys, [], 'a live unproven id cannot be hidden by recreating the page');
  assert.strictEqual(conflicts[0].reason, 'unproven-manifest-id');
});

// Stale spec pageId (not in existenceIds) falls through to the manifest
test('reconcilePageIds: stale spec pageId (not in existence) falls through to manifest', () => {
  const STALE = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
  const { keyToId } = reconcilePageIds(
    [{ key: 'overview', name: 'Overview', pageId: STALE }],
    MAN_2, [GP_O], [], STORED_NAMES, CREATED_IDS,
  );
  assert.strictEqual(keyToId.get('overview'), GP_O, 'manifest id wins when spec id is stale');
});

// (d) spec pageId != manifest id, BOTH live → spec-manifest-disagree conflict
test('reconcilePageIds: spec pageId != manifest id, both live → spec-manifest-disagree conflict', () => {
  // spec says GP_D for key 'overview'; MAN_2 says GP_O for key 'overview'; BOTH are in existence
  const { keyToId, conflicts } = reconcilePageIds(
    [{ key: 'overview', name: 'Overview', pageId: GP_D }],
    MAN_2, [GP_O, GP_D], [],
  );
  assert.strictEqual(keyToId.has('overview'), false, 'must NOT bind when identities disagree');
  assert.strictEqual(conflicts.length, 1);
  assert.strictEqual(conflicts[0].reason, 'spec-manifest-disagree');
  assert.strictEqual(conflicts[0].key, 'overview');
  assert.strictEqual(conflicts[0].pageId, GP_D);
  assert.strictEqual(conflicts[0].manifestId, GP_O);
});

// (e) spec pageId not a valid 36-char GUID → invalid-pageid conflict
test('reconcilePageIds: spec pageId not a GUID → invalid-pageid conflict', () => {
  const { keyToId, conflicts } = reconcilePageIds(
    [{ key: 'overview', name: 'Overview', pageId: 'not-a-guid' }],
    null, [], [],
  );
  assert.strictEqual(keyToId.has('overview'), false, 'must NOT bind an invalid-format pageId');
  assert.strictEqual(conflicts.length, 1);
  assert.strictEqual(conflicts[0].reason, 'invalid-pageid');
  assert.strictEqual(conflicts[0].key, 'overview');
  assert.strictEqual(conflicts[0].pageId, 'not-a-guid');
});

// (h) two distinct keys resolving to the same live id → 1:1 identity conflict
test('reconcilePageIds: two keys → one live id → 1:1 identity conflict', () => {
  const pages = [
    { key: 'a', name: 'A', pageId: GP_O },
    { key: 'b', name: 'B', pageId: GP_O },
  ];
  // GP_O is in sitemap → both bind via provenance (proven this app's page); 1:1 guard then fires
  const { conflicts } = reconcilePageIds(pages, null, [GP_O], [GP_O]);
  assert.strictEqual(conflicts.length, 1);
  assert.strictEqual(conflicts[0].pageId, GP_O);
  assert.deepStrictEqual(conflicts[0].keys.sort(), ['a', 'b']);
});

// (i) parseManifest rejects duplicate pageIds (1:1 key↔id identity, case-insensitive)
test('parseManifest REJECTS two keys mapping to the same pageId (case-insensitive)', () => {
  const dup = JSON.stringify({
    schemaVersion: 1,
    pages: [
      { key: 'a', name: 'A', pageId: GP_O },
      { key: 'b', name: 'B', pageId: GP_O.toUpperCase() },
    ],
  });
  assert.strictEqual(parseManifest(dup), null);
});

// The manifest is a STORED artifact — it lives in the solution and can be edited, truncated or
// produced by an older build. Parsing it loosely defeats the point of parsing it at all: a
// `directEntry` whose behavior is bogus would round-trip into a rebuild and fail App Spec
// validation there, far from its cause. Reject it here instead.
test('parseManifest rejects a directEntry whose behavior is not a legal value', () => {
  const good = {
    schemaVersion: 1,
    pages: [{ key: 'detail', name: 'Detail', pageId: '11111111-1111-1111-1111-111111111111',
      pageInput: { data: { orderId: 'string' } }, directEntry: { behavior: 'selector' } }],
  };
  assert.ok(parseManifest(JSON.stringify(good)), 'a legal behavior parses');

  for (const behavior of ['shrug', '', null, 123, undefined]) {
    const bad = JSON.parse(JSON.stringify(good));
    bad.pages[0].directEntry = behavior === undefined ? {} : { behavior };
    assert.strictEqual(parseManifest(JSON.stringify(bad)), null,
      `directEntry.behavior=${JSON.stringify(behavior)} must be rejected whole`);
  }

  // Both legal behaviours parse, and an absent directEntry is still fine (only pages with
  // pageInput are required to carry one, and that rule lives in App Spec validation).
  for (const behavior of ['selector', 'emptyState']) {
    const ok = JSON.parse(JSON.stringify(good));
    ok.pages[0].directEntry = { behavior };
    assert.ok(parseManifest(JSON.stringify(ok)), behavior + ' must parse');
  }
  const noDe = JSON.parse(JSON.stringify(good));
  delete noDe.pages[0].directEntry;
  delete noDe.pages[0].pageInput;
  assert.ok(parseManifest(JSON.stringify(noDe)), 'a page with neither field parses');
});
