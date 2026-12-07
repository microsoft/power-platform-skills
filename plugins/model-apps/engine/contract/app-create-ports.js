'use strict';
// The ports of the `app.create` operation (engine/operations/app-create.js), by port and method: data only, so the descriptor reads
// them without loading the run (engine/features/app/app-create.js, which takes the same lists).
//   environment — the platform, as the host holds it (the one port: the Node host binds an operation's methods on its environment):
//     withThrowawaySdk(env, fn) — runs fn(make) over a maker SDK in a workspace of its own, removed when fn settles; `make(options?)`
//       answers an SDK instance (the reads are made through one, the writes through one made in the environment's base language);
//     readViewPins(env, pages) — the tables the pages read and the default public view of each, read by the page backend in a
//       workspace of its own: { dataSources, viewIds, warnings };
//     randomHex() — the 8 hex digits a derived unique name ends with;
//     newId() — the id the app's site map is created under, chosen before the first write.
const APP_CREATE_PORTS = Object.freeze({
  environment: Object.freeze(['withThrowawaySdk', 'readViewPins', 'randomHex', 'newId']),
});

module.exports = { APP_CREATE_PORTS };
