'use strict';
// The authoring language of a build, resolved before the maker SDK exists. Part of the table provisioning (entity-provision.js, which
// exports it too); it reads only through what its caller hands it.
const { resolveLanguageCode } = require('./language-code.js');
const { serviceFailure } = require('../../transport/retry-policy.js');
const { requirePorts } = require('../../support/required-ports.js');

// Resolve the AUTHORING language once, at transport level, before the maker SDK is constructed.
//
// #455: `MakerSdkOptions.languageCode` is a construction-time option - the App, Form and Dashboard
// adapters bake it in, so it must be known before `createMakerSdk`. But the default source for it is
// `organization.languagecode`, which the SDK itself would normally read. That circularity is why
// this reads over the transport hatch instead.
//
// Same precedence as `resolveLanguageCode`, and deliberately so: an explicit CLI flag, then the App
// Spec field, then the organization's base language, else a refusal before anything is written. The explicit branches are also
// checked against the provisioned set here, so the halt happens once - before the SDK exists and
// long before any label is written.
//
// `readOrg(url, failed)` / `provisionedLanguages` are injected for tests; a read `failed(why)` and `refusedFirst`: see resolveLanguageCode. `languages` is the port of both reads (engine/ports/languages.js; on Node, host/node/languages.js): what an injected reader does not cover is read through it (a `languages` lacking a read is refused by name before anything is read), and a read neither covers is refused by name before anything is read (on Node, the library module hands dataverse-auth's own reads when
// there is no `languages`).
async function resolveAuthoringLanguage(args) {
  // No arguments at all is a host that supplied no read: refused by name, as below, before anything is read.
  if (args === null || args === undefined) requirePorts('resolveAuthoringLanguage', args, { languages: ['orgLanguageCode', 'provisionedLanguages'] });
  const { envUrl, languageCode, spec, warn, readOrg, provisionedLanguages, languages, refusedFirst } = args;
  if (languages !== undefined || !readOrg || !provisionedLanguages) requirePorts('resolveAuthoringLanguage', { languages }, { languages: ['orgLanguageCode', 'provisionedLanguages'] });
  const readOrgLcid = readOrg || ((url, failed) => languages.orgLanguageCode(url, failed));
  const probe = provisionedLanguages || (() => languages.provisionedLanguages(envUrl));
  return await resolveLanguageCode({
    // resolveLanguageCode only needs `.queryRecords('organization', ...)`; adapt the transport read to
    // that shape rather than duplicating the precedence ladder, so the two paths cannot drift.
    provision: {
      queryRecords: async (set) => {
        if (set !== 'organization') return [];
        let unread = null;
        const lcid = await readOrgLcid(envUrl, (why) => { unread = why; });
        if (unread !== null) throw serviceFailure(unread);
        return lcid ? [{ languagecode: lcid }] : [];
      },
    },
    spec,
    languageCode, environment: envUrl,
    warn,
    provisionedLanguages: probe, refusedFirst,
  });
}

module.exports = { resolveAuthoringLanguage };
