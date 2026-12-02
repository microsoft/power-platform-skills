'use strict';
// The pages phase's create part (setupPageCreation, writer part pages-create): the scan of every implemented page's source before anything
// is written — its halts, word for word — and the create of one page with its pending record written FIRST, then the send, then the
// verdict or the receipt. Run as a table of cases against ONE copy of the part with every port a plain double that requires nothing, so
// the same cases run against the copy Node loads and a copy loaded in a bare V8 context, and their transcripts compare as JSON.
//
//   pagesCreateTranscript({ setupPageCreation, sha256Hex, pageViews })
//   readerPortTranscript({ setupPageCreation, sha256Hex, pageViews })       the page readers port as hosts may hand it (READER_PORTS)
//   parserlessTranscript({ refuseParserlessReader, sha256Hex, pageViews })  page readers with no parser, before the pages phase writes (PARSERLESS_CASES)
//     sha256Hex(bytes) -> hex   the hash port's one member, as the realm has it
//     pageViews                 the page readers port (engine/ports/page-views.js), as the realm has it

const APP_DIR = '/app';
const WORKSPACE = '/workspace';
const ENV = 'https://contoso.crm.dynamics.com';
const MINTED = '00000000-0000-4000-8000-0000000000a1';
const RESUMED = '00000000-0000-4000-8000-0000000000b2';

// UTF-8 bytes of a string with no host encoder (a bare V8 context has no TextEncoder).
function utf8(text) {
  const out = [];
  for (const ch of text) {
    const c = ch.codePointAt(0);
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return new Uint8Array(out);
}

const NAV = (key) => `Xrm.Navigation.navigateTo({ pageType: "generative", pageId: "PAGEREF_${key}", data: {} });`;
const page = (name, body = '') => `export default function ${name}() { ${body} return null; }`;
const STYLED = (name) => `import { makeStyles } from '@fluentui/react-components';\nconst useStyles = makeStyles({ root: { borderColor: 'red' } });\n${page(name, 'useStyles();')}`;

const pageSpec = (key, name, extra = {}) => ({ key, name, source: { kind: 'tsx', codeFile: `${key}.tsx` }, ...extra });

// Each scan case: the spec's pages, the files on disk (text, bytes, or absent), and the run's options.
const SCAN_CASES = {
  'two pages, one navigating to the other, pass the scan': () => ({
    pages: [pageSpec('overview', 'Overview', { navigatesTo: [{ targetKey: 'detail' }] }), pageSpec('detail', 'Detail')],
    files: { 'overview.tsx': page('Overview', NAV('detail')), 'detail.tsx': page('Detail') },
  }),
  'a page with no tsx source is skipped': () => ({ pages: [{ key: 'plain', name: 'Plain' }, pageSpec('detail', 'Detail')], files: { 'detail.tsx': page('Detail') } }),
  'a BOM, CRLF and wide characters are hashed raw and kept as text': () => ({ pages: [pageSpec('detail', 'Detail')], files: { 'detail.tsx': [0xef, 0xbb, 0xbf, ...utf8(`${page('Detail')}\r\n// é ✓ 𝄞 end\r`)] } }),
  'a supplied but blank prompt halts before the scan reads anything': () => ({ pages: [pageSpec('detail', 'Detail', { prompt: '  ' })], files: { 'detail.tsx': page('Detail') } }),
  'a blank agent message on an unnamed page halts by its key': () => ({ pages: [{ key: 'detail', source: { kind: 'tsx', codeFile: 'detail.tsx' }, agentMessage: '' }], files: { 'detail.tsx': page('Detail') } }),
  'a source that is not UTF-8 halts': () => ({ pages: [pageSpec('detail', 'Detail')], files: { 'detail.tsx': [0x65, 0xff, 0xfe, 0x66] } }),
  'a missing source file propagates the read failure': () => ({ pages: [pageSpec('detail', 'Detail')], files: {} }),
  'a single-quoted navigation reference halts as malformed': () => ({
    pages: [pageSpec('overview', 'Overview', { navigatesTo: [{ targetKey: 'detail' }] }), pageSpec('detail', 'Detail')],
    files: { 'overview.tsx': page('Overview', `${NAV('detail')} Xrm.Navigation.navigateTo({ pageType: 'generative', pageId: 'PAGEREF_detail' });`), 'detail.tsx': page('Detail') },
  }),
  'a declared target the source never navigates to halts on parity': () => ({
    pages: [pageSpec('overview', 'Overview', { navigatesTo: [{ targetKey: 'detail' }] }), pageSpec('detail', 'Detail')],
    files: { 'overview.tsx': page('Overview'), 'detail.tsx': page('Detail') },
  }),
  'a navigated target the spec never declared halts on parity': () => ({
    pages: [pageSpec('overview', 'Overview'), pageSpec('detail', 'Detail')],
    files: { 'overview.tsx': page('Overview', NAV('detail')), 'detail.tsx': page('Detail') },
  }),
  'a dynamic navigation target halts': () => ({
    pages: [pageSpec('overview', 'Overview', { navigatesTo: [{ targetKey: 'detail' }] }), pageSpec('detail', 'Detail')],
    files: { 'overview.tsx': page('Overview', `${NAV('detail')} const id = "x"; Xrm.Navigation.navigateTo({ pageType: "generative", pageId: id });`), 'detail.tsx': page('Detail') },
  }),
  'a hardcoded page id halts': () => ({
    pages: [pageSpec('overview', 'Overview', { navigatesTo: [{ targetKey: 'detail' }] }), pageSpec('detail', 'Detail')],
    files: { 'overview.tsx': page('Overview', `${NAV('detail')} Xrm.Navigation.navigateTo({ pageType: "generative", pageId: "${RESUMED}" });`), 'detail.tsx': page('Detail') },
  }),
  'a PAGEREF token in a comment halts as stray': () => ({
    pages: [pageSpec('overview', 'Overview', { navigatesTo: [{ targetKey: 'detail' }] }), pageSpec('detail', 'Detail')],
    files: { 'overview.tsx': `${page('Overview', NAV('detail'))}\n// see PAGEREF_detail\n`, 'detail.tsx': page('Detail') },
  }),
  'a new page with a shorthand Griffel drops halts': () => ({ pages: [pageSpec('detail', 'Detail')], files: { 'detail.tsx': STYLED('Detail') } }),
  'a deployed page with no record is warned about': () => ({ pages: [pageSpec('detail', 'Detail')], files: { 'detail.tsx': STYLED('Detail') }, deployed: { detail: RESUMED } }),
  'a deployed page sent unchanged is warned about': () => ({ pages: [pageSpec('detail', 'Detail')], files: { 'detail.tsx': STYLED('Detail') }, deployed: { detail: RESUMED }, recorded: 'same' }),
  'a deployed page whose source changed halts': () => ({ pages: [pageSpec('detail', 'Detail')], files: { 'detail.tsx': STYLED('Detail') }, deployed: { detail: RESUMED }, recorded: 'other' }),
  'a changed-only run holds only the pages it uploads': () => ({ pages: [pageSpec('detail', 'Detail'), pageSpec('other', 'Other')], files: { 'detail.tsx': page('Detail'), 'other.tsx': STYLED('Other') }, deployed: { detail: RESUMED, other: MINTED }, changedOnly: { selectedKeys: ['detail'] } }),
};

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const bytesOf = (v) => (typeof v === 'string' ? utf8(v) : new Uint8Array(v));

function failureOf(error) {
  if (!error || typeof error !== 'object') return { thrown: String(error) };
  const out = { name: error.name, message: error.message };
  for (const k of ['code', 'phase', 'recoverable', 'retry', 'transient', 'outcome']) if (error[k] !== undefined) out[k] = clone(error[k]);
  if (error.cause) out.cause = { message: error.cause.message, code: error.cause.code === undefined ? null : error.cause.code };
  return out;
}

// The page ownership store double: every call in order; a member listed in `fail` throws.
function ownershipStore(calls, fail = {}) {
  const member = (name) => (...args) => {
    // An error handed in (the verdict's) is kept as what it says; it may come from another realm, so it is told by its shape.
    calls.push([`pageOwnership.${name}`, ...clone(args.map((a) => (a && typeof a === 'object' && typeof a.message === 'string' ? { message: a.message, code: a.code === undefined ? null : a.code, outcome: a.outcome === undefined ? null : a.outcome } : a)))]);
    if (fail[name]) throw new Error(fail[name]);
  };
  return { recordPageCreation: member('recordPageCreation'), recordPagePending: member('recordPagePending'), completePendingCreations: member('completePendingCreations'), recordPageVerdict: member('recordPageVerdict') };
}

function runOf(c, { setupPageCreation, sha256Hex, pageViews }, extra = {}) {
  const calls = [];
  const warnings = [];
  const skips = [];
  const fileTable = Object.fromEntries(Object.entries(c.files || {}).map(([k, v]) => [`${APP_DIR}/${k}`, bytesOf(v)]));
  const files = {
    appSource: (appDir, codeFile) => { calls.push(['files.appSource', appDir, codeFile]); return `${appDir}/${codeFile}`; },
    readBytes: (p) => {
      calls.push(['files.readBytes', p]);
      if (!Object.prototype.hasOwnProperty.call(fileTable, p)) throw Object.assign(new Error(`ENOENT: no such file or directory, open '${p}'`), { code: 'ENOENT' });
      return fileTable[p];
    },
  };
  const hash = { sha256Hex: (bytes) => { calls.push(['hash.sha256Hex', bytes.length]); return sha256Hex(bytes); } };
  const keyToId = new Map(Object.entries(c.deployed || {}));
  const sources = {};
  for (const [k, v] of Object.entries(c.files || {})) sources[k.replace(/\.tsx$/, '')] = sha256Hex(bytesOf(v));
  const baselineSpec = c.recorded ? { pages: Object.keys(c.deployed || {}).map((key) => ({ key, __contentSha: c.recorded === 'same' ? sources[key] : '0'.repeat(64) })) } : undefined;
  const pagesRun = {
    spec: { schemaVersion: 2, pages: c.pages },
    opts: { appDir: APP_DIR, env: ENV, warn: (line) => warnings.push(line), ...(extra.noWorkspace ? {} : { workspaceDir: WORKSPACE }), ...(baselineSpec ? { baselineSpec } : {}), ...(c.changedOnly ? { changedOnly: c.changedOnly } : {}) },
    provision: {},
    phases: ['pages'],
    runner: { skip: (phase, what) => skips.push([phase, what]) },
    genpage: extra.genpage ? extra.genpage(calls) : null,
    appUnique: 'contoso_app',
    resumeIds: new Map(Object.entries(extra.resumeIds || {})),
    resumeSent: new Map(Object.entries(extra.resumeSent || {})),
    keyToId,
    callInputs: { ports: extra.ports ? extra.ports({ stores: { pageOwnership: ownershipStore(calls, extra.fail) }, files, hash }) : { stores: { pageOwnership: ownershipStore(calls, extra.fail) }, files, hash, pageViews } },
  };
  let failure;
  try { setupPageCreation(pagesRun); } catch (error) { failure = failureOf(error); }
  return { pagesRun, calls, warnings, skips, failure };
}

function scanTranscript(api, c) {
  const { pagesRun, calls, warnings, skips, failure } = runOf(c, api);
  const map = (m) => (m ? [...m] : null);
  return {
    calls,
    warnings,
    skips,
    ...(failure ? { failure } : {}),
    scannedSha: map(pagesRun.scannedSha),
    sourceByKey: map(pagesRun.sourceByKey),
    implemented: pagesRun.implemented ? pagesRun.implemented.map((p) => p.key) : null,
    navTargets: map(pagesRun.navTargets),
    griffelWarnings: clone(pagesRun.griffelWarnings) || null,
    madeUnchecked: clone(pagesRun.madeUnchecked === undefined ? null : (pagesRun.madeUnchecked instanceof Set ? [...pagesRun.madeUnchecked] : pagesRun.madeUnchecked)),
  };
}

// A page backend double for one create: `beforeSend` is awaited with the id and what is sent, then the backend answers as the case says.
function backend(answer) {
  return (calls) => ({
    async create(request) {
      const { beforeSend, ...rest } = request;
      calls.push(['genpage.create', clone(rest)]);
      const id = rest.pageId || MINTED;
      const sent = { name: rest.name, sourceSha256: rest.sourceSha256 };
      if (answer.refuseBeforeSend) throw Object.assign(new Error(answer.refuseBeforeSend), { outcome: 'nothing' });
      await beforeSend(id, sent);
      calls.push(['genpage.sent', id]);
      if (answer.ok) return { pageId: id, created: true };
      throw Object.assign(new Error(answer.message), answer.error);
    },
  });
}

const ONE_PAGE = () => ({ pages: [pageSpec('detail', 'Detail')], files: { 'detail.tsx': page('Detail') } });
const FIELDS = { name: 'Detail', content: page('Detail'), sourceSha256: 'f'.repeat(64) };

// Each create case: what the backend answers, and the run's options (no workspace, a resumed id, a store member that fails).
const CREATE_CASES = {
  'acknowledged: pending record, send, answer': { answer: { ok: true } },
  'acknowledged with no workspace: no record': { answer: { ok: true }, extra: { noWorkspace: true } },
  'a create that wrote nothing: record, send, consumed, verdict': { answer: { message: 'The page name is taken.', error: { code: 'GENPAGE_NAME_TAKEN', outcome: 'nothing' } } },
  'a lost answer: record, send, verdict kept': { answer: { message: 'socket hang up', error: { code: 'CONNECTION_ERROR', outcome: 'unknown' } } },
  'a resumed create that wrote nothing is not consumed': { answer: { message: 'The page name is taken.', error: { code: 'GENPAGE_NAME_TAKEN', outcome: 'nothing' } }, extra: { resumeIds: { detail: RESUMED }, resumeSent: { detail: [{ name: 'Detail', sourceSha256: 'e'.repeat(64) }] } } },
  'a page under the id that no create sent halts as an identity conflict': { answer: { message: 'page 00000000-0000-4000-8000-0000000000a1 holds what no create under it sent', error: { code: 'GENPAGE_CREATE_DIVERGED', outcome: 'nothing' } } },
  'a refusal before any send writes no record': { answer: { refuseBeforeSend: 'the page could not be prepared' } },
  'a verdict that cannot be recorded is warned about': { answer: { message: 'socket hang up', error: { code: 'CONNECTION_ERROR', outcome: 'unknown' } }, extra: { fail: { recordPageVerdict: 'disk full' } } },
  'a pending record that cannot be written stops the send': { answer: { ok: true }, extra: { fail: { recordPagePending: 'disk full' } } },
};

async function createTranscript(api, { answer, extra = {} }) {
  const { pagesRun, calls, warnings, failure } = runOf(ONE_PAGE(), api, { ...extra, genpage: backend(answer) });
  if (failure) return { setupFailure: failure };
  const from = calls.length;
  let result;
  let createFailure;
  try { result = clone(await pagesRun.createPage(pagesRun.implemented[0], FIELDS)); } catch (error) { createFailure = failureOf(error); }
  // The store's and the backend's calls are in one sequence, so the order record → send → verdict is in the transcript.
  return { calls: calls.slice(from), warnings, ...(createFailure ? { failure: createFailure } : { result }) };
}

// The receipt after an acknowledged create (recordCreate): written, then the pending record consumed; without a workspace a warning.
const RECEIPT_CASES = {
  'written, then the pending record consumed': {},
  'no workspace: a warning and no receipt': { noWorkspace: true },
  'a receipt that cannot be saved halts': { fail: { recordPageCreation: 'disk full' } },
  'a pending record that cannot be consumed is warned about': { fail: { completePendingCreations: 'locked' } },
};

function receiptTranscript(api, extra) {
  const { pagesRun, calls, warnings, failure } = runOf(ONE_PAGE(), api, extra);
  if (failure) return { setupFailure: failure };
  let receiptFailure;
  try { pagesRun.recordCreate(pagesRun.implemented[0], MINTED); } catch (error) { receiptFailure = failureOf(error); }
  return { calls: calls.filter((c) => c[0].startsWith('pageOwnership.')), warnings, ...(receiptFailure ? { failure: receiptFailure } : {}) };
}

async function pagesCreateTranscript(api) {
  const out = { scan: {}, create: {}, receipt: {} };
  for (const [name, make] of Object.entries(SCAN_CASES)) out.scan[name] = scanTranscript(api, make());
  for (const [name, c] of Object.entries(CREATE_CASES)) out.create[name] = await createTranscript(api, c);
  for (const [name, extra] of Object.entries(RECEIPT_CASES)) out.receipt[name] = receiptTranscript(api, extra);
  return out;
}

// The page readers port as a host may hand it, each made fresh for its case from the realm's good reader: the getter that answers the reader
// once and null after (read twice, the part would read and hash the source, then fail untyped), and the ports that are no reader at all —
// each refused, typed, before any source is read or hashed (pages-create.js takePageReader).
const READER_PORTS = {
  'a getter that answers the reader once, then null': (good) => (rest) => {
    let reads = 0;
    return { ...rest, pageViews: { get guessedPageViews() { reads += 1; return reads === 1 ? good.guessedPageViews : null; } } };
  },
  'no page readers': () => (rest) => ({ ...rest }),
  'page readers null': () => (rest) => ({ ...rest, pageViews: null }),
  'a reader that is no function': () => (rest) => ({ ...rest, pageViews: { guessedPageViews: 42 } }),
  'a reader whose getter throws': () => (rest) => ({ ...rest, pageViews: { get guessedPageViews() { throw new Error('the host could not hand its reader'); } } }),
  'page readers whose getter throws': () => (rest) => Object.defineProperty({ ...rest }, 'pageViews', { enumerable: true, get() { throw new Error('the host could not hand its readers'); } }),
};

function readerPortTranscript(api) {
  const out = {};
  for (const [name, make] of Object.entries(READER_PORTS)) {
    const { pagesRun, calls, failure } = runOf(SCAN_CASES['two pages, one navigating to the other, pass the scan'](), api, { ports: make(api.pageViews) });
    out[name] = { calls, ...(failure ? { failure } : { sourceByKey: [...pagesRun.sourceByKey] }) };
  }
  return out;
}

// The pages a reader with no parser cannot read (typescript-views.js createPageViews with no loader): a construct only the parser settles
// (a generic call signature) before a navigation call, and one with the same construct after its only call; and the pages it reads.
const UNSETTLED = 'interface Api { <U>(x: U): U; }';
const PARSERLESS_CASES = {
  'a construct before the navigation call': () => ({
    pages: [pageSpec('overview', 'Overview', { navigatesTo: [{ targetKey: 'detail' }] }), pageSpec('detail', 'Detail')],
    files: { 'overview.tsx': `${UNSETTLED}\n${page('Overview')}\nfunction go() { ${NAV('detail')} }\n`, 'detail.tsx': page('Detail') },
  }),
  'a page with no navigation holds the construct': () => ({ pages: [pageSpec('detail', 'Detail')], files: { 'detail.tsx': `${UNSETTLED}\n${page('Detail')}\n` } }),
  'pages that need no parser pass': SCAN_CASES['two pages, one navigating to the other, pass the scan'],
  'a source that cannot be read is left to the scan': () => ({ pages: [pageSpec('detail', 'Detail')], files: {} }),
};

function parserlessTranscript({ refuseParserlessReader, sha256Hex, pageViews }) {
  const out = {};
  for (const [name, make] of Object.entries(PARSERLESS_CASES)) {
    const { pagesRun, calls } = runOf(make(), { setupPageCreation: () => {}, sha256Hex, pageViews });
    let failure;
    try { refuseParserlessReader(pagesRun); } catch (error) { failure = failureOf(error); }
    out[name] = { calls, ...(failure ? { failure } : {}) };
  }
  return out;
}

module.exports = { pagesCreateTranscript, readerPortTranscript, parserlessTranscript, SCAN_CASES, PARSERLESS_CASES };
