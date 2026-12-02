'use strict';
// How both publication screens (engine/gates/publication-pin-screen.js, engine/gates/withhold-all-batch.js) meet a host whose ports
// answer what Node's never do: a url parse that throws or answers no URL facts (a non-object, no pathname, a pathname that is not
// text), a hostBytes reader that throws on one body, and a url port handed to pinPathReader without a callable parse. Plain data
// out, so the same rows are compared on Node (engine/tests/publication-pin-screen.test.js) and in the bare-V8 realm
// (scripts/tests/publication-pin-screen-golden.test.js) against ODD_PORT_EXPECTED below.
const { makePublicationPinScreen, pinPathReader } = require('../../gates/publication-pin-screen.js');
const { makeWithholdAllBatch } = require('../../gates/withhold-all-batch.js');
const { engineHostBytes } = require('../../ports/host-bytes.js');

const PUBLISH = 'https://contoso.crm.dynamics.com/api/data/v9.2/PublishXml';
const BATCH = ['--b', 'Content-Type: application/http', '', 'POST /api/data/v9.2/PublishXml HTTP/1.1', '', '{"ParameterXml":"<importexportxml/>"}', '--b--', ''].join('\r\n');
const KINDS = { isPublishAll: () => false, isPublishXml: () => true, withhold: (targets) => targets };
// The answers a url parse may give that are not URL facts with a text pathname; 'throws' stands for a parse that throws.
const ODD_ANSWERS = [['null', null], ['undefined', undefined], ['a number', 5], ['text', '/x'], ['a function', () => {}], ['no pathname', {}],
  ['a number pathname', { pathname: 5 }], ['a null pathname', { pathname: null }], ['an object pathname', { pathname: {} }], ['throws', 'throws']];

const shown = (value) => (value === undefined ? '<undefined>' : value);
const errorOf = (run) => {
  try {
    return { answered: shown(run()) };
  } catch (err) {
    const cause = err && err.cause;
    return { code: err && err.code, ports: err && err.ports ? [...err.ports] : undefined, message: err && err.message, cause: cause && cause.message };
  }
};

function oddPortRows() {
  const rows = {};
  for (const [name, answer] of ODD_ANSWERS) {
    const parse = answer === 'throws' ? () => { throw new Error('parser failed'); } : () => answer;
    const pin = makePublicationPinScreen({ url: { parse }, hostBytes: engineHostBytes() });
    const { screenWithheldAll } = makeWithholdAllBatch({ url: { parse } });
    const out = screenWithheldAll({ body: BATCH, headers: { 'content-type': 'multipart/mixed; boundary=b' } }, true, () => [], KINDS);
    rows[name] = {
      pinPathOf: shown(pin.pinPathOf('savedqueries')),
      pathnameOf: shown(pin.pathnameOf(PUBLISH)),
      pathnameOfNothing: shown(pin.pathnameOf(undefined)),
      withholdBatch: out.answer ? out.answer.statusCode : 'sent',
    };
  }
  // A reader that works until one body: the publish it carries is not sent, and the halt is typed, its cause the reader's own error.
  let calls = 0;
  const flaky = makePublicationPinScreen({
    url: { parse: () => null },
    hostBytes: { text: (body) => { calls += 1; if (body.length > 1) throw new Error('decoder failed'); return 'ok'; } },
  });
  rows.readerThrows = { before: errorOf(() => flaky.bodyText(new Uint8Array([1]))), at: errorOf(() => flaky.bodyText(new Uint8Array([1, 2]))), calls: 0 };
  rows.readerThrows.calls = calls;
  // pinPathReader called on its own refuses, as the factories do, a url port without a callable parse, and reads parse once.
  let reads = 0;
  const reader = errorOf(() => {
    const own = pinPathReader({ get parse() { reads += 1; return () => ({ pathname: '/A' }); } });
    return [own('x'), own('y'), own('z')].join(',');
  });
  rows.pinPathReader = {
    noPort: errorOf(() => pinPathReader(undefined)),
    notCallable: errorOf(() => pinPathReader({ parse: 'parse' })),
    reader, reads,
  };
  return rows;
}

const unreadable = (withholdBatch) => ({ pinPathOf: '<undefined>', pathnameOf: PUBLISH, pathnameOfNothing: '', withholdBatch });
const READER_HALT = { code: 'gate-scope-refused', ports: undefined, message: 'a request was not sent: its body could not be read', cause: 'decoder failed' };
const PORT_MISSING = { code: 'PORT_MISSING', ports: ['url.parse'], message: 'pinPathReader: the host must supply url.parse', cause: undefined };

// Every odd answer is an address that cannot be read: the pin refuses it (undefined), the publish screen reads the address as the
// text it was handed (so a PublishXml, a PublishAllXml or a $batch is still recognised and screened), and the withhold-all screen
// refuses the batch whose part it cannot read (409).
const ODD_PORT_EXPECTED = {
  ...Object.fromEntries(ODD_ANSWERS.map(([name]) => [name, unreadable(409)])),
  readerThrows: { before: { answered: 'ok' }, at: READER_HALT, calls: 2 },
  pinPathReader: { noPort: PORT_MISSING, notCallable: PORT_MISSING, reader: { answered: '/a,/a,/a' }, reads: 1 },
};

module.exports = { oddPortRows, ODD_PORT_EXPECTED };
