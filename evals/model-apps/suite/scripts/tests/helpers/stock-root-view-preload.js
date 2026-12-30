'use strict';
// A public view of an authorized stock parent, for stock-apply-roots.test.js: a `node --require` preload of the standalone
// `provision-entities.js --apply` (loaded before the entry, so the entry destructures the export replaced here) that hands the data-model
// phase the run's own SDKs - which the entry made and authorized itself - or views of them made through their public `withTransport`.
// Nothing is minted, kept or forwarded here: a view is made exactly as any caller holding the SDK would make one.
//
//   STOCK_ROOT_VIEW   parent   the run's own SDKs, unchanged (the parent keeps its fallback)
//                     view     a view whose transport is the session's own, passed through unchanged
//                     relay    a view whose change set send relays the session's dispatch receipt when it is handed one (helpers/receipt-relay.js)
//                     nested   a view of a view, both passing the transport through
//                     twice    a view that sends a change set twice and answers with the second answer
//                     derived  the run's own SDKs, each after a relaying view was derived from it through its public withTransport
//   STOCK_ROOT_VIEW_LOG  where the relay's count of what it met is written at exit (sends, receipts, records), when it is set
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const { receiptRelay, over } = require('./receipt-relay.js');

const provision = require(path.resolve(PLUGIN_ROOT, 'scripts', 'host', 'entity-provision.js'));
const mode = process.env.STOCK_ROOT_VIEW || 'parent';

const same = (t) => t;
const relay = receiptRelay();
if (process.env.STOCK_ROOT_VIEW_LOG) process.on('exit', () => fs.writeFileSync(process.env.STOCK_ROOT_VIEW_LOG, JSON.stringify(relay.seen)));
const twice = (t) => over(t, (target) => async (...args) => { await target.postRaw(...args); return target.postRaw(...args); });
const VIEWS = {
  parent: (sdk) => sdk,
  view: (sdk) => sdk.withTransport(same),
  relay: (sdk) => sdk.withTransport(relay),
  nested: (sdk) => sdk.withTransport(same).withTransport(same),
  twice: (sdk) => sdk.withTransport(twice),
  derived: (sdk) => { sdk.withTransport(relay); return sdk; },
};
const viewOf = VIEWS[mode];
if (!viewOf) throw new Error(`stock-root-view-preload: no view ${mode}`);

const own = provision.provisionDataModel;
provision.provisionDataModel = (args) => own({ ...args, sdk: viewOf(args.sdk), provision: viewOf(args.provision) });
