#!/usr/bin/env node
'use strict';
// list-tables: the tables of an environment, optionally the ones named by a search — through the vendored SDK. It does what
// `pac model list-tables [--search <terms>]` does — the generative-page planner and `/app-builder` use that to find out which tables exist —
// without the Power Platform CLI.
//
// The SDK's `findTables(term)` reads the environment's table definitions once —
//   GET /EntityDefinitions?$select=LogicalName,SchemaName,EntitySetName,DisplayName,IsCustomEntity
// — and keeps the tables whose logical name, schema name or display name contains the term, whatever the letter case. That is `pac`'s
// --search too (a substring over those three names, so `account` also finds `accountleads` and `msdyn_accountkpiitem`): measured against
// `pac model list-tables`, the same tables for the whole list and for each of five searches.
//
// --search takes one term or several, comma-separated, as `pac` did. Each term is one `findTables(term)` — a read of the whole list, which the
// SDK does not cache — and the reads run a few at a time (at most READ_CONCURRENCY in flight, so a search for many terms is not one long
// queue and is not a burst either); the answers are joined, a table once (by logical name), in the order of the terms and, within a term, as
// the SDK returns them. Without --search every table is listed: about 200 KB of JSON for an environment with 1,700 tables, so a caller that
// wants a few tables searches for them.
// --exact keeps only the tables whose logical name IS a term (any letter case) and names the terms no table has: it is what the planner did by
// hand with the substring matches, "is `cr_ticket` a table or only part of the name of one". It reads the list ONCE, as the unfiltered
// listing does, however many terms there are, and picks the named tables out of it, in the order of the terms; the SDK's substring rule is
// not applied for it, so it cannot differ from, or have to be kept in step with, that rule.
// --type custom|standard|all (default all) is `pac`'s own: only the custom tables, or only the standard ones. It is what keeps the answer short for
// the planner's dominant-prefix step, which reads every table and keeps the custom ones. `custom` is the SDK's own option,
// `findTables(term, { customOnly: true })`, which keeps the tables the platform flags `IsCustomEntity` — the read is the same one — so what counts as
// custom is the SDK's and `pac`'s (every table a managed solution brought counts as custom) and never decided here. The SDK has no option for the
// other kind, so `standard` is the rows its answer flags as not custom. With --exact, a term that names a table of the other kind is `missing`.
//
// Like every script here it emits no telemetry of its own (the plugin's hooks do), and it never prints a token.
//
// Usage: node scripts/list-tables.js --env <envUrl> [--search "<term>[,<term>...]"] [--exact] [--type custom|standard|all]
//   --env     the environment's https origin, e.g. https://contoso.crm.dynamics.com
//   --search  a term, or several separated by commas (spaces around a term are dropped; a term can hold spaces)
//   --exact   with --search: only the tables whose logical name equals a term; `missing` names the terms with no table
//   --type    only the custom tables, only the standard ones, or all (the default), in any letter case
//
// Output (stdout, one pure-ASCII JSON line — every character beyond ASCII is a \uXXXX escape any JSON parser reads back), exit 0:
//   { "ok": true, "search": ["incident", "cr_ticket"], "exact": true, "type": "custom", "count": 1,
//     "tables": [ { "logicalName": "cr_ticket", "displayName": "Support Ticket", "schemaName": "cr_Ticket", "isCustom": true } ],
//     "missing": ["incident"] }
//   `search`, `exact` and `missing` appear only when --search, and --search with --exact, were given; `type` only when --type was (as typed, lower-cased).
//   `isCustom` is what `pac` printed as Type `Custom` (true) or `Standard` (false); every table a managed solution brought counts as custom. A table with
//   no display name has "".
//   A failed read: { "ok": false, "error": "<message>", "code": "<SDK error code, when it has one>" } on stdout and the message on stderr.
//   An answer that is not a list of tables is a failed read too, with code TABLES_UNREADABLE: the platform answered a 2xx whose body has no `value` list — a sign-in or proxy page, `{}`, `null`. The SDK
//   reads such an answer as "no tables" (`value ?? []`), which `--exact` would report as every searched table `missing` and the planner read as "create it"; lib/maker-sdk.js holds that one answer to being
//   a list (engine/transport/collection-answers.js), so the read fails, and only `{ "value": [] }` is an empty answer.
//
// Exit codes: 0 read; 1 usage error (stderr names the flag and the usage, stdout stays empty) or a failure to read.

const { parseArgs, validateFlags, emitResult, requireDataverseOrigin } = require('./lib/dataverse-auth.js');
const { withThrowawaySdk } = require('./lib/throwaway-sdk.js');
const { nodeTransport } = require('./host/node-transport.js');
const { makeWritesBlocking } = require('./lib/output-redaction.js');
const { createNodeEngine } = require('./host/engine-node-core.js');
const { searchTerms, TABLE_TYPES, TYPE_CHOICES } = require('../engine/read/table-list.js');

const USAGE = 'Usage: node scripts/list-tables.js --env <envUrl> [--search "<term>[,<term>...]"] [--exact] [--type custom|standard|all]';

/**
 * Reads the tables through the vendored SDK: the engine's read operation table.list (engine/operations/table-list.js, its logic
 * engine/read/table-list.js) run through the engine's one pipeline — the command line's `local` profile, full diagnostics — with the
 * throwaway SDK's findTables as its port. Under 'full' a thrown error is the envelope's `cause`, the very error the SDK threw (its
 * `code` included), and it is thrown again here, inside withThrowawaySdk, so the cleanup and main see it as before.
 * @param {string} env - a Dataverse https origin
 * @param {{ terms?: string[], exact?: boolean, type?: 'custom'|'standard'|'all' }} [args] - no terms: every table; no type: all of them
 * @param {object} [httpClient] - the SDK's HttpClient; the az-token one for `env` when omitted (a test seam)
 */
async function readTables(env, args = {}, httpClient) {
  // Refused before the throwaway SDK is made, in the words this function has always thrown.
  if (args.type !== undefined && !TABLE_TYPES.includes(args.type)) throw new Error(`type must be ${TYPE_CHOICES} (got '${args.type}')`);
  return withThrowawaySdk({ env, httpClient, clientDeps: nodeTransport(env), prefix: 'list-tables-' }, async (make) => {
    const sdk = make();
    const engine = createNodeEngine({
      env: process.env,
      capabilities: ['environment'],
      environment: { findTables: (term, options) => sdk.findTables(term, options) },
    });
    // Terms given as one string have always been searched for a character at a time and echoed back as given; that stays this export's
    // answer, while the operation itself takes an array.
    const asString = typeof args.terms === 'string';
    const terms = asString ? Array.from({ length: args.terms.length }, (_, at) => args.terms[at]) : args.terms || [];
    const input = { terms, exact: Boolean(args.exact), ...(args.type !== undefined ? { type: args.type } : {}) };
    const answer = await engine.run({ op: 'table.list', input });
    if (answer.ok) return { ok: true, ...answer.result, ...(asString && 'search' in answer.result ? { search: args.terms } : {}) };
    if ('cause' in answer.error) throw answer.error.cause;
    throw Object.assign(new Error(answer.error.message), { code: answer.error.code });
  });
}

function usageError(message) {
  makeWritesBlocking(process.stdout, process.stderr);
  process.stderr.write(`✗ ${message}\n${USAGE}\n`);
  process.exit(1);
}

async function main() {
  const argv = process.argv.slice(2);
  const { positional, flags } = parseArgs(argv);
  const flagError = validateFlags(argv, { known: ['env', 'search', 'exact', 'type'], needValue: ['env', 'search', 'type'], hints: { type: TYPE_CHOICES } });
  if (flagError) usageError(flagError);
  if (positional.length) usageError(`unexpected argument '${positional[0]}'`);
  if (!flags.env) usageError('--env is required');
  // A boolean flag carries no value: `parseArgs` would take the next word for one (`--exact account` is not "exact", and swallows `account`).
  if (flags.exact !== undefined && flags.exact !== true) usageError(`--exact takes no value (got '${flags.exact}')`);
  let env;
  try {
    env = requireDataverseOrigin(flags.env);
  } catch (err) {
    usageError(err.message);
  }
  const terms = flags.search === undefined ? [] : searchTerms(flags.search);
  if (flags.search !== undefined && !terms.length) usageError(`--search '${flags.search}' names no table: give a term, or several separated by commas`);
  if (flags.exact === true && flags.search === undefined) usageError('--exact needs --search: it keeps the tables whose logical name is one of the terms');
  const type = flags.type === undefined ? undefined : String(flags.type).trim().toLowerCase();
  if (type !== undefined && !TABLE_TYPES.includes(type)) usageError(`--type must be ${TYPE_CHOICES} (got '${flags.type}')`);

  // emitResult() ends the process, so the read's outcome is settled first and emitted outside the try: an exit inside it would be caught as a failure of the read.
  let result;
  let failure;
  try {
    result = await readTables(env, { terms, exact: flags.exact === true, type });
  } catch (err) {
    failure = err;
  }
  if (failure) {
    const code = failure && typeof failure.code === 'string' ? failure.code : undefined;
    emitResult(false, { ok: false, error: String((failure && failure.message) || failure), ...(code ? { code } : {}) }, { ascii: true });
    return;
  }
  emitResult(true, result, { ascii: true });
}

module.exports = { readTables, searchTerms };

if (require.main === module) {
  main().catch((err) => {
    makeWritesBlocking(process.stdout, process.stderr);
    process.stderr.write(`Error: ${err.message}\n`);
    process.exit(1);
  });
}
