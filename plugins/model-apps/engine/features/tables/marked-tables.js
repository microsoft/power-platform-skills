'use strict';
// Whether a table is there, where one answer is not enough to say so. First of all the tables an App Spec marks `existing: true` and the data-model phase (entity-provision.js) does not find. The mark says whose a table is, and only sometimes that it is
// there: a download puts it on every table, since it cannot tell which the app made, and that spec, or tables of it taken into another one, builds them in another
// environment. Nothing in a spec tells such a table from one a maker marked by hand, so the build makes what is not there, as it always did, and says so.
//
// What it may not do is take an answer for a missing table that is none. A table that was just made is answered 404 now and then for some seconds, also after a first
// 200 (live: for up to 3.4 s, in turn with the right answer), and a read that was refused or failed says nothing of it. So each such table is asked about again, and
//   - one that is there then is used as it is;
//   - one still answered 404 is missing, and is made, with a warning;
//   - of one whose last answer does not say, the build says that, and stops instead of making it.

const { BuildHalt } = require('../../transport/halt.js');
const { retryPolicyFor } = require('../../transport/retry-policy.js');

const ASK_AGAIN_MS = Object.freeze([1000, 3000]);
const listed = (names) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]);

const missingWords = (names) => { const [are, them] = names.length > 1 ? ['are', 'them'] : ['is', 'it']; return `${listed(names)} ${are} marked "existing": true in the App Spec and ${are} not in this environment. The build makes ${them}, as it does for the copy of a downloaded app. If ${names.length > 1 ? 'they' : 'it'} should be there already, the name or the environment (--env) is another one than you mean.`; };

// What each table is at the last of these asks: as findExistingTable answers it, null for one that is not there, { unread } for one whose answer does not say. All
// are asked in one wait, so that a copied app of many tables waits once; one that was found is not asked about again. One 404 among answers that do not say is one
// answer and no more, so such a table is asked about once more.
async function asked(entities, waits, { find, sleep }) {
  const answers = new Map();
  const misses = new Map();
  const round = async (these, ms) => {
    if (ms && these.length) await sleep(ms);
    for (const e of these) {
      // `hasLocalizedLabels`: of this read alone, which then does not fall back to the list of all tables. That one holds labels, which may not be read before a create
      // with labels in several languages (findExistingTable), and a table it does not list may be one this account is not shown.
      try { answers.set(e, await find(e.schemaName, { hasLocalizedLabels: true, attempts: 1, includeKeys: Boolean(e.alternateKeys && e.alternateKeys.length) })); } catch (thrown) {
        if (!thrown || thrown.code !== 'table-probe-inconclusive') throw thrown;
        answers.set(e, { unread: thrown });
      }
      if (answers.get(e) === null) misses.set(e, (misses.get(e) || 0) + 1);
    }
  };
  for (const ms of waits) await round(entities.filter((e) => !answers.get(e) || answers.get(e).unread), ms);
  await round(entities.filter((e) => answers.get(e) === null && misses.get(e) < 2), ASK_AGAIN_MS[0]);
  return answers;
}

/** Asks about these tables, which were not found, again: logical name -> the table, or null for one that is not there. Throws where the last answer for one does not say. */
async function askAgain(entities, { find, sleep, warn }) {
  const answers = await asked(entities, ASK_AGAIN_MS, { find, sleep });
  const unread = entities.filter((e) => (answers.get(e) || {}).unread);
  if (unread.length) {
    const { unread: halt } = answers.get(unread[0]);
    throw new BuildHalt(`could not read whether ${listed(unread.map((e) => e.schemaName))} ${unread.length > 1 ? 'are' : 'is'} in this environment (${/\(([^)]*)\)/.exec(halt.message)?.[1] || 'no answer'}). The App Spec marks ${unread.length > 1 ? 'them' : 'it'} "existing": true, so the build makes nothing in ${unread.length > 1 ? 'their' : 'its'} place. Run the same command again, with an account that may read the definitions of tables.`,
      { phase: 'data-model', code: 'table-probe-inconclusive', recoverable: true, retry: halt.retry || retryPolicyFor(halt.cause || halt), ...(halt.retryText ? { retryText: halt.retryText } : {}), ...(halt.statusCode ? { statusCode: halt.statusCode } : {}), ...(halt.cause ? { cause: halt.cause } : {}) });
  }
  const missing = entities.filter((e) => answers.get(e) === null);
  if (missing.length && typeof warn === 'function') warn(missingWords(missing.map((e) => e.schemaName)));
  return new Map([...answers].map(([e, found]) => [String(e.schemaName).toLowerCase(), found]));
}

/** The logical names of those of these tables that are not there, asked as often as that takes; the others are put in `there`, as far as they could be read. */
async function notThere(entities, { find, sleep, there }) {
  const answers = await asked(entities, [0, ...ASK_AGAIN_MS], { find, sleep });
  for (const [e, found] of answers) if (found && !found.unread) there.set(String(e.schemaName).toLowerCase(), found);
  return new Set(entities.filter((e) => answers.get(e) === null).map((e) => String(e.schemaName).toLowerCase()));
}

/** `first` was not found: asks about it and the marked tables after it in the spec. One an earlier attempt of this run made (`createdTables`) is left to the phase, which knows it. */
const askMarkedAgain = (spec, first, { createdTables, ...look }) => askAgain(spec.entities.slice(spec.entities.indexOf(first)).filter((e) => e.existing === true && !(createdTables instanceof Set && createdTables.has(e.schemaName.toLowerCase()))), look);

/** The dry run's words for the same tables, of which it looked once. */
const missingInPlan = (names) => `${listed(names)}: marked "existing": true in the App Spec and not found at the first look. A build asks again, and makes ${names.length > 1 ? 'those' : 'it'} where ${names.length > 1 ? 'they are' : 'it is'} still not there.`;

module.exports = { askMarkedAgain, notThere, missingInPlan };
