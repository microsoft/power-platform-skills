'use strict';
// The engine's app.read (engine/operations/app-read.js) over a read result a test chooses, with no environment: the steps after the
// read — the lossy check, validation, the warnings, the publication of the spec — over the strict in-memory host
// (engine/tests/helpers/memory-host.js). What the operation answers is what the command line prints: the host spreads the answer into
// its result whole (scripts/host/app-read-download.js, readForDownload).
//
//   const { answer, warnings, staged } = await finishRead(read, { allowLossy: true });
//   answer            the operation's answer, or `{ failed: { code, message, outcome, details } }` for a failure
//   warnings          every line it handed to stderr
//   staged.spec       the text of the app-spec.json it published, or null when it published nothing
//
// `read` is what the read itself makes (engine/read/model-app.js, readModelApp): `{ ok, spec, pages, entities, webResources, ... }`.
// download-model-app.js's runDownload returns the same object (less its warnings), so a test may hand one of its results here.
const { createMemoryHost } = require('../../../engine/tests/helpers/memory-host.js');
const appRead = require('../../../../../../plugins/model-apps/engine/operations/app-read.js');
const { CODES } = require('../../../../../../plugins/model-apps/engine/index.js');
const { openStagingPublish } = require('../../../../../../plugins/model-apps/engine/read/staging-publish.js');
const { capturePriorSpec } = require('../../../../../../plugins/model-apps/engine/read/prior-snapshot.js');
const { takeUrl, contractParse } = require('../../../../../../plugins/model-apps/engine/ports/url.js');

// A read session that answers the navigation language (1033) and hands back `read` as what the read made.
function sessionReturning(read) {
  return {
    async read(_use, { prepare }) {
      await prepare(async () => ({ status: 200, headers: {}, body: { value: [{ languagecode: 1033 }] } }));
      return { ok: true, status: 'ok', value: { read }, error: null, leaks: [], releaseFailures: [], retained: [], quarantined: [] };
    },
  };
}

async function finishRead(read, input = {}) {
  const host = createMemoryHost({ credentials: 'engine', sources: { form: 'files', files: {} }, staging: {} });
  const app = (read && read.spec && read.spec.app && read.spec.app.uniqueName) || 'contoso_app';
  const warnings = [];
  const FAILURE = Symbol('failure');
  const failure = (code, message, extra = {}) => ({ [FAILURE]: { code, message, ...extra } });
  const facts = { pluginVersion: '0.0.0-test', parseUrl: contractParse(takeUrl(host.ports.url).port) };
  const ports = {
    session: sessionReturning(read),
    prior: { capture: () => capturePriorSpec(host.ports.sources) },
    staging: {
      async open() {
        const publication = await openStagingPublish(host.ports.staging);
        return { ...publication, publish: () => publication.publish({ cancel: host.ports.cancel }) };
      },
    },
    compiler: { offered: () => false, ensure: async () => false, parser: () => { throw Object.assign(new Error('none'), { code: 'PAGE_PARSER_UNAVAILABLE' }); } },
  };
  const answer = await appRead.run({ input: { app, languageCode: 1033, ...input }, ports, facts, warn: (w) => warnings.push(w), failure, CODES });
  host.assertDone();
  return { answer: answer && answer[FAILURE] ? { failed: answer[FAILURE] } : answer, warnings, staged: host.stagingState() };
}

module.exports = { finishRead, sessionReturning };
