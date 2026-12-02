'use strict';
// language.list — the languages an environment has provisioned, each with its culture code, English name and text direction, and
// its base language: { baseLanguage, languages, unmapped, summary } — what the generative-page planner decides localization from
// (engine/support/lcid-cultures.js describeEnvironmentLanguages says how an LCID is mapped, and that one the table does not name
// stays numeric and is reported in `unmapped`, never guessed). Read-only. Its port is the environment's two methods:
// `environmentLanguages()` answers what the SDK's getEnvironmentLanguages() answers (three read-only GETs: base, provisioned,
// available), and `languageName(code)` is the host's English name of a culture code, called synchronously, or no text where it has
// none — the engine reads no Intl (a hosting worker's V8 has none), so the host hands its names in. The command line
// (scripts/list-languages.js) binds its throwaway SDK and Node's Intl.DisplayNames; a hosted host binds its own. A host that binds
// no environment port, or one without both methods, is refused CAPABILITY_UNAVAILABLE naming the port before any read. A failed
// read, or an answer that is no list of languages (ENVIRONMENT_LANGUAGES_UNREADABLE), is the thrown error, reported as
// OPERATION_FAILED and kept whole under full diagnostics, so the command line prints its own words and code.
const { R } = require('../contract/result-schema.js');
const { lazyFunctions } = require('../support/lazy-functions.js'); const { describeEnvironmentLanguages } = lazyFunctions(() => require('../support/lcid-cultures.js'));

module.exports = {
  id: 'language.list',
  summary: 'List the languages the environment has provisioned, with culture code, English name and text direction, and its base language.',
  mutates: false,
  capabilities: ['environment'],
  conditionalCapabilities: [],
  calls: { environment: ['environmentLanguages', 'languageName'] },
  services: [],
  conditionalServices: [],
  uses: [],
  tokens: 'environment',
  features: 'none',
  input: { type: 'object', required: [], properties: {} },
  async run({ ports }) {
    const reads = await ports.environment.environmentLanguages();
    return describeEnvironmentLanguages(reads, { of: (code) => ports.environment.languageName(code) });
  },
  // Every language is the environment's: a safe answer says whether there is a base language and counts the rest.
  result: R.object({
    baseLanguage: R.presence,
    languages: R.counted,
    unmapped: R.counted,
    summary: R.counted,
  }),
};
