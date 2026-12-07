'use strict';
// The in-memory `languages` port (engine/ports/languages.js): each environment's base language and provisioned languages, as a test
// declares them. An environment the test did not declare, or one declared `unreachable`, is a read that could not be made: both reads
// answer null, and `orgLanguageCode` tells its `failed(why)` the declared reason. One declared `fault` (an Error) is a host whose read
// throws before any request is made (a module that will not load): the port holds to the contract all the same — null, never a
// rejection, and `failed(why)` told the fault's message. A provisioned list the contract does not allow (empty, or one entry that is no
// LCID) is answered as null, the all-or-nothing rule. Every read is logged, in order.
//
//   const languages = createMemoryLanguages({ 'https://contoso.crm.dynamics.com': { base: 1033, provisioned: [1033, 3082] },
//     'https://fabrikam.crm.dynamics.com': { unreachable: 'HTTP 503' } });
const { checkProvisionedLanguages } = require('../../../../../../plugins/model-apps/engine/ports/languages.js');

function createMemoryLanguages(environments = {}) {
  const reads = [];
  const at = (envUrl) => {
    const env = Object.prototype.hasOwnProperty.call(environments, envUrl) ? environments[envUrl] : { unreachable: `no environment ${envUrl}` };
    if (env.fault !== undefined) throw env.fault;
    return env;
  };
  const port = Object.freeze({
    async orgLanguageCode(envUrl, failed) {
      reads.push(['orgLanguageCode', envUrl]);
      const fail = (why) => { if (typeof failed === 'function') failed(why); return null; };
      let env;
      try {
        env = at(envUrl);
      } catch (e) {
        return fail((e && e.message) || String(e));
      }
      if (env.unreachable !== undefined) return fail(env.unreachable);
      return env.base === undefined ? null : env.base;
    },
    async provisionedLanguages(envUrl) {
      reads.push(['provisionedLanguages', envUrl]);
      let env;
      try {
        env = at(envUrl);
      } catch {
        return null;
      }
      if (env.unreachable !== undefined || checkProvisionedLanguages(env.provisioned).length > 0 || env.provisioned === null) return null;
      return env.provisioned.slice();
    },
  });
  return { port, reads: () => reads.slice() };
}

module.exports = { createMemoryLanguages };
