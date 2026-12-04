'use strict';
// The web-resource vectors: what the build's declared web-resource reconcile (engine/features/web-resources/web-resource-reconcile.js) and the content
// comparison behind its reuse line and verify's check (host/web-resource-content.js) answer, for every decision they make. These
// modules CREATE and UPDATE web resources in a user's environment and decide "changed / unchanged" by comparing bytes, so the
// vectors record every request they send (each GET path, each createWebResource / updateWebResource call with its whole body),
// every plan and result, and every receipt they note or clear.
//
// They were first run on the modules as they were before their logic moved into the engine; fixtures/web-resource-golden.json is
// what they answered. The text content cases cover what a file read gives: LF, CRLF, a byte order mark (kept), bytes that are not
// UTF-8 (each maximal ill-formed subpart read as U+FFFD), text beyond ASCII, an empty file, a missing file and a path that leaves
// the app folder. The binary cases cover base64 of every length 0–5 (padding and a trailing group that is not a multiple of 3) and
// the forms Buffer reads leniently (whitespace, the url-safe alphabet, an '=' in the middle, a lone trailing character).
//
// This file requires nothing: it runs as it is in the hosting worker's strict realm (engine/tests/helpers/hosted-realm.js) over the
// engine modules and in-memory ports, as well as in Node over the library bindings. `api` hands it the module functions:
//   { reconcile: <the reconcile exports>, content: { webResourceOpts, webResourceContentState }, appDir }

const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const C = '33333333-3333-3333-3333-333333333333';
const DEP1 = '44444444-4444-4444-4444-444444444444';
const DEP2 = '55555555-5555-5555-5555-555555555555';
const NAME = 'contoso_/scripts/form.js';
const PNG = 'contoso_/images/logo.png';

// The app folder's files, as bytes (a host writes them where `appDir` points).
const FILES = Object.freeze({
  'scripts/lf.js': [97, 10, 98, 10],
  'scripts/crlf.js': [97, 13, 10, 98, 13, 10],
  'scripts/bom.js': [239, 187, 191, 120],
  'scripts/bad.js': [97, 255, 98, 195],
  'scripts/nonascii.js': [195, 169, 226, 130, 172, 240, 159, 152, 128],
  'scripts/empty.js': [],
  'scripts/gone.js': [120],
  'scripts/dir.js': [120],
  'scripts/locked.js': [120],
});

// Files the app-source resolver accepts but whose read then fails, as a read can after the path is confined: the file removed in
// between (ENOENT), a folder put in its place (EISDIR), or a permission refusal (EACCES). Each host makes its own read of these
// throw readFailure's error (the Node runner over fs.readFileSync, the memory host over files.readText). The message names no path,
// so it reads the same on every platform and in every host.
const READ_FAILS = Object.freeze({ 'scripts/gone.js': 'ENOENT', 'scripts/dir.js': 'EISDIR', 'scripts/locked.js': 'EACCES' });
function readFailure(file) {
  const at = String(file).replace(/\\/g, '/');
  for (const rel of Object.keys(READ_FAILS)) {
    if (at.endsWith(`/${rel}`)) {
      const err = new Error(`${READ_FAILS[rel]}: the read of the source file failed`);
      err.code = READ_FAILS[rel];
      return err;
    }
  }
  return null;
}

// Base64 of each file's bytes, of the bytes a UTF-8 read and write of it gives, and of a few other texts.
const B64 = Object.freeze({
  lf: 'YQpiCg==',
  crlf: 'YQ0KYg0K',
  bom: '77u/eA==',
  badRaw: 'Yf9iww==',
  badDecoded: 'Ye+/vWLvv70=',
  nonascii: 'w6nigqzwn5iA',
  lone: 'Ye+/vWI=',
});

// Base64 texts a published read or a spec can hold: lengths 0–5 of bytes, and the lenient forms Buffer accepts.
const BASE64_FORMS = Object.freeze([
  '', 'AA==', 'AAE=', 'AAEC', 'AAECAw==', 'AAECAwQ=',
  'AAEC\n', ' A A E C ', 'AAECAw', 'AAECAwQ', 'AAECA', '+/+/', '-_-_', 'QU=JD', 'Q', 'QR==', 'QQ==', '\u0141\u0141\u0141\u0141', '@@@@',
]);

const errorOf = (err) => ({ threw: { code: err && err.code !== undefined ? err.code : null, reason: err && err.reason !== undefined ? err.reason : null, message: String(err && err.message) } });

function contentVectors({ content, appDir }) {
  const specs = [
    { name: 'inline text', wr: { name: NAME, content: 'alert(1);\n' }, deployed: ['YWxlcnQoMSk7Cg==', 'YWxlcnQoMSk7DQo=', ''] },
    { name: 'inline empty text', wr: { name: NAME, content: '' }, deployed: ['', 'AA==', ' '] },
    { name: 'inline lone surrogate', wr: { name: NAME, content: 'a\ud800b' }, deployed: [B64.lone, 'YdiAYg=='] },
    { name: 'inline non-string', wr: { name: NAME, content: 12 }, deployed: ['MTI=', 'MTM='] },
    { name: 'inline null', wr: { name: NAME, content: null }, deployed: ['bnVsbA==', ''] },
    { name: 'no content at all', wr: { name: NAME, displayName: 'Form', description: 'the form script', type: 'JS' }, deployed: ['', 'AA=='] },
    { name: 'contentBase64 wins', wr: { name: PNG, type: 'png', contentBase64: 'AAEC', content: 'ignored', contentPath: 'scripts/lf.js' }, deployed: ['AAEC', 'AAED', 'AA EC'] },
    { name: 'contentBase64 non-string', wr: { name: PNG, type: 'png', contentBase64: 1234 }, deployed: ['1234', '1235'] },
    { name: 'contentBase64 null', wr: { name: PNG, type: 'png', contentBase64: null }, deployed: ['bnVsbA==', 'null', ''] },
    { name: 'content wins over contentPath', wr: { name: NAME, content: 'x', contentPath: 'scripts/missing.js' }, deployed: ['eA=='] },
    { name: 'contentPath LF', wr: { name: NAME, contentPath: 'scripts/lf.js' }, deployed: [B64.lf, B64.crlf] },
    { name: 'contentPath CRLF', wr: { name: NAME, contentPath: 'scripts/crlf.js' }, deployed: [B64.crlf, B64.lf] },
    { name: 'contentPath BOM', wr: { name: NAME, contentPath: 'scripts/bom.js' }, deployed: [B64.bom, 'eA=='] },
    { name: 'contentPath not UTF-8', wr: { name: NAME, contentPath: 'scripts/bad.js' }, deployed: [B64.badRaw, B64.badDecoded] },
    { name: 'contentPath non-ASCII', wr: { name: NAME, contentPath: 'scripts/nonascii.js' }, deployed: [B64.nonascii, ''] },
    { name: 'contentPath empty file', wr: { name: NAME, contentPath: 'scripts/empty.js' }, deployed: ['', '=', 'AA=='] },
    { name: 'contentPath backslash', wr: { name: NAME, contentPath: 'scripts\\lf.js' }, deployed: [B64.lf] },
    { name: 'contentPath missing', wr: { name: NAME, contentPath: 'scripts/missing.js' }, deployed: ['', 'AA=='] },
    { name: 'contentPath escaping', wr: { name: NAME, contentPath: '../outside.js' }, deployed: [''] },
    { name: 'contentPath rooted', wr: { name: NAME, contentPath: '/etc/passwd' }, deployed: [''] },
    { name: 'contentPath a folder', wr: { name: NAME, contentPath: 'scripts' }, deployed: [''] },
    { name: 'contentPath read: file gone after it was confined', wr: { name: NAME, contentPath: 'scripts/gone.js' }, deployed: ['eA==', ''] },
    { name: 'contentPath read: a folder after it was confined', wr: { name: NAME, contentPath: 'scripts/dir.js' }, deployed: ['eA=='] },
    { name: 'contentPath read: permission refused', wr: { name: NAME, contentPath: 'scripts/locked.js' }, deployed: ['eA=='] },
    { name: 'contentPath with contentBase64 undefined', wr: { name: NAME, contentBase64: undefined, contentPath: 'scripts/missing.js' }, deployed: [''] },
  ];
  for (const form of BASE64_FORMS) specs.push({ name: `contentBase64 ${JSON.stringify(form)}`, wr: { name: PNG, type: 'png', contentBase64: form }, deployed: BASE64_FORMS });
  return specs.map(({ name, wr, deployed }) => {
    const out = { name };
    try { out.options = content.webResourceOpts(wr, appDir); } catch (err) { out.options = errorOf(err); }
    out.states = [...deployed, null, undefined, 42].map((d) => ({ deployed: d === undefined ? '<undefined>' : d, answer: content.webResourceContentState(wr, appDir, d) }));
    return out;
  });
}

// A Dataverse client that answers each kind of read from the scenario, in order (the last answer repeats), and records every path.
function fakeClient(answers, log) {
  const kindOf = (path) => {
    if (/RetrieveDependentComponents/.test(path)) return 'dependents';
    if (/RetrieveUnpublished\(\)/.test(path)) return 'saved';
    if (/\/webresourceset\?/.test(path)) return 'byName';
    if (/,content$/.test(path)) return 'published';
    return 'plain';
  };
  const used = {};
  const answer = async (path, how) => {
    log.push(`${how} ${path}`);
    const kind = kindOf(path);
    const list = answers[kind] || [{ status: 500, body: { error: { code: '0x80040216', message: 'no answer in this scenario' } } }];
    const at = Math.min(used[kind] || 0, list.length - 1);
    used[kind] = (used[kind] || 0) + 1;
    const a = list[at];
    if (a.throws) throw Object.assign(new Error(a.throws), { code: 'ECONNRESET' });
    return JSON.parse(JSON.stringify(a));
  };
  return { get: (path) => answer(path, 'GET'), getAbsolute: (url) => answer(url, 'GET-ABSOLUTE') };
}

function sdkError(spec) {
  const err = new Error(spec.message || 'the SDK call failed');
  if (spec.code !== undefined) err.code = spec.code;
  if (spec.id !== undefined) err.id = spec.id;
  if (spec.cause) Object.defineProperty(err, 'cause', { value: new Error('publish refused'), enumerable: false, configurable: true, writable: true });
  return err;
}

function fakeSdk(behaviour, log) {
  const run = async (what, args, spec) => {
    log.push({ call: what, args: JSON.parse(JSON.stringify(args)) });
    if (!spec) throw new Error(`the scenario does not expect ${what}`);
    if (spec.throws) throw sdkError(spec.throws);
    return JSON.parse(JSON.stringify(spec.answers));
  };
  return {
    createWebResource: (options) => run('createWebResource', [options], behaviour.create),
    updateWebResource: (id, body) => run('updateWebResource', [id, body], behaviour.update),
  };
}

const ok = (body) => ({ status: 200, body });
const absent = { status: 404, body: { error: { code: '0x80040217', message: 'webresource With Id = x Does Not Exist' } } };
const refusedRead = { status: 403, body: { error: { code: '0x80040220', message: 'not allowed' } } };
const row = (id, { name = NAME, type = 3, etag = 'W/"5197"' } = {}) => ({ '@odata.etag': etag, webresourceid: id, name, webresourcetype: type });
const content = (id, text) => ok({ webresourceid: id, content: text });
const deps = (...ids) => ok({ value: ids.map((id, i) => ({ dependentcomponenttype: i % 2 ? 60 : 26, dependentcomponentobjectid: id })) });

const TEXT = { name: NAME, reconcile: 'declared', content: 'alert(1);\n' };
const TEXT_B64 = 'YWxlcnQoMSk7Cg==';
const OTHER_B64 = 'b2xkKCk7Cg==';

// Each scenario: the spec, the answers its reads get, the SDK's behaviour, the build context, and whether to apply / settle.
function scenarios() {
  const unbound = (more = {}) => ({ byName: [ok({ value: [row(A)] })], dependents: [deps(DEP1, DEP2, DEP1)], plain: [ok(row(A))], saved: [ok(row(A))], ...more });
  const bound = (more = {}) => ({ saved: [ok(row(A))], plain: [ok(row(A))], ...more });
  return [
    { name: 'not declared', wr: { name: NAME, content: 'x' }, answers: {} },
    { name: 'no spec', wr: null, answers: {} },
    { name: 'external', wr: { ...TEXT, external: true }, answers: {} },
    { name: 'source unreadable', wr: { name: NAME, reconcile: 'declared', contentPath: 'scripts/missing.js' }, answers: {} },
    { name: 'source read refused after the path was confined', wr: { name: NAME, reconcile: 'declared', contentPath: 'scripts/locked.js' }, answers: {} },
    { name: 'no reads', wr: TEXT, noReads: true, answers: {} },
    { name: 'receipt names no row', wr: TEXT, recordedId: 'not-a-guid', answers: {} },
    { name: 'binding and receipt disagree', wr: TEXT, binding: { id: A, intentSha256: 'x', origin: 'created' }, recordedId: B, answers: {} },
    { name: 'bound row unreadable', wr: TEXT, binding: { id: A, intentSha256: 'x', origin: 'created' }, answers: { saved: [refusedRead] } },
    { name: 'bound row read throws', wr: TEXT, binding: { id: A, intentSha256: 'x', origin: 'created' }, answers: { saved: [{ throws: 'socket hang up' }] } },
    { name: 'bound row missing', wr: TEXT, binding: { id: A, intentSha256: 'x', origin: 'created' }, answers: { saved: [absent] } },
    { name: 'bound row renamed', wr: TEXT, binding: { id: A, intentSha256: 'x', origin: 'created' }, answers: { saved: [ok(row(A, { name: 'contoso_/other.js' }))] } },
    { name: 'bound row another id', wr: TEXT, binding: { id: A, intentSha256: 'x', origin: 'created' }, answers: { saved: [ok(row(B))] } },
    { name: 'bound row other type', wr: TEXT, binding: { id: A, intentSha256: 'x', origin: 'created' }, answers: { saved: [ok(row(A, { type: 2 }))] } },
    { name: 'bound row unknown type token passes', wr: { ...TEXT, type: 'wasm' }, binding: { id: A, intentSha256: 'x', origin: 'created' }, answers: bound({ saved: [ok(row(A, { type: 99 }))], plain: [ok(row(A, { type: 99 }))], published: [content(A, TEXT_B64)] }), apply: true },
    { name: 'saved change pending', wr: TEXT, binding: { id: A, intentSha256: 'x', origin: 'created' }, answers: bound({ saved: [ok(row(A, { etag: 'W/"5198"' }))] }) },
    { name: 'saved token malformed', wr: TEXT, binding: { id: A, intentSha256: 'x', origin: 'created' }, answers: bound({ saved: [ok(row(A, { etag: 'W/5198' }))] }) },
    { name: 'second read absent', wr: TEXT, binding: { id: A, intentSha256: 'x', origin: 'created' }, answers: bound({ plain: [absent] }) },
    { name: 'second read unreadable', wr: TEXT, binding: { id: A, intentSha256: 'x', origin: 'created' }, answers: bound({ plain: [refusedRead] }) },
    { name: 'second read another row', wr: TEXT, binding: { id: A, intentSha256: 'x', origin: 'created' }, answers: bound({ plain: [ok(row(A, { type: 2 }))] }) },
    { name: 'second read no token', wr: TEXT, binding: { id: A, intentSha256: 'x', origin: 'created' }, answers: bound({ plain: [ok({ ...row(A), '@odata.etag': undefined })] }) },
    { name: 'empty entity tags compare', wr: TEXT, binding: { id: A, intentSha256: 'x', origin: 'created' }, answers: bound({ saved: [ok(row(A, { etag: '""' }))], plain: [ok(row(A, { etag: '""' }))], published: [content(A, TEXT_B64)] }), apply: true },
    { name: 'published unreadable', wr: TEXT, binding: { id: A, intentSha256: 'x', origin: 'created' }, answers: bound({ published: [refusedRead] }) },
    { name: 'published no content property', wr: TEXT, binding: { id: A, intentSha256: 'x', origin: 'created' }, answers: bound({ published: [ok({ webresourceid: A })] }) },
    { name: 'published another id', wr: TEXT, binding: { id: A, intentSha256: 'x', origin: 'created' }, answers: bound({ published: [content(B, TEXT_B64)] }) },
    { name: 'published content not a string', wr: TEXT, binding: { id: A, intentSha256: 'x', origin: 'created' }, answers: bound({ published: [content(A, 12)] }) },
    { name: 'bound equal: noChange binds', wr: TEXT, binding: { id: A, intentSha256: 'x', origin: 'created' }, answers: bound({ published: [content(A, TEXT_B64)] }), apply: true },
    { name: 'bound equal with whitespace in the answer', wr: TEXT, binding: { id: A, intentSha256: 'x', origin: 'adopted' }, answers: bound({ published: [content(A, 'YWxl cnQo\nMSk7Cg')] }), apply: true },
    { name: 'bound drift refused', wr: TEXT, binding: { id: A, intentSha256: 'someone-else', origin: 'created' }, answers: bound({ published: [content(A, OTHER_B64)] }) },
    { name: 'bound drift approved: update', wr: TEXT, binding: { id: A, intentSha256: 'someone-else', origin: 'created' }, ctx: { authorizedOverwrite: [NAME] }, answers: bound({ published: [content(A, OTHER_B64)] }), sdk: { update: { answers: { id: A } } }, apply: true },
    { name: 'bound no drift: update', wr: TEXT, bindToLive: true, answers: bound({ published: [content(A, OTHER_B64)] }), sdk: { update: { answers: {} } }, apply: true },
    { name: 'bound display name and description changed only: noChange', wr: { ...TEXT, displayName: 'Renamed form script', description: 'now described' }, binding: { id: A, intentSha256: 'x', origin: 'created' }, answers: bound({ published: [content(A, TEXT_B64)] }), apply: true },
    { name: 'bound to live, display name changed only: noChange', wr: { ...TEXT, displayName: 'Renamed form script' }, bindToLive: true, answers: bound({ published: [content(A, TEXT_B64)] }), apply: true },
    { name: 'bound converged: noChange', wr: TEXT, binding: { id: A, intentSha256: 'older', origin: 'created' }, answers: bound({ published: [content(A, TEXT_B64)] }), apply: true },
    { name: 'clear refused', wr: { ...TEXT, content: '' }, bindToLive: true, answers: bound({ published: [content(A, OTHER_B64)] }) },
    { name: 'clear approved', wr: { ...TEXT, content: '' }, bindToLive: true, ctx: { authorizedDestructive: true }, answers: bound({ published: [content(A, OTHER_B64)] }), sdk: { update: { answers: {} } }, apply: true },
    { name: 'clear of an emptied row: noChange', wr: { ...TEXT, content: '' }, binding: { id: A, intentSha256: 'x', origin: 'created' }, answers: bound({ published: [content(A, null)] }), apply: true },
    { name: 'update unconfirmed, publish completed, published holds', wr: TEXT, bindToLive: true, answers: bound({ published: [content(A, OTHER_B64), content(A, TEXT_B64)] }), sdk: { update: { throws: { code: 'WEB_RESOURCE_UNVERIFIED', id: A } } }, apply: true },
    { name: 'update unconfirmed emptying, published reads null', wr: { ...TEXT, content: '' }, bindToLive: true, ctx: { authorizedDestructive: [NAME] }, answers: bound({ published: [content(A, OTHER_B64), content(A, null)] }), sdk: { update: { throws: { code: 'WEB_RESOURCE_UNVERIFIED', id: A } } }, apply: true },
    { name: 'update unconfirmed, published other bytes', wr: TEXT, bindToLive: true, answers: bound({ published: [content(A, OTHER_B64)] }), sdk: { update: { throws: { code: 'WEB_RESOURCE_UNVERIFIED', id: A } } }, receipts: 'ok', apply: true },
    { name: 'update unconfirmed with a cause', wr: TEXT, bindToLive: true, answers: bound({ published: [content(A, OTHER_B64), content(A, TEXT_B64)] }), sdk: { update: { throws: { code: 'WEB_RESOURCE_UNVERIFIED', id: A, cause: true } } }, receipts: 'ok', apply: true },
    { name: 'update unconfirmed naming another row', wr: TEXT, bindToLive: true, answers: bound({ published: [content(A, OTHER_B64), content(A, TEXT_B64)] }), sdk: { update: { throws: { code: 'WEB_RESOURCE_UNVERIFIED', id: C } } }, receipts: 'ok', apply: true },
    { name: 'update unconfirmed, receipt not noted', wr: TEXT, bindToLive: true, answers: bound({ published: [content(A, OTHER_B64)] }), sdk: { update: { throws: { code: 'WEB_RESOURCE_UNVERIFIED', cause: true } } }, receipts: 'fails', apply: true },
    { name: 'update unconfirmed, receipt store throws', wr: TEXT, bindToLive: true, answers: bound({ published: [content(A, OTHER_B64)] }), sdk: { update: { throws: { code: 'WEB_RESOURCE_UNVERIFIED', cause: true } } }, receipts: 'throws', apply: true },
    { name: 'update unconfirmed, no reads to confirm', wr: TEXT, bindToLive: true, applyWithoutReads: true, answers: bound({ published: [content(A, OTHER_B64)] }), sdk: { update: { throws: { code: 'WEB_RESOURCE_UNVERIFIED', id: A } } }, receipts: 'ok', apply: true },
    { name: 'update throws another code', wr: TEXT, bindToLive: true, answers: bound({ published: [content(A, OTHER_B64)] }), sdk: { update: { throws: { code: 'INVALID_ARGUMENT' } } }, apply: true },
    { name: 'update throws no code', wr: TEXT, bindToLive: true, answers: bound({ published: [content(A, OTHER_B64)] }), sdk: { update: { throws: { message: 'boom' } } }, apply: true },
    { name: 'binary update sends contentBase64 as given', wr: { name: PNG, type: 'png', reconcile: 'declared', contentBase64: 'AAEC AwQ=' }, bindToLive: true, answers: bound({ saved: [ok(row(A, { name: PNG, type: 5 }))], plain: [ok(row(A, { name: PNG, type: 5 }))], published: [content(A, 'AAEC')] }), sdk: { update: { answers: {} } }, apply: true },
    { name: 'binary lenient forms equal: noChange', wr: { name: PNG, type: 'png', reconcile: 'declared', contentBase64: '-_-_' }, binding: { id: A, intentSha256: 'x', origin: 'created' }, answers: bound({ saved: [ok(row(A, { name: PNG, type: 5 }))], plain: [ok(row(A, { name: PNG, type: 5 }))], published: [content(A, '+/+/')] }), apply: true },
    { name: 'binary "=" in the middle', wr: { name: PNG, type: 'png', reconcile: 'declared', contentBase64: 'QU=JD' }, binding: { id: A, intentSha256: 'x', origin: 'created' }, answers: bound({ saved: [ok(row(A, { name: PNG, type: 5 }))], plain: [ok(row(A, { name: PNG, type: 5 }))], published: [content(A, 'QU')] }), apply: true },
    { name: 'binary type mismatch by name', wr: { name: PNG, type: 'png', reconcile: 'declared', contentBase64: 'AA==' }, answers: { byName: [ok({ value: [row(A, { name: PNG, type: 3 })] })] } },
    { name: 'receipt: rewrite and clear', wr: TEXT, recordedId: A.toUpperCase(), ctx: { authorizedAdoption: true }, answers: unbound({ published: [content(A, TEXT_B64)] }), sdk: { update: { answers: {} } }, receipts: 'ok', apply: true, settle: true },
    { name: 'receipt with a binding: rewrite', wr: TEXT, bindToLive: true, recordedId: A, answers: bound({ published: [content(A, TEXT_B64)] }), sdk: { update: { answers: {} } }, receipts: 'ok', apply: true, settle: true },
    { name: 'receipt drift refused', wr: TEXT, binding: { id: A, intentSha256: 'someone-else', origin: 'created' }, recordedId: A, answers: bound({ published: [content(A, OTHER_B64)] }) },
    { name: 'receipt unapproved: adoption refused', wr: TEXT, recordedId: A, answers: unbound({ published: [content(A, TEXT_B64)] }) },
    { name: 'receipt row: dependents unreadable', wr: TEXT, recordedId: A, answers: unbound({ dependents: [refusedRead] }) },
    { name: 'receipt write unconfirmed: settle keeps it', wr: TEXT, recordedId: A, ctx: { authorizedAdoption: [NAME] }, answers: unbound({ published: [content(A, OTHER_B64)] }), sdk: { update: { throws: { code: 'WEB_RESOURCE_UNVERIFIED', cause: true } } }, receipts: 'ok', apply: true, settle: true },
    { name: 'by name unreadable', wr: TEXT, answers: { byName: [refusedRead] } },
    { name: 'by name malformed row', wr: TEXT, answers: { byName: [ok({ value: [{ name: NAME, webresourceid: 'nope' }] })] } },
    { name: 'by name no value', wr: TEXT, answers: { byName: [ok({})] } },
    { name: 'by name ambiguous', wr: TEXT, answers: { byName: [ok({ value: [row(A), row(B, { name: NAME.toUpperCase() })] })] } },
    { name: 'by name another case only', wr: TEXT, answers: { byName: [ok({ value: [row(A, { name: 'contoso_/scripts/other.js' })] })] }, ctx: { creates: 'created' }, sdk: { create: { answers: { id: C, name: NAME } } }, apply: true },
    { name: 'by name paged', wr: TEXT, answers: { byName: [ok({ value: [], '@odata.nextLink': 'https://contoso.crm.dynamics.com/api/data/v9.2/webresourceset?$skiptoken=1' }), ok({ value: [row(A)] })], dependents: [deps(DEP1)], saved: [ok(row(A))], published: [content(A, TEXT_B64)] }, apply: true },
    { name: 'by name type mismatch', wr: TEXT, answers: { byName: [ok({ value: [row(A, { type: 1 })] })] } },
    { name: 'unbound: no dependents reader', wr: TEXT, noDependents: true, answers: unbound() },
    { name: 'unbound: dependents reader throws', wr: TEXT, answers: unbound({ dependents: [{ throws: 'reset' }] }) },
    { name: 'unbound: dependents malformed', wr: TEXT, answers: unbound({ dependents: [ok({ value: [{ dependentcomponenttype: '60', dependentcomponentobjectid: DEP1 }] })] }) },
    { name: 'unbound: dependents paged', wr: TEXT, answers: unbound({ dependents: [ok({ value: [{ dependentcomponenttype: 60, dependentcomponentobjectid: DEP1 }], '@odata.nextLink': 'https://contoso.crm.dynamics.com/api/data/v9.2/RetrieveDependentComponents?page=2' }), deps(DEP2)], published: [content(A, TEXT_B64)] }), apply: true },
    { name: 'unbound equal: noChange, not bound', wr: TEXT, answers: unbound({ published: [content(A, TEXT_B64)] }), apply: true },
    { name: 'unbound differs: adoption refused', wr: TEXT, answers: unbound({ published: [content(A, OTHER_B64)] }) },
    { name: 'unbound equal, adoption approved: noChange binds', wr: TEXT, ctx: { authorizedAdoption: new Set([NAME]) }, answers: unbound({ published: [content(A, TEXT_B64)] }), apply: true },
    { name: 'unbound differs, adoption approved: update', wr: TEXT, ctx: { authorizedAdoption: [NAME] }, answers: unbound({ published: [content(A, OTHER_B64)] }), sdk: { update: { answers: {} } }, apply: true },
    { name: 'unbound saved change pending', wr: TEXT, answers: unbound({ saved: [ok(row(A, { etag: 'W/"5198"' }))] }) },
    { name: 'create', wr: TEXT, ctx: { creates: 'created' }, answers: { byName: [ok({ value: [] })] }, sdk: { create: { answers: { id: C.toUpperCase(), name: NAME } } }, apply: true },
    { name: 'create from a file with every option', wr: { name: NAME, reconcile: 'declared', displayName: 'Form script', description: 'what it does', type: 'JS', contentPath: 'scripts/crlf.js' }, ctx: { creates: 'created' }, answers: { byName: [ok({ value: [] })] }, sdk: { create: { answers: { id: C } } }, apply: true },
    { name: 'create binary', wr: { name: PNG, type: 'png', reconcile: 'declared', contentBase64: 'AAECAw' }, ctx: { creates: 'created' }, answers: { byName: [ok({ value: [] })] }, sdk: { create: { answers: { id: C } } }, apply: true },
    { name: 'create empty, unconfirmed, published reads null', wr: { ...TEXT, content: '' }, ctx: { creates: 'created' }, answers: { byName: [ok({ value: [] })], published: [content(C, null)] }, sdk: { create: { throws: { code: 'WEB_RESOURCE_UNVERIFIED', id: C } } }, apply: true },
    { name: 'create unconfirmed with a cause', wr: TEXT, ctx: { creates: 'created' }, answers: { byName: [ok({ value: [] })], published: [content(C, TEXT_B64)] }, sdk: { create: { throws: { code: 'WEB_RESOURCE_UNVERIFIED', id: C, cause: true } } }, receipts: 'ok', apply: true },
    { name: 'create unconfirmed, other bytes', wr: TEXT, ctx: { creates: 'created' }, answers: { byName: [ok({ value: [] })], published: [content(C, OTHER_B64)] }, sdk: { create: { throws: { code: 'WEB_RESOURCE_UNVERIFIED', id: C } } }, receipts: 'ok', apply: true },
    { name: 'create unconfirmed with no id', wr: TEXT, ctx: { creates: 'created' }, answers: { byName: [ok({ value: [] })] }, sdk: { create: { throws: { code: 'WEB_RESOURCE_UNVERIFIED' } } }, receipts: 'ok', apply: true },
    { name: 'create throws a code', wr: TEXT, ctx: { creates: 'created' }, answers: { byName: [ok({ value: [] })] }, sdk: { create: { throws: { code: 'INVALID_ARGUMENT' } } }, apply: true },
    { name: 'create throws an odd code', wr: TEXT, ctx: { creates: 'created' }, answers: { byName: [ok({ value: [] })] }, sdk: { create: { throws: { code: 'bad code' } } }, apply: true },
    { name: 'create answers no id', wr: TEXT, ctx: { creates: 'created' }, answers: { byName: [ok({ value: [] })] }, sdk: { create: { answers: {} } }, apply: true },
    { name: 'create, no creation port', wr: TEXT, answers: { byName: [ok({ value: [] })] }, apply: true },
    { name: 'create, port refuses before running', wr: TEXT, ctx: { creates: 'refuse' }, answers: { byName: [ok({ value: [] })] }, apply: true },
    { name: 'create, port answer fails after the write', wr: TEXT, ctx: { creates: 'fails' }, answers: { byName: [ok({ value: [] })] }, sdk: { create: { answers: { id: C } } }, apply: true },
    { name: 'create, port answers another id', wr: TEXT, ctx: { creates: 'matched' }, answers: { byName: [ok({ value: [] })] }, sdk: { create: { answers: { id: C } } }, apply: true },
  ];
}

// The creation port the build hands the managed create bridge, in the shapes the scenarios need.
function createsPort(mode, log) {
  if (!mode) return undefined;
  return {
    run: async (request, execute) => {
      log.push({ creates: JSON.parse(JSON.stringify(request)) });
      if (mode === 'refuse') throw Object.assign(new Error('not now'), { code: 'CREATE_PORT_INVALID' });
      const pushed = await execute({ id: null, childIds: {} });
      log.push({ pushed: JSON.parse(JSON.stringify(pushed)) });
      if (mode === 'fails') throw Object.assign(new Error('the receipt could not be written'), { code: 'CREATE_RECEIPT_FAILED' });
      if (mode === 'matched') return { outcome: 'matched', id: B, evidence: 'sdk-adopted-exact', result: pushed.sdkResult };
      return pushed.outcome === 'saved' ? { outcome: 'created', id: pushed.sdkResult.id, childIds: {}, result: pushed.sdkResult } : { outcome: 'unknown' };
    },
  };
}

function receiptStore(mode, log) {
  if (!mode) return undefined;
  return {
    note: (name, id) => {
      log.push({ note: [name, id] });
      if (mode === 'throws') throw new Error('disk full');
      return mode === 'ok';
    },
    clear: (name) => { log.push({ clear: name }); },
  };
}

const plain = (value) => JSON.parse(JSON.stringify(value === undefined ? null : value));

async function runScenario(api, s) {
  const { reconcile, content, appDir } = api;
  const log = [];
  const client = fakeClient(s.answers, log);
  const reads = s.noReads ? null : reconcile.webResourceReads(client);
  let options = null;
  if (s.wr) {
    try { options = content.webResourceOpts(s.wr, appDir); } catch { options = null; }
  }
  let binding = s.binding;
  if (s.bindToLive) {
    // The binding records what is published now, so the build sees no drift: its intent is the published bytes' hash, read
    // from the planner's own approval facts (a first plan under a placeholder binding of the same row, against the same answers).
    const probeCtx = { managed: { lookup: () => ({ id: A, intentSha256: 'probe', origin: 'created' }) } };
    const probe = await reconcile.planWebResourceUpdate({ webResource: s.wr, options, reads: reconcile.webResourceReads(fakeClient(s.answers, [])) }, probeCtx);
    binding = { id: A, intentSha256: probe.approvalFacts.publishedSha256, origin: 'created' };
  }
  const ctx = {
    appUniqueName: 'contoso_app',
    environmentFingerprint: 'env-1',
    ...(binding ? { managed: { lookup: (kind, key) => { log.push({ lookup: [kind, key] }); return binding; } } } : {}),
    ...(s.ctx || {}),
  };
  if (s.ctx && s.ctx.creates) ctx.creates = createsPort(s.ctx.creates, log);
  if (s.receipts) ctx.unconfirmed = receiptStore(s.receipts, log);
  const out = { name: s.name };
  try {
    const plan = await reconcile.planWebResourceUpdate({
      webResource: s.wr,
      options,
      reads,
      readDependents: s.noDependents ? undefined : reconcile.readWebResourceDependents(client),
      recordedId: s.recordedId,
    }, ctx);
    out.plan = plain(plan);
    if (s.apply) {
      log.push('-- apply');
      const result = await reconcile.applyWebResourceUpdate(plan, { sdk: fakeSdk(s.sdk || {}, log), reads: s.applyWithoutReads ? undefined : reads }, ctx);
      out.result = plain(result);
      if (s.settle) out.settled = reconcile.settleWebResourceReceipt(ctx, plan, result);
    }
  } catch (err) {
    out.threw = errorOf(err).threw;
  }
  out.requests = log;
  return out;
}

async function readsVectors(reconcile) {
  const out = [];
  const cases = [
    ['no client', null, 'saved'],
    ['client without get', {}, 'published'],
    ['saved present', { saved: [ok(row(A.toUpperCase()))] }, 'saved'],
    ['saved type text', { saved: [ok({ ...row(A), webresourcetype: '3' })] }, 'saved'],
    ['saved type not a number', { saved: [ok({ ...row(A), webresourcetype: 'x' })] }, 'saved'],
    ['saved name missing', { saved: [ok({ ...row(A), name: undefined })] }, 'saved'],
    ['saved absent', { saved: [absent] }, 'saved'],
    ['saved 404 other code', { saved: [{ status: 404, body: { error: { code: '0x80060888' } } }] }, 'saved'],
    ['saved 204', { saved: [{ status: 204 }] }, 'saved'],
    ['plain present', { plain: [ok(row(A, { etag: 'W/"1"' }))] }, 'plain'],
    ['published present', { published: [content(A, 'AAEC')] }, 'published'],
    ['published null', { published: [content(A, null)] }, 'published'],
    ['published missing', { published: [ok({ webresourceid: A })] }, 'published'],
    ['published number', { published: [content(A, 0)] }, 'published'],
    ['published another id', { published: [content(B, 'AA==')] }, 'published'],
    ['published throws', { published: [{ throws: 'reset' }] }, 'published'],
    ['by name', { byName: [ok({ value: [row(A), row(B, { name: 'contoso_/x.js' }), row(C, { name: NAME.toUpperCase() })] })] }, 'byName'],
    ['by name bad id', { byName: [ok({ value: [{ ...row(A), webresourceid: 'x' }] })] }, 'byName'],
    ['by name quote', { byName: [ok({ value: [] })] }, 'byName', "contoso_/it's.js"],
  ];
  for (const [name, answers, member, arg] of cases) {
    const log = [];
    const client = answers === null ? null : (Object.keys(answers).length ? fakeClient(answers, log) : answers);
    const reads = reconcile.webResourceReads(client);
    let answer;
    try { answer = await reads[member](arg === undefined ? (member === 'byName' ? NAME : A) : arg); } catch (err) { answer = errorOf(err); }
    out.push({ name, member, answer: plain(answer), requests: log });
  }
  const depCases = [
    ['not a guid', { dependents: [deps(DEP1)] }, 'x'],
    ['deduplicated', { dependents: [deps(DEP1, DEP2, DEP1, DEP2)] }, A.toUpperCase()],
    ['refused', { dependents: [refusedRead] }, A],
    ['no value', { dependents: [ok({})] }, A],
    ['bad entry', { dependents: [ok({ value: [{ dependentcomponenttype: 60 }] })] }, A],
    ['repeated link', { dependents: [ok({ value: [], '@odata.nextLink': '/RetrieveDependentComponents(ObjectId=@p1,ComponentType=@p2)?@p1=11111111-1111-1111-1111-111111111111&@p2=61' })] }, A],
    ['malformed link', { dependents: [ok({ value: [], '@odata.nextLink': 12 })] }, A],
  ];
  for (const [name, answers, id] of depCases) {
    const log = [];
    let answer;
    try { answer = await reconcile.readWebResourceDependents(fakeClient(answers, log))(id); } catch (err) { answer = errorOf(err); }
    out.push({ name: `dependents ${name}`, answer: plain(answer), requests: log });
  }
  return out;
}

/**
 * Run every vector over `api` and answer what it decided and sent, as plain JSON.
 * @param {{ reconcile: object, content: { webResourceOpts: Function, webResourceContentState: Function }, appDir: string }} api
 */
async function createWebResourceVectors(api) {
  const { reconcile } = api;
  const out = {
    constants: {
      KIND: reconcile.KIND,
      WEB_RESOURCE_COMPONENT_TYPE: reconcile.WEB_RESOURCE_COMPONENT_TYPE,
      declared: [null, undefined, {}, { reconcile: 'declared' }, { reconcile: 'Declared' }, { reconcile: true }].map((wr) => reconcile.isDeclaredWebResource(wr)),
      exports: Object.keys(reconcile).sort(),
    },
    content: contentVectors(api),
    reads: await readsVectors(reconcile),
    scenarios: [],
    hashes: [],
  };
  for (const s of scenarios()) out.scenarios.push(await runScenario(api, s));
  // The hash of each base64 form, as the spec's bytes (a create's desiredSha) and as the published bytes (the approval facts):
  // the hash is over the canonical base64 of the decoded bytes, so every length 0–5 and every lenient form is pinned here.
  for (const form of BASE64_FORMS) {
    const wr = { name: PNG, type: 'png', reconcile: 'declared', contentBase64: form };
    const options = api.content.webResourceOpts(wr, api.appDir);
    const created = await reconcile.planWebResourceUpdate({ webResource: wr, options, reads: reconcile.webResourceReads(fakeClient({ byName: [ok({ value: [] })] }, [])) }, {});
    const ctx = { managed: { lookup: () => ({ id: A, intentSha256: 'x', origin: 'created' }) } };
    const answers = { saved: [ok(row(A, { name: PNG, type: 5 }))], plain: [ok(row(A, { name: PNG, type: 5 }))], published: [content(A, form)] };
    const bound = await reconcile.planWebResourceUpdate({ webResource: { ...wr, contentBase64: 'AAEC' }, options: { ...options, contentBase64: 'AAEC' }, reads: reconcile.webResourceReads(fakeClient(answers, [])) }, ctx);
    out.hashes.push({ form, desiredSha: created.desiredSha, publishedSha256: bound.approvalFacts && bound.approvalFacts.publishedSha256, action: bound.action });
  }
  return out;
}

module.exports = { createWebResourceVectors, FILES, readFailure };
