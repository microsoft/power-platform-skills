'use strict';
// The publish permit of the publication barrier (host/publication-barrier.js withSendPermit) driven through the plugin's
// real HTTP client over the barrier's transport gate, as the CLI composes them, one scenario per kind of answer — an
// ordinary permitted publish, a refusal, a withheld publish, a 401, a $batch — and the two cases where the permit's own
// callback throws and the caller swallows the failure and publishes again. Each scenario answers its callers' outcomes
// and ONE ordered trace:
//   permit dispatch | refused | withheld   the permit's onDispatch / onRefused / onWithheld ran
//   send <METHOD> <path> <body>            the request reached the socket (the fake service)
//   token | backoff                        the client asked for a token / slept before a re-send
// Scenarios take the barrier factory, so one set of scenarios can be run over two versions of the module.

const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');

const ORG = 'https://contoso.crm.dynamics.com';
const API = `${ORG}/api/data/v9.2`;
const PUBLISH = `${API}/PublishXml`;
const ACCOUNT = Object.freeze({ type: 'table', table: 'account' });
const FORM = '11111111-1111-4111-8111-111111111111';
const publishOf = (tables) => ({ ParameterXml: `<importexportxml><entities>${tables.map((t) => `<entity>${t}</entity>`).join('')}</entities></importexportxml>` });

const bodyText = (b) => (b === undefined || b === null ? '' : Buffer.isBuffer(b) ? b.toString('utf8') : typeof b === 'string' ? b : JSON.stringify(b));

// One barrier, one client over it, and the fake service behind the gate: `answer(n, req)` scripts the n-th answer that
// reaches the socket; any other is 204 with no body. The barrier holds the permit's scope, as a managed publication does
// before it asks for its permit (host/managed-feature-contract.js publishManagedScope).
function world(createPublicationBarrier, answer = null) {
  const trace = [];
  const barrier = createPublicationBarrier();
  let n = 0;
  const socket = async (req) => {
    n += 1;
    trace.push(`send ${req.method} ${new URL(req.url).pathname.replace(/^\/api\/data\/v9\.\d\//, '')} ${bodyText(req.body)}`);
    return (answer && answer(n, req)) || { statusCode: 204, headers: {}, body: '' };
  };
  const client = createAzHttpClient(ORG, {
    getToken: () => { trace.push('token'); return 'test-token'; },
    sleep: async () => { trace.push('backoff'); },
    random: () => 0,
    now: () => 0,
    request: barrier.gateRequest(socket),
  });
  barrier.hold('p1', [ACCOUNT], [FORM], 'form main (its publish is being sent)');
  const permit = (over = {}) => ({
    token: 'p1',
    scope: ACCOUNT,
    onDispatch: () => { trace.push('permit dispatch'); },
    onWithheld: () => { trace.push('permit withheld'); },
    onRefused: () => { trace.push('permit refused'); },
    ...over,
  });
  return { trace, barrier, client, permit };
}

// A call's outcome: the status the client resolved with and the message of its error body, or the failure it carried.
const outcome = (p) => Promise.resolve(p).then(
  (v) => (v && Number.isInteger(v.status) ? `${v.status}${v.body && v.body.error ? ` ${v.body.error.code}: ${v.body.error.message}` : ''}` : `ok ${JSON.stringify(v)}`),
  (e) => `failed ${(e && (e.statusCode || e.status || e.code)) || ''}: ${e && e.message}`,
);

const SCENARIOS = {
  async 'an ordinary permitted publish, then a second one under the same permit'(make) {
    const w = world(make);
    const out = [];
    const scope = await outcome(w.barrier.withSendPermit(w.permit(), async () => {
      out.push(await outcome(w.client.post(PUBLISH, publishOf(['account']))));
      out.push(await outcome(w.client.post(PUBLISH, publishOf(['account']))));
    }));
    return { out, scope, trace: w.trace };
  },
  async 'a refusal told to a well-behaved onRefused, then the exact publish'(make) {
    const w = world(make);
    const out = [];
    const scope = await outcome(w.barrier.withSendPermit(w.permit(), async () => {
      out.push(await outcome(w.client.post(PUBLISH, publishOf(['account', 'contact']))));
      out.push(await outcome(w.client.post(PUBLISH, publishOf(['account']))));
    }));
    return { out, scope, trace: w.trace };
  },
  async 'a publish withheld by another hold'(make) {
    const w = world(make);
    w.barrier.hold('sibling', [ACCOUNT], ['12121212-1212-4121-8121-121212121212'], 'form quick (being saved)');
    const out = [];
    const scope = await outcome(w.barrier.withSendPermit(w.permit(), async () => {
      out.push(await outcome(w.client.post(PUBLISH, publishOf(['account']))));
    }));
    return { out, scope, trace: w.trace };
  },
  async 'a permitted publish answered 401'(make) {
    const w = world(make, (n) => (n === 1 ? { statusCode: 401, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040220', message: 'unauthorized' } }) } : null));
    const out = [];
    const scope = await outcome(w.barrier.withSendPermit(w.permit(), async () => {
      out.push(await outcome(w.client.post(PUBLISH, publishOf(['account']))));
      out.push(await outcome(w.client.post(PUBLISH, publishOf(['account']))));
    }));
    return { out, scope, trace: w.trace };
  },
  async 'a $batch that publishes, under the permit'(make) {
    const w = world(make);
    const boundary = 'batch_0b7c5e3a';
    const body = [`--${boundary}`, 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', '',
      `POST ${PUBLISH} HTTP/1.1`, 'Content-Type: application/json', '', JSON.stringify(publishOf(['account'])), `--${boundary}--`, ''].join('\r\n');
    const out = [];
    const scope = await outcome(w.barrier.withSendPermit(w.permit(), async () => {
      out.push(await outcome(w.client.post(`${API}/$batch`, body, { headers: { 'Content-Type': `multipart/mixed; boundary=${boundary}` } })));
      out.push(await outcome(w.client.post(PUBLISH, publishOf(['account']))));
    }));
    return { out, scope, trace: w.trace };
  },
  async 'an onDispatch that answers a rejected promise, then a second publish'(make) {
    const w = world(make);
    const out = [];
    const onDispatch = () => { w.trace.push('permit dispatch'); const p = Promise.reject(new Error('the journal write timed out')); p.catch(() => {}); return p; };
    const scope = await outcome(w.barrier.withSendPermit(w.permit({ onDispatch }), async () => {
      out.push(await outcome(w.client.post(PUBLISH, publishOf(['account']))));
      out.push(await outcome(w.client.post(PUBLISH, publishOf(['account']))));
    }));
    return { out, scope, trace: w.trace };
  },
  // The two cases the callback order decides: the callback throws (its journal or report write failed), the caller
  // swallows that failure and publishes the permit's exact scope again.
  async 'a throwing onRefused, its failure swallowed, then the exact publish'(make) {
    const w = world(make);
    const out = [];
    const onRefused = () => { w.trace.push('permit refused'); throw new Error('the report write failed'); };
    const scope = await outcome(w.barrier.withSendPermit(w.permit({ onRefused }), async () => {
      out.push(await outcome(w.client.post(PUBLISH, publishOf(['account', 'contact']))));
      out.push(await outcome(w.client.post(PUBLISH, publishOf(['account']))));
    }));
    return { out, scope, trace: w.trace };
  },
  async 'a throwing onDispatch, its failure swallowed, then a second publish'(make) {
    const w = world(make);
    const out = [];
    let marks = 0;
    const onDispatch = () => { w.trace.push('permit dispatch'); marks += 1; if (marks === 1) throw new Error('the journal write timed out'); };
    const scope = await outcome(w.barrier.withSendPermit(w.permit({ onDispatch }), async () => {
      out.push(await outcome(w.client.post(PUBLISH, publishOf(['account']))));
      out.push(await outcome(w.client.post(PUBLISH, publishOf(['account']))));
    }));
    return { out, scope, trace: w.trace };
  },
};

module.exports = { SCENARIOS };
