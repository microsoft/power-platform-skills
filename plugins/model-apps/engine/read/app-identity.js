'use strict';

// Resolve `--app` to an app GUID. Accepts the app's id, its immutable `uniquename`, or - as a convenience - its DISPLAY name.
// Identity order matters: an id and a uniquename are unique and authoritative, so they are tried first and a display-name query is
// never issued for them.
//
// A display NAME is resolved only as a LAST RESORT and FAILS CLOSED on ambiguity. Unlike a uniquename it is mutable and NOT unique -
// Dataverse happily holds two appmodules both named "Sales" - so silently taking the first match could download a different app
// than the operator meant. On multiple matches the candidate unique names are returned instead of a guess.
//
// `sdk` needs only `queryRecords(entity, { select, filter, top })`, the SDK's own (its rows carry a non-enumerable `hasMore`).
// Returns { appId, matchedBy?, uniqueName? } on success, or { error } describing how to retry.

const { exactOne, distinctRows } = require('../support/query-completeness.js');
const { lazyFunctions, PREPARE } = require('../support/lazy-functions.js'); const { familiesOf, [PREPARE]: loadFamilies } = lazyFunctions(() => require('../support/sdk-families.js')); // the SDK's members where the SDK places them
const { odataLit, [PREPARE]: loadOData } = lazyFunctions(() => require('../contract/odata.js'));

async function resolveAppId(sdk, appArg) {
  if (/^[0-9a-fA-F-]{36}$/.test(appArg)) return { appId: appArg };
  // OData string literals escape a single quote by DOUBLING it: O'Brien -> 'O''Brien'.
  const byUnique = await familiesOf(sdk).records.queryRecords('appmodule', { select: ['appmoduleid'], filter: `uniquename eq '${odataLit(appArg)}'`, top: 1 });
  if (byUnique && byUnique[0] && byUnique[0].appmoduleid) return { appId: byUnique[0].appmoduleid, matchedBy: 'uniqueName' };

  const byName = await familiesOf(sdk).records.queryRecords('appmodule', { select: ['appmoduleid', 'uniquename', 'name'], filter: `name eq '${odataLit(appArg)}'`, top: 50 });
  // Count DISTINCT apps (a paginating server can repeat a row), and refuse an answer the server said is incomplete exactly like an
  // ambiguous one: one row of a cut-short answer does not prove the name is unique. `byName` is judged before any copy - the SDK's
  // `hasMore` is non-enumerable (engine/support/query-completeness.js).
  const judged = exactOne(byName || [], 'appmoduleid');
  if (judged.outcome === 'one') return { appId: judged.row.appmoduleid, matchedBy: 'displayName', uniqueName: judged.row.uniquename };
  if (judged.outcome === 'ambiguous' || judged.outcome === 'incomplete') {
    const matches = distinctRows(byName, 'appmoduleid').rows;
    const names = matches.map((m) => m.uniquename).filter(Boolean).join(', ');
    const shared = judged.outcome === 'ambiguous' ? `shared by ${matches.length} apps` : `the lookup could not prove unique (the answer said more apps carry it than it returned)`;
    return { error: `'${appArg}' is a DISPLAY name ${shared} \u2014 display names are not unique, so re-run --app with ${names ? `one of these unique names: ${names}` : `the app's unique name`}` };
  }
  return { error: `app '${appArg}' not found \u2014 --app takes the app's id (GUID), its unique name (e.g. new_myapp), or an unambiguous display name` };
}

// The line that tells the maker a display name was resolved: the unique name is what every later build and teardown is given, and it
// survives a rename of the display name. One text, so a host that reads twice can recognise the second telling (host/app-read-download.js).
const displayNameResolved = (appArg, uniqueName) => `(resolved display name '${appArg}' to app unique name '${uniqueName}' \u2014 prefer the unique name, it is immutable)\n`;

// Loads the family selector this file takes lazily (and the files its reads reach), ahead of a read's first call, so the read loads nothing
// while it runs: an entry that hands a read out calls it when the read is acquired (engine/support/lazy-functions.js PREPARE).
function prepareReads() { loadFamilies(); loadOData(); }

module.exports = { resolveAppId, displayNameResolved, prepareReads };
