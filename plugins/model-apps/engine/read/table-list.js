'use strict';
// The tables of an environment, optionally the ones named by a search — what `pac model list-tables [--search <terms>]` answered, read
// through one port method, `findTables(term, options)`: the vendored SDK's findTables, which reads the environment's table definitions
// once per call —
//   GET /EntityDefinitions?$select=LogicalName,SchemaName,EntitySetName,DisplayName,IsCustomEntity
// — and keeps the tables whose logical name, schema name or display name contains `term`, whatever the letter case (no term: every
// table). `options` is `{ customOnly: true }` for --type custom (the SDK's own option, the platform's IsCustomEntity flag) and
// absent otherwise. scripts/list-tables.js says what each flag means to the planner; this module is that script's logic, unchanged.

const TABLE_TYPES = ['custom', 'standard', 'all'];
const TYPE_CHOICES = 'custom, standard or all';

/**
 * The terms of a --search value: its comma-separated pieces, trimmed, with the empty ones dropped and a term given twice (in any letter case)
 * kept once, in the order first met.
 * @param {string} search
 * @returns {string[]}
 */
function searchTerms(search) {
  const seen = new Set();
  const terms = [];
  for (const piece of String(search).split(',')) {
    const term = piece.trim();
    if (term && !seen.has(term.toLowerCase())) {
      seen.add(term.toLowerCase());
      terms.push(term);
    }
  }
  return terms;
}

// What a table is to the planner: pac's four columns (logical name, display name, schema name, type), the type as the SDK's flag.
const rowOf = (table) => ({
  logicalName: table.logicalName,
  displayName: table.displayName || '',
  schemaName: table.schemaName,
  isCustom: Boolean(table.isCustom),
});

// How many reads of the table list a search for several terms has in flight at once. Each answer is a few hundred KB, and the platform limits the
// requests one user may have running at a time, so the bound is small.
const READ_CONCURRENCY = 4;

/**
 * `fn` over `items`, at most `limit` at a time, the results in the order of the items. The first failure is the failure of the whole: nothing
 * new is started after it, and a read still running is left to end on its own. Deliberately not support/map-limit.js, which waits for the
 * reads in flight before it fails: the command line has always failed at the first failed read, and the requests it sends are pinned.
 */
async function mapBounded(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && next < items.length) {
      const at = next;
      next += 1;
      try {
        results[at] = await fn(items[at]);
      } catch (err) {
        failed = true;
        throw err;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/**
 * The terms of a listing, and its type checked — the part read before any table is: scripts/list-tables.js's export runs it before it
 * makes its SDK, as it always did. The arguments are read as they always were (terms once, then type), whatever their type: a caller's
 * bag is used as given, and only the operation's declared input is typed.
 * @param {{ terms?: string[], type?: 'custom'|'standard'|'all' }} args
 * @returns {string[]} the terms, `[]` for none
 */
function tableTerms(args) {
  const terms = args.terms || [];
  if (args.type !== undefined && !TABLE_TYPES.includes(args.type)) throw new Error(`type must be ${TYPE_CHOICES} (got '${args.type}')`);
  return terms;
}

/**
 * The listing.
 * @param {{ terms?: string[], exact?: boolean, type?: 'custom'|'standard'|'all' }} args - no terms: every table; no type: all of them
 * @param {(term: string|undefined, options: object|undefined) => Promise<object[]>} findTables
 */
async function listTables(args, findTables) {
  return listTablesOf(args, tableTerms(args), findTables);
}

/** The listing for the terms `tableTerms(args)` gave. */
async function listTablesOf(args, terms, findTables) {
  const exact = Boolean(args.exact) && terms.length > 0;
  const keyOf = (table) => String(table.logicalName).toLowerCase();
  // `custom` is the SDK's option; the other kind it has no option for.
  const find = async (term) => {
    const answer = await findTables(term, args.type === 'custom' ? { customOnly: true } : undefined);
    return args.type === 'standard' ? answer.filter((table) => !table.isCustom) : answer;
  };
  const found = new Map();
  const add = (table) => { if (!found.has(keyOf(table))) found.set(keyOf(table), rowOf(table)); };
  if (exact) {
    // One read of every table, then the tables whose logical name IS a term. A logical name is unique whatever its letter case, so a term
    // names at most one table, and the terms' order is the answer's.
    const every = new Map();
    for (const table of await find(undefined)) if (!every.has(keyOf(table))) every.set(keyOf(table), table);
    for (const term of terms) if (every.has(term.toLowerCase())) add(every.get(term.toLowerCase()));
  } else {
    // One read per term, a few at a time (each is a read of the environment's whole table list, which the SDK does not cache) — or one read, for
    // every table. The answers are joined in the order of the terms, whichever read finishes first.
    const answers = await mapBounded(terms.length ? terms : [undefined], READ_CONCURRENCY, find);
    for (const answer of answers) for (const table of answer) add(table);
  }
  const tables = [...found.values()];
  // The command line prints this after its own `ok: true`, in this key order.
  return {
    ...(terms.length ? { search: terms } : {}),
    ...(exact ? { exact: true } : {}),
    ...(args.type ? { type: args.type } : {}),
    count: tables.length,
    tables,
    ...(exact ? { missing: terms.filter((term) => !tables.some((table) => table.logicalName.toLowerCase() === term.toLowerCase())) } : {}),
  };
}

module.exports = { listTables, listTablesOf, tableTerms, searchTerms, TABLE_TYPES, TYPE_CHOICES };
