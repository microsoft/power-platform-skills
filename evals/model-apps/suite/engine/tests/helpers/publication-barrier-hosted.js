'use strict';
// Runs the publication barrier's decision matrix (publication-barrier-matrix.js) on the engine's own barrier inside the bare-V8 realm
// (helpers/hosted-realm.js): no Buffer, no URL. The barriers are made as a host without Node makes them — a url parse handed in from
// the test, the engine's own hostBytes port (engine/ports/host-bytes.js), for which every Uint8Array is the host's bytes, and the
// engine's default reader fault ('halt'). The realm has one kind of bytes, so the matrix's three byte forms are each a Uint8Array of
// this realm. Plain data out, compared with the golden the Node binding answers (scripts/tests/gates/publication-barrier-matrix.test.js).
const { makePublicationBarriers } = require('../../../../../../plugins/model-apps/engine/gates/publication-barrier.js');
const { engineHostBytes } = require('../../../../../../plugins/model-apps/engine/ports/host-bytes.js');
const { barrierMatrix } = require('./publication-barrier-matrix.js');
const { withRequestScope } = require('../../../../../../plugins/model-apps/engine/context/request-scope.js');
const { encodeUtf8 } = require('../../../../../../plugins/model-apps/engine/support/utf8.js');

// `parse(text, base)` → the url-facts of `text` resolved against `base`, or null (helpers/node-url-facts.js, handed in through realm-copy).
function hostedBarrierMatrix(parse) {
  // Read with no base, an address the parse cannot read is its own text, as the Node binding's parser answers it (scripts/lib/
  // publication-barrier.js): the golden is the local route's, which reads every address so.
  const url = { parse: (text, base) => (base !== undefined ? parse(text, base) : parse(text) || { pathname: text }) };
  const defaultTransport = () => { throw new Error('the matrix hands each barrier its transport'); };
  // The withhold-all screen reads each part with the parse as it is, as the Node binding hands it the parser its withhold-all
  // binding made (scripts/host/withhold-all-batch-ports.js).
  const batchUrl = { parse: (text, base) => parse(text, base) };
  const barriers = makePublicationBarriers({ url, batchUrl, hostBytes: engineHostBytes(), defaultTransport });
  const same = (u8) => u8;
  return barrierMatrix(barriers, { host: same, plain: same, foreign: same });
}

// A permitted publish of a held table while another table is held too, so the final screen past the permit's own hold runs, with a
// port that throws at its n-th read only (the address is read four times, the body twice: engine/tests/publication-barrier.test.js).
// Per case: what the request answered, what was sent and told, and what the same publish read whole answers next. The engine's
// default reader fault ('halt'), as a host without Node runs it. The body is this realm's bytes, so the byte reader reads it.
async function hostedPermitFaults(parse) {
  const ORIGIN = 'https://contoso.crm.dynamics.com/api/data/v9.2/';
  const publish = () => ({ method: 'POST', url: `${ORIGIN}PublishXml`, headers: {}, body: encodeUtf8('{"ParameterXml":"<importexportxml><entities><entity>contoso_project</entity></entities></importexportxml>"}') });
  const nth = (n, inner) => { let i = 0; return (...args) => { i += 1; if (i === n) throw new Error(`port read ${n} failed`); return inner(...args); }; };
  const facts = (text, base) => (base !== undefined ? parse(text, base) : parse(text) || { pathname: text });
  const cases = [];
  for (const n of [1, 2, 3, 4]) cases.push([`address read ${n}`, { url: { parse: nth(n, facts) }, hostBytes: engineHostBytes() }]);
  for (const n of [1, 2]) cases.push([`body read ${n}`, { url: { parse: facts }, hostBytes: { text: nth(n, engineHostBytes().text) } }]);
  const out = [];
  for (const [name, ports] of cases) {
    const barriers = makePublicationBarriers({ ...ports, batchUrl: { parse: facts }, defaultTransport: () => { throw new Error('handed'); } });
    const barrier = barriers.createPublicationBarrier();
    const sent = [];
    const told = [];
    const gated = barrier.gateRequest(() => { sent.push(1); return Promise.resolve({ statusCode: 204 }); });
    barrier.hold('T', [{ type: 'table', table: 'contoso_project' }], [], 'a declared form');
    barrier.hold('U', [{ type: 'table', table: 'contoso_task' }], [], 'another declared form');
    const { facets } = barrier.sendPermitFacets({
      token: 'T', scope: { type: 'table', table: 'contoso_project' },
      onDispatch: () => told.push('dispatch'), onWithheld: () => told.push('withheld'), onRefused: () => told.push('refused'),
    });
    const answer = async () => {
      const before = sent.length;
      try {
        const res = await gated(withRequestScope(publish(), facets));
        return sent.length > before ? 'sent' : `answered ${res.statusCode}`;
      } catch (err) {
        return `halted ${err.code}: ${err.cause && err.cause.message}`;
      }
    };
    const first = await answer();
    const toldFirst = told.slice();
    const again = await answer();
    out.push({ name, first, toldFirst, again, told: told.slice(), sent: sent.length });
  }
  return out;
}
module.exports = { hostedBarrierMatrix, hostedPermitFaults };
