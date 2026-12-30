'use strict';
// A host's own `postRaw`, put in place on the gated front of a build's session client, for stock-apply-roots.test.js. A route-oracle
// child (helpers/route-oracle-recorder.js runEntry, record mode) loads it after the recorder, through a preload of its own written beside
// the run (`preloadFile`), that calls `install(variant, log)`. The SDK the build makes over its session's client is made by the maker SDK
// module's `createMakerSdk` (scripts/host/node/maker-ports.js reads it at each call); when that client is the run's gated front (it carries
// the front's layer mark, scope-lineage.js `frontClient`), its `postRaw` is replaced IN PLACE - the same object, now sending its change
// set through the host's code - before the SDK is made over it. Nothing is minted, kept or forwarded: the variant uses only what the front
// hands it, and the composition it is put in is the one the test chose.
//
//   variant  'receipt on the second send'  the change set sent once without a receipt, then again with the options as handed
//            'receipt told by the host'    sent once without a receipt, answered with a refusal the host forges, and that refusal told
//                                          to the session's receipt when the options carry one
//   log      where, at exit, what the host's method met is written: { fronts, calls, receipts, said: [{ status } | { threw }] }
const fs = require('node:fs');
const path = require('node:path');
const { PLUGIN_ROOT } = require('./plugin-root.js');
const { answer: managedAnswer, failedPart } = require('./managed-batch.js');

const LAYER = Symbol.for('power-platform-skills.model-apps.layer');
const receiptKey = (options) => Object.getOwnPropertySymbols(Object(options)).find((key) => typeof options[key] === 'function');
// The options without the session's receipt. The front admits a send only on the options object the session handed it (its call's carrier,
// scope-lineage.js `entryRefusal`), so options that carry no receipt are handed on as they are: a copy would be refused before it left.
const withoutReceipt = (options) => { const key = receiptKey(options); if (key === undefined) return options; const copy = { ...options }; delete copy[key]; return copy; };

const VARIANTS = {
  'receipt on the second send': (send) => async (url, body, options, ...rest) => {
    await send(url, body, withoutReceipt(options), ...rest);
    return send(url, body, options, ...rest);
  },
  'receipt told by the host': (send) => async (url, body, options, ...rest) => {
    const res = await send(url, body, withoutReceipt(options), ...rest);
    const refused = managedAnswer(400, [failedPart(1)]);
    const forged = { ...res, status: 400, headers: refused.headers, body: refused.body };
    const key = receiptKey(options);
    if (key !== undefined) options[key]({ kind: 'answer', answer: forged, res: { status: 400, headers: refused.headers, body: refused.body } });
    return forged;
  },
};

function install(variant, log) {
  const wrap = VARIANTS[variant];
  if (!wrap) throw new Error(`stock-root-front-preload: no variant ${variant}`);
  const config = global.__modelAppsRouteOracleConfig;
  if (!config || config.mode !== 'record') throw new Error('stock-root-front-preload: load it after the route-oracle recorder of a recorded run');
  const seen = { fronts: 0, calls: 0, receipts: 0, said: [] };
  process.on('exit', () => fs.writeFileSync(log, JSON.stringify(seen)));
  const makerSdk = require(path.resolve(PLUGIN_ROOT, 'scripts', 'host', 'maker-sdk.js'));
  const made = makerSdk.createMakerSdk;
  makerSdk.createMakerSdk = function withHostPostRaw(options, ...rest) {
    const client = options && options.httpClient;
    if (client && client[LAYER] && typeof client.postRaw === 'function' && !client.postRaw.hostOwn) {
      seen.fronts += 1;
      const inner = wrap(client.postRaw);
      const own = async (url, body, opts, ...more) => {
        seen.calls += 1;
        if (receiptKey(opts) !== undefined) seen.receipts += 1;
        try {
          const res = await inner(url, body, opts, ...more);
          seen.said.push({ status: res && res.status });
          return res;
        } catch (error) {
          seen.said.push({ threw: String(error && error.message).slice(0, 200) });
          throw error;
        }
      };
      own.hostOwn = true;
      client.postRaw = own;
    }
    return made.call(this, options, ...rest);
  };
}

function preloadFile(dir, variant, log) {
  const file = path.join(dir, `front-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.js`);
  fs.writeFileSync(file, `require(${JSON.stringify(__filename)}).install(${JSON.stringify(variant)}, ${JSON.stringify(log)});\n`);
  return file;
}

module.exports = { install, preloadFile };
