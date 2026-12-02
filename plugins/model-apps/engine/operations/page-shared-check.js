'use strict';
// page.sharedCheck — before a page edit is uploaded, the OTHER apps whose navigation shows the page, judged against the apps the user
// confirmed (features/app/page-shared-check.js): { shared, confirmed?, pageId, appId, apps, unconfirmed?, message? }. Read-only. Its
// one port is the environment's page scan, `pageSharedWith(pageId, appId)`: the command line (scripts/genpage-shared-check.js) binds its
// page backend's `sharedWith`, and a hosted host binds its own. A host that binds none, or one without that method, is refused
// CAPABILITY_UNAVAILABLE naming the port before any read. A failed scan is the thrown error (OPERATION_FAILED, kept whole under full
// diagnostics, so the command line prints the backend's own code and the apps it could not read).
const { R } = require('../contract/result-schema.js');
const { lazyFunctions } = require('../support/lazy-functions.js'); const { checkPageShared } = lazyFunctions(() => require('../features/app/page-shared-check.js'));
// The id rule the command line holds its flags to: a hosted caller's ids are held to the same one before anything is read.
const { GUID_RE } = require('../contract/operation-inputs.js');

module.exports = {
  id: 'page.sharedCheck',
  summary: 'Name the other apps whose navigation shows a page, and say whether the user has confirmed an edit may reach every one of them.',
  mutates: false,
  capabilities: ['environment'],
  conditionalCapabilities: [],
  calls: { environment: ['pageSharedWith'] },
  services: [],
  conditionalServices: [],
  uses: ['failure'],
  tokens: 'environment',
  features: 'none',
  input: {
    type: 'object',
    required: ['pageId', 'appId', 'confirmed'],
    properties: {
      pageId: { type: 'string', description: 'the page (a GUID) the edit is uploaded to' },
      appId: { type: 'string', description: 'the app (a GUID) the edit is made from, never named as another app' },
      confirmed: { type: 'array', description: 'the unique names of the apps the user confirmed the change may reach (none is an empty list)' },
    },
  },
  async run({ input, ports, failure, CODES }) {
    // The input shape checks types only; the ids and the names are checked here, before the scan, each refusal naming its field as a
    // finding (what the safe envelope keeps of an INVALID_INPUT). The command line has refused all of these already with its own words.
    const bad = [
      ...['pageId', 'appId'].filter((field) => !GUID_RE.test(input[field])),
      // A blank name confirms nothing; the command line trims each name and refuses an empty one before it gets here.
      ...(input.confirmed.every((name) => typeof name === 'string' && name.trim().length > 0) ? [] : ['confirmed']),
    ];
    if (bad.length) {
      return failure(CODES.INVALID_INPUT, `${bad.join(' and ')} ${bad.length === 1 ? 'is' : 'are'} not valid: the ids are GUIDs and the confirmed apps are unique names. Nothing was read.`, {
        details: { field: bad[0] }, safe: { findings: bad.map((field) => ({ code: 'invalid', path: [field] })) },
      });
    }
    const environment = { pageSharedWith: (pageId, appId) => ports.environment.pageSharedWith(pageId, appId) };
    return checkPageShared(environment, { pageId: input.pageId.toLowerCase(), appId: input.appId.toLowerCase(), confirmed: input.confirmed });
  },
  // The ids and the confirmed names are the caller's; the apps found and the question naming them are the environment's.
  result: R.object({
    shared: R.boolean,
    confirmed: R.boolean,
    pageId: R.authored,
    appId: R.authored,
    apps: R.counted,
    unconfirmed: R.counted,
    message: R.presence,
  }),
};
