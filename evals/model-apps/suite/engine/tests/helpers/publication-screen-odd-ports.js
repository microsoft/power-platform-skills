'use strict';
// How both publication screens (engine/gates/publication-pin-screen.js, engine/gates/withhold-all-batch.js) meet a host whose ports
// answer what Node's never do: a url parse that throws or answers no URL facts (a non-object, no pathname, a pathname that is not
// text), a hostBytes reader that throws on one body, and a url port handed to pinPathReader without a callable parse. Plain data
// out, so the same rows are compared on Node (engine/tests/publication-pin-screen.test.js) and in the bare-V8 realm
// (scripts/tests/build/publication-pin-screen-golden.test.js) against ODD_PORT_EXPECTED below.
const { makePublicationPinScreen, pinPathReader } = require('../../../../../../plugins/model-apps/engine/gates/publication-pin-screen.js');
const { makeWithholdAllBatch } = require('../../../../../../plugins/model-apps/engine/gates/withhold-all-batch.js');
const { engineHostBytes } = require('../../../../../../plugins/model-apps/engine/ports/host-bytes.js');

const BATCH_TYPE = { 'content-type': 'multipart/mixed; boundary=b' };
const batchOf = (address) => ['--b', 'Content-Type: application/http', '', `POST ${address} HTTP/1.1`, '', '{"ParameterXml":"<importexportxml/>"}', '--b--', ''].join('\r\n');
const KINDS = { isPublishAll: () => false, isPublishXml: () => true, withhold: (targets) => targets };
// The three publish actions, each at eight address forms: absolute, with a query, with a fragment, an upper-case scheme and host, a
// root-relative path with the same three variants, and the action's own segment alone.
const ACTIONS = ['PublishXml', 'Microsoft.Dynamics.CRM.PublishAllXml', '$batch'];
const ADDRESS_FORMS = [
  ['absolute', (a) => `https://contoso.crm.dynamics.com/api/data/v9.2/${a}`],
  ['absolute with a query', (a) => `https://contoso.crm.dynamics.com/api/data/v9.2/${a}?x=1`],
  ['absolute with a fragment', (a) => `https://contoso.crm.dynamics.com/api/data/v9.2/${a}#f`],
  ['upper-case scheme and host', (a) => `HTTPS://CONTOSO.crm.dynamics.com/api/data/v9.2/${a}`],
  ['root-relative', (a) => `/api/data/v9.2/${a}`],
  ['root-relative with a query', (a) => `/api/data/v9.2/${a}?x=1`],
  ['root-relative with a fragment', (a) => `/api/data/v9.2/${a}#f`],
  ['the action alone', (a) => a],
];
// What a url parse may answer that is not URL facts with a text pathname — the first five are the outcomes a host's parser was
// probed with — and THROWS, a parse that throws its own error. Each is an address the host could not classify.
const THROWS = Symbol('throws');
const ODD_ANSWERS = [['no pathname', {}], ['a null pathname', { pathname: null }], ['a number pathname', { pathname: 5 }],
  ['a primitive', '/api/data/v9.2/PublishXml'], ['throws', THROWS], ['undefined', undefined], ['a number', 5], ['a function', () => {}],
  ['an object pathname', { pathname: {} }]];
// The parser a host answers for an address it cannot parse ("not a URL", engine/ports/url.js): each answer the screens make for it.
const NOT_A_URL = 'null';

const shown = (value) => (value === undefined ? '<undefined>' : value);
const errorOf = (run) => {
  try {
    return { answered: shown(run()) };
  } catch (err) {
    const cause = err && err.cause;
    return { code: err && err.code, ports: err && err.ports ? [...err.ports] : undefined, message: err && err.message, cause: cause && cause.message };
  }
};
// A screen's answer when `thrownOf()` is the parser's own error, read after the run (or undefined when it threw none): what it answered, or its code, its
// message, and whether its cause is that very error ('none' when it carries no cause at all).
const verdictOf = (run, thrownOf = () => undefined) => {
  try {
    const value = run();
    return { answered: value && typeof value === 'object' ? (value.answer ? value.answer.statusCode : 'sent') : shown(value) };
  } catch (err) {
    const own = err !== null && typeof err === 'object' && Object.prototype.hasOwnProperty.call(err, 'cause');
    const thrown = thrownOf();
    return { code: err && err.code, message: err && err.message, cause: !own ? 'none' : err.cause === thrown && thrown !== undefined ? 'the parser\'s' : 'another' };
  }
};

// Every odd answer, for every action at every address form: the outer publication classifier (pathnameOf), the create pin's reader
// (pinPathOf) and the withhold-all screen of a $batch whose one part is that address.
function oddUrlRows(answers) {
  const rows = {};
  for (const [name, answer] of answers) {
    let thrown;
    const parse = answer === THROWS ? () => { thrown = new Error('parser failed'); throw thrown; } : () => answer;
    const pin = makePublicationPinScreen({ url: { parse }, hostBytes: engineHostBytes() });
    const { screenWithheldAll } = makeWithholdAllBatch({ url: { parse } });
    const row = {};
    for (const action of ACTIONS) {
      for (const [form, at] of ADDRESS_FORMS) {
        const address = at(action);
        row[`${action}, ${form}`] = {
          pathnameOf: verdictOf(() => pin.pathnameOf(address), () => thrown),
          pinPathOf: verdictOf(() => pin.pinPathOf(address), () => thrown),
          withholdBatch: verdictOf(() => screenWithheldAll({ body: batchOf(address), headers: BATCH_TYPE }, true, () => [], KINDS), () => thrown),
        };
      }
    }
    rows[name] = row;
  }
  return rows;
}

function oddPortRows() {
  const rows = oddUrlRows([...ODD_ANSWERS, [NOT_A_URL, null]]);
  const nothing = makePublicationPinScreen({ url: { parse: () => null }, hostBytes: engineHostBytes() });
  rows.nothing = { pathnameOf: verdictOf(() => nothing.pathnameOf(undefined)) };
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

const READER_HALT = { code: 'gate-scope-refused', ports: undefined, message: 'a request was not sent: its body could not be read', cause: 'decoder failed' };
const PORT_MISSING = { code: 'PORT_MISSING', ports: ['url.parse'], message: 'pinPathReader: the host must supply url.parse', cause: undefined };
const UNCLASSIFIED = 'a request was not sent: its address could not be read';
const everyAddress = (answer) => Object.fromEntries(ACTIONS.flatMap((action) => ADDRESS_FORMS.map(([form]) => [`${action}, ${form}`, answer])));

// An address the host could not classify is never read as "not a publication": every screen that classifies one refuses it unsent,
// typed (the gate's gate-scope-refused), its cause the parser's own error when it threw one. The parser's null — the port's own
// answer for an address that is no URL — is the one answer the screens read: the create pin and the withhold-all screen refuse it
// as an address they cannot read (undefined, and the batch's 409), as they refused one Node's URL could not parse; the outer
// classifier, handed no base, refuses it typed (the Node binding's own adapter answers the address's text there instead, as the
// screen did before its parser was taken from its caller: scripts/host/publication-pin-screen.js).
const refused = (cause) => ({ code: 'gate-scope-refused', message: UNCLASSIFIED, cause });
const ODD_PORT_EXPECTED = {
  ...Object.fromEntries(ODD_ANSWERS.map(([name, answer]) => {
    const typed = refused(answer === THROWS ? 'the parser\'s' : 'none');
    return [name, everyAddress({ pathnameOf: typed, pinPathOf: typed, withholdBatch: typed })];
  })),
  [NOT_A_URL]: everyAddress({ pathnameOf: refused('none'), pinPathOf: { answered: '<undefined>' }, withholdBatch: { answered: 409 } }),
  nothing: { pathnameOf: refused('none') },
  readerThrows: { before: { answered: 'ok' }, at: READER_HALT, calls: 2 },
  pinPathReader: { noPort: PORT_MISSING, notCallable: PORT_MISSING, reader: { answered: '/a,/a,/a' }, reads: 1 },
};
module.exports = { oddPortRows, ODD_PORT_EXPECTED, ACTIONS, ADDRESS_FORMS, ODD_ANSWERS, THROWS };
