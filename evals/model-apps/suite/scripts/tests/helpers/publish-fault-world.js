'use strict';
// The kitchen-sink app built, changed and rebuilt through the build's real entry on the engine route (helpers/engine-entry-route.js, the vendored
// SDK under it) over the lifecycle organisation, with one answer spoiled per build and a ledger of what stays saved and not published
// (helpers/publish-ledger.js). A test names the answer to spoil; the world says what each build sent, what it said, and what is still pending.
const fs = require('node:fs');
const path = require('node:path');
const { makeOrg } = require('./route-oracle-org.js');
const { engineEntryOver } = require('./engine-entry-route.js');
const { appFolder } = require('./build-command-harness.js');
const { kitchenSinkSpec, KITCHEN_SINK_GRANT_KEYS, seedForeignWork, PAGE_SOURCE } = require('./lifecycle-harness.js');
const { createPublishLedger, publishedScopes, pathOf } = require('./publish-ledger.js');

const ARGV = ['--publish', '--non-interactive', '--allow-destructive', ...KITCHEN_SINK_GRANT_KEYS.flatMap((key) => ['--authorize', key])];
const bare = (id) => String(id).replace(/[{}]/g, '').toLowerCase();
const said = (statusCode, code, message, headers = {}) => ({ statusCode, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ error: { code, message } }) });
// How a publish can be answered. `applied`: the organisation took it before the answer was spoiled.
const PUBLISH_FAULTS = {
  refused: { applied: false, answer: said(400, '0x80040216', 'The publish was refused.') },
  // The service protection refusal, whose Retry-After the client waits for: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/api-limits
  throttled: { applied: false, answer: said(429, '0x80072322', 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.', { 'retry-after': '1' }) },
  // A success status over an error body says both, so neither is proved.
  'an error under HTTP 200': { applied: false, answer: { ...said(400, '0x80040216', 'An unexpected error occurred.'), statusCode: 200 } },
  'lost before it ran': { applied: false, answer: { reset: true } },
  'lost after it ran': { applied: true, answer: { reset: true } },
};

// The pin change set: `POST …/$batch` whose parts carry the app's AddAppComponents.
const isPin = (req, body) => req.method === 'POST' && pathOf(req.url) === '/$batch' && /AddAppComponents/.test(body);
const LINES = (...lines) => lines.join('\r\n');
const part = (id, ...http) => LINES('--changesetresponse_1', 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', `Content-ID: ${id}`, '', ...http);
const envelope = (parts, contentType = 'multipart/mixed; boundary=batchresponse_1') => ({
  statusCode: 200, headers: { 'content-type': contentType },
  body: LINES('--batchresponse_1', 'Content-Type: multipart/mixed; boundary=changesetresponse_1', '', ...parts, '--changesetresponse_1--', '--batchresponse_1--', ''),
});
const idsOf = (body) => [...String(body).matchAll(/^Content-ID: *(\S+)\r?$/gim)].map((m) => m[1]);
const everyPartDone = (body, contentType) => envelope(idsOf(body).map((id) => part(id, 'HTTP/1.1 204 No Content', 'OData-Version: 4.0', '', '')), contentType);
const refusal = (body, ...rest) => envelope([part(idsOf(body)[0], 'HTTP/1.1 403 Forbidden', 'Content-Type: application/json', ...rest)]);
// Answers to a pin that prove nothing about it. The first four say every part was done, under a status or inside an envelope that says otherwise; the last two
// say the guard was refused (HTTP 403) in a part whose body is cut.
const PIN_ANSWERS = {
  'every part done, under HTTP 503': (body) => ({ ...everyPartDone(body), statusCode: 503 }),
  'a boundary the body does not use': (body) => everyPartDone(body, 'multipart/mixed; boundary=batchresponse_2'),
  'a JSON type over a multipart body': (body) => everyPartDone(body, 'application/json'),
  'a control character after a delimiter': (body) => { const a = everyPartDone(body); return { ...a, body: a.body.replace('--changesetresponse_1\r\n', '--changesetresponse_1\u000b\r\n') }; },
  'a refusal shorter than its length': (body) => refusal(body, 'Content-Length: 400', '', '{}'),
  'a refusal in chunks, cut': (body) => refusal(body, 'Transfer-Encoding: chunked', '', '2', '{}', '0'),
};
// Answers to a pin that refuse it: the body of the one part as it is, or in chunks that are whole.
const NO_PRIVILEGE = '{"error":{"code":"0x80040220","message":"Principal user is missing privilege."}}';
// The guard's refusal under a status it does not explain: whether the change set ran is not known, and the service said no to an operation of it.
const PIN_CONTRADICTED = (body) => ({ ...refusal(body, '', NO_PRIVILEGE), statusCode: 503 });
const PIN_REFUSALS = {
  'a refusal': (body) => refusal(body, '', NO_PRIVILEGE),
  'a refusal in chunks, whole': (body) => refusal(body, 'Transfer-Encoding: chunked', '', NO_PRIVILEGE.length.toString(16), NO_PRIVILEGE, '0', ''),
  'a refusal in chunks with an extension and trailer': (body) => refusal(body, 'Transfer-Encoding: chunked', '', `${NO_PRIVILEGE.length.toString(16)};trace=one`, NO_PRIVILEGE, '0', 'X-Trace: one', ''),
};

/** @param {import('node:test').TestContext} t */
async function publishFaultWorld(t) {
  const org = makeOrg();
  await seedForeignWork(org);
  const ledger = createPublishLedger(org);
  const spec = kitchenSinkSpec();
  const folder = appFolder(spec);
  const page = path.join(folder.appDir, 'KitchenPage.tsx');
  fs.writeFileSync(page, PAGE_SOURCE);
  let spoil = null;
  let publishes = [];
  let pins = 0;
  let plainAdds = [];
  const deliver = async (req, body) => {
    const res = await org.request({ url: req.url, method: req.method, headers: req.headers, body });
    ledger.applied(req, body, res);
    return { statusCode: res.statusCode, headers: res.headers || {}, body: Buffer.isBuffer(res.body) ? res.body : res.body === undefined ? '' : String(res.body) };
  };
  const answer = async (req, body) => {
    const path = pathOf(req.url);
    const publish = path === '/PublishXml';
    const plainAdd = req.method === 'POST' && path === '/AddAppComponents';
    if (plainAdd) plainAdds.push(JSON.parse(body));
    if (publish) publishes.push({ scopes: publishedScopes(body), pendingBefore: [...ledger.pending.keys()], componentsBefore: components() });
    const pin = !publish && isPin(req, body || '');
    if (pin) pins += 1;
    const fault = spoil && (publish ? spoil.publish && spoil.publish(publishes.at(-1).scopes, publishes.length - 1)
      : pin ? spoil.pin : plainAdd && spoil.plainAdd);
    if (!fault) return deliver(req, body);
    if (publish) publishes.at(-1).fault = fault;
    if (fault.applied) await deliver(req, body);
    return typeof fault.answer === 'function' ? fault.answer(body) : fault.answer;
  };
  const route = engineEntryOver(t, { org, answer });
  const find = (set, match) => org.find(set, match)[0];
  const app = () => find('appmodules', (a) => a.uniquename === 'contoso_kitchensink');
  // The app's components by kind and name, as the organisation holds them ("26:My Open Tasks").
  function components() {
    const own = app();
    if (!own) return [];
    const nameOf = (id) => ['savedqueries', 'systemforms', 'savedqueryvisualizations'].map((set) => org.rowsOf(set).get(bare(id))).filter(Boolean).map((r) => r.data.name)[0];
    return [...org.rowsOf('appmodulecomponents').values()].filter((c) => bare(c.data._appmoduleidunique_value) === bare(own.appmoduleidunique))
      .map((c) => `${c.data.componenttype}:${nameOf(c.data.objectid) || c.data.objectid}`).sort();
  }
  let revision = 0;
  return {
    org, ledger, spec, components,
    /** One `--apply --publish` of the spec, as a maker runs it. `spoil`: `{ publish: (scopes, index) => fault|null, pin: fault, plainAdd: fault }`. */
    async build(faults = null) {
      spoil = faults; publishes = []; pins = 0; plainAdds = [];
      const { run, result } = route.main(spec, { argv: ARGV, folder });
      const settled = await result;
      spoil = null;
      const stderr = run.cli.stderrText();
      return {
        exit: settled.exitCode === undefined ? 1 : settled.exitCode, thrown: settled.thrown, payload: run.printed.payload, publishes, pins, plainAdds, stderr,
        // What a maker reads as unfinished: the warnings and the failure. The progress lines name everything, so they are not in it.
        unfinished: [...stderr.split(/\r?\n/).filter((line) => /^(⚠| *\[\d+\/\d+\] ✗)/.test(line)), settled.thrown ? settled.thrown.message : ''].join('\n'),
        pending: [...ledger.pending.keys()],
      };
    },
    /** A maker's edit of the spec to each kind a rebuild writes: a table, a view, a chart, two forms, the app and the page's source. */
    revise() {
      const text = `revision ${revision += 1}`;
      for (const item of [spec.entities[0], spec.views[0], spec.charts[0], spec.forms[0], spec.forms[3], spec.app]) item.description = text;
      fs.writeFileSync(folder.specPath, JSON.stringify(spec));
      fs.writeFileSync(page, PAGE_SOURCE.replace(/return/, `/* ${text} */ return`));
    },
    /** A view deleted in Maker, so the next build creates it again and adds it to the app with one pin change set. */
    async deleteView(name) {
      const view = find('savedqueries', (v) => v.name === name);
      await org.request({ url: `${org.API}/savedqueries(${view.savedqueryid})`, method: 'DELETE', headers: {} });
    },
  };
}

module.exports = { publishFaultWorld, PUBLISH_FAULTS, PIN_ANSWERS, PIN_REFUSALS, PIN_CONTRADICTED };
