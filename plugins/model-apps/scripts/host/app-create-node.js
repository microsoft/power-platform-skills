'use strict';
// The Node side of the `app.create` operation (engine/operations/app-create.js): its environment port as scripts/apps.js composes it
// for one run (engine/contract/app-create-ports.js) - the throwaway SDK workspace the reads and the writes are made in, the page
// backend's reads of the tables the pages read and their default public views, and the random parts of a create (the unique name's
// hex digits, the site map's id).
//
// What the entry hands over is its own (`withThrowawaySdk`, `nodeTransport` and the crypto defaults `randomBytes` / `randomUUID`, which
// it destructured when it was required, and the page backend's factory, which `takePageBackend` reads off host/genpage-sdk.js once: just
// before a derived name's suffix is drawn - where the script took it, with the page titles - else when the views are read), all called
// bare, so an export replaced after that is not the one used, and a module a test stubs at the entry is; and `writeStderr`, its process's stderr). The test seams are the script's export's, unchanged: `httpClient` (the SDK's HttpClient in
// place of the az-token one) and `seams` ({ randomHex, newId, makeGenpageSdk }), each read where the script read it - `randomHex` when
// a unique name is derived, `makeGenpageSdk` when the views are read, `newId` when the site map's id is chosen.
const { leftOnDiskWarning } = require('../../engine/support/left-on-disk.js');

// The tables the pages read and the default public view of each - what `pac model genpage upload --app-id` pinned into the app on every upload, and what the placement of a page in an app
// that exists pins (host/genpage-sdk.js `placeInApp`). An app made around a page that was created with no app has had no upload to pin them, so the create does. Both reads are the page backend's:
// `describe` for a page's `dataSources` (a page the SDK holds as raw files has none it can read: `null`, which is said, never taken for "no tables") and `defaultViews`, the one definition of
// "the default public view of a table" that the placement uses too. The backend is the page backend's own - its own throwaway workspace, removed whichever way this ends.
//   -> { dataSources: [table...] (each once, in the order the pages name them), viewIds: [view id...] (each once), warnings: [text...] }
async function readViewPins(env, httpClient, pages, makeBackend, { nodeTransport, writeStderr }) {
  const backend = makeBackend(env, httpClient ? { httpClient } : nodeTransport(env));
  let pins = null;
  try {
    const warnings = [];
    const dataSources = [];
    for (const page of pages) {
      const described = await backend.describe(page.id);
      if (described.dataSources === null) warnings.push(`page ${page.id} (${JSON.stringify(page.title)}) is held as raw files, so the tables it reads are not known and no view was pinned for it`);
      for (const table of described.dataSources || []) if (!dataSources.includes(table)) dataSources.push(table);
    }
    const found = dataSources.length ? await backend.defaultViews(dataSources) : { views: [], warnings: [] };
    // One view is one component of the app, whichever tables answered it: named twice it would be sent twice in the one AddAppComponents, and
    // a record of the create holds each view once (engine/features/app/create-reconcile.js checkManifest). The backend answers every id in
    // lower case, so the same id in two letter cases is the same text here.
    pins = { dataSources, viewIds: [...new Set(found.views.map((view) => view.viewId))], warnings: [...warnings, ...found.warnings] };
    return pins;
  } finally {
    // dispose() says, in `{ left }`, which folder it could not remove (a handle a scanner holds), and that folder holds page source. The create's outcome is not changed by it. A read that
    // succeeded carries the warning in its own `warnings`, which the output prints; one that failed has no result to carry it - the create is refused with that failure - so it goes to stderr.
    let leftOnDisk = null;
    try { leftOnDisk = leftOnDiskWarning(await backend.dispose({ waitMs: 10000 })); } catch { /* the backend's own throwaway folder; nothing to say when it cannot even answer */ }
    if (leftOnDisk) {
      if (pins) pins.warnings.push(leftOnDisk);
      else writeStderr(`\u26a0 ${leftOnDisk}\n`);
    }
  }
}

/**
 * @param {object} [httpClient] - the SDK's HttpClient; the az-token one for the run's environment when omitted (a test seam)
 * @param {object} seams - { randomHex(), newId(), makeGenpageSdk(env, deps) }, each optional (a test seam)
 * @param {object} entry - { withThrowawaySdk, takePageBackend, nodeTransport, randomBytes, randomUUID, writeStderr, createRecord }: the entry's own requires,
 *   its stderr (the process the entry runs in, as a test that loads the entry sees it), and - for an unnamed create run from the command line -
 *   what keeps its record (host/app-create-record.js recordedPorts), or null
 * @returns {object} the environment port
 */
function appCreatePorts(httpClient, seams, { withThrowawaySdk, takePageBackend, nodeTransport, randomBytes, randomUUID, writeStderr, createRecord }) {
  const ports = {
    withThrowawaySdk: (env, fn) => withThrowawaySdk({ env, httpClient, clientDeps: nodeTransport(env), prefix: 'apps-' }, fn),
    readViewPins: (env, pages) => readViewPins(env, httpClient, pages, seams.makeGenpageSdk || takePageBackend(), { nodeTransport, writeStderr }),
    randomHex: () => {
      takePageBackend();
      return (seams.randomHex || (() => randomBytes(4).toString('hex')))();
    },
    newId: () => (seams.newId || randomUUID)(),
  };
  return createRecord ? createRecord(ports) : ports;
}

module.exports = { appCreatePorts };
