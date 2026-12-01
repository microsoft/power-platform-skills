'use strict';
// The in-memory `languages` port (engine/ports/languages.js): each environment's base language and provisioned languages, as a test
// declares them. An environment the test did not declare, or one declared `unreachable`, is a read that could not be made: both reads
// answer null, and `orgLanguageCode` tells its `failed(why)` the declared reason. Every read is logged, in order.
//
//   const languages = createMemoryLanguages({ 'https://contoso.crm.dynamics.com': { base: 1033, provisioned: [1033, 3082] },
//     'https://fabrikam.crm.dynamics.com': { unreachable: 'HTTP 503' } });

function createMemoryLanguages(environments = {}) {
  const reads = [];
  const at = (envUrl) => (Object.prototype.hasOwnProperty.call(environments, envUrl) ? environments[envUrl] : { unreachable: `no environment ${envUrl}` });
  const port = Object.freeze({
    async orgLanguageCode(envUrl, failed) {
      reads.push(['orgLanguageCode', envUrl]);
      const env = at(envUrl);
      if (env.unreachable !== undefined) {
        if (typeof failed === 'function') failed(env.unreachable);
        return null;
      }
      return env.base === undefined ? null : env.base;
    },
    async provisionedLanguages(envUrl) {
      reads.push(['provisionedLanguages', envUrl]);
      const env = at(envUrl);
      if (env.unreachable !== undefined || !Array.isArray(env.provisioned)) return null;
      return env.provisioned.slice();
    },
  });
  return { port, reads: () => reads.slice() };
}

module.exports = { createMemoryLanguages };
