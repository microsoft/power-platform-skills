'use strict';
// The fixed vocabulary of a modern command button's row state: which command bars a row can sit on, what a row id and a row version look like,
// and why a row is or is not a candidate for a row-state edit. Pure: no request, no file, no clock.
//
// A modern command is an `appaction` row. Its `location` is a choice whose public values are
//   0 Form, 1 Main Grid, 2 Sub Grid, 3 Associated Grid, 4 Quick Form, 5 Global Header, 6 Dashboard
// (https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/appaction). The App Spec names the first three the way
// `commands[].location` already does — MainTab, HomeTab, ContextualTab — and no other: a row on another bar is shown by its number and is
// never mapped onto a supported one.

// What a spec declares and how the build normalizes and diffs it is the engine's pure half, re-exported below unchanged, and so are the
// columns a row is read with, the checked words said of a service answer (serviceAnswerText, withCheckedDisplay, checkedDisplay), and the
// vocabulary above (bars, row versions, reasons and their codes, row ids, CommandStateError), which the table provisioning, publication
// and the command-state transport take from the engine directly; this module adds only the approval keys, whose origin is read with
// Node's URL parser.
const {
  LOCATION_BY_BAR, canonicalRowId, COMMAND_STATES_MIN_VERSION, own, authoredRowId, validateCommandStates,
  WIRE_FLAG, SPEC_FLAG, usesCommandStates, normalizeCommandState, normalizeCommandStates, wireDesired, diffCommandFlags,
  ROW_SELECT, SERVICE_FIELDS, SERVICE_PROBLEMS, serviceAnswerText, withCheckedDisplay, checkedDisplay,
  BAR_BY_LOCATION, UNSUPPORTED_BAR, ROW_VERSION, REASONS, CODE_BY_REASON, codeForReasons, guidOf, CommandStateError,
} = require('../../engine/contract/command-state-contract.js');

// The environment's origin as an approval names it: https and the host in lower case, no path. Anything else is no origin.
function canonicalOrigin(value) {
  let url;
  try { url = new URL(String(value)); } catch { return null; }
  return url.protocol === 'https:' ? url.origin.toLowerCase() : null;
}

function digest(value) {
  const { canonicalJson } = require('../../engine/contract/declared-reconcile.js');
  const { sha256Hex: sha256 } = require('../../engine/support/sha256.js');
  return sha256(canonicalJson(value));
}

const ROW_TOKEN_PREFIX = 'overwrite:command-state:';
const TABLE_TOKEN_PREFIX = 'publish:command-state-table:';

/**
 * The approval for one row-state change: one observed version of one row under one intent.
 *   overwrite:command-state:<entity>/<bar>/<rowId>/<sha256>
 * The digest is the SHA-256 of the canonical JSON of
 *   { contract: "command-state-v1", origin, appId, tableId, entity, location: 0|1|2, scope: "table", rowId, ifMatch, desired }
 * so a new version of the row, another environment, app or table incarnation, or another intent each needs a new approval.
 */
function commandStateApprovalKey({ origin, appId, tableId, entity, location, rowId, ifMatch, desired }) {
  const hash = digest({
    contract: 'command-state-v1',
    origin: canonicalOrigin(origin),
    appId: guidOf(appId),
    tableId: guidOf(tableId),
    entity: String(entity).toLowerCase(),
    location,
    scope: 'table',
    rowId: guidOf(rowId),
    ifMatch,
    desired: { ...desired },
  });
  return `${ROW_TOKEN_PREFIX}${String(entity).toLowerCase()}/${BAR_BY_LOCATION[location]}/${guidOf(rowId)}/${hash}`;
}

/**
 * The approval to publish a table's saved customizations — ALL of them, not one row:
 *   publish:command-state-table:<entity>/<sha256 of { contract: "command-table-publish-v1", origin, appId, tableId, entity }>
 */
function commandTablePublishApprovalKey({ origin, appId, tableId, entity }) {
  const hash = digest({
    contract: 'command-table-publish-v1', origin: canonicalOrigin(origin), appId: guidOf(appId), tableId: guidOf(tableId), entity: String(entity).toLowerCase(),
  });
  return `${TABLE_TOKEN_PREFIX}${String(entity).toLowerCase()}/${hash}`;
}

const ROW_TOKEN = /^overwrite:command-state:([a-z][a-z0-9_]*)\/(MainTab|HomeTab|ContextualTab)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/([0-9a-f]{64})$/;
const TABLE_TOKEN = /^publish:command-state-table:([a-z][a-z0-9_]*)\/([0-9a-f]{64})$/;

/** True for a `--authorize` value this feature claims: the two families above, spelled any way, so a malformed one is refused rather than read as a view's. */
const isCommandStateToken = (token) => typeof token === 'string'
  && (token.toLowerCase().startsWith(ROW_TOKEN_PREFIX) || token.toLowerCase().startsWith(TABLE_TOKEN_PREFIX));

/**
 * Claims this feature's `--authorize` values out of `raw` and checks each one's grammar against the spec's declarations. Exact tokens only:
 * no wildcard, no blanket approval, no token that names no declared row or table.
 * @returns {{ rows: Set<string>, tables: Set<string>, rest: string[], problems: string[] }}
 */
function commandStateAuthorizationKeys(raw, spec) {
  const rows = new Set();
  const tables = new Set();
  const rest = [];
  const problems = [];
  const states = (validateCommandStates(spec).errors.length ? [] : normalizeCommandStates(spec));
  const declaredRows = new Set(states.map((s) => `${s.entity}/${s.bar}/${s.rowId}`));
  const declaredTables = new Set(states.map((s) => s.entity));
  for (const token of raw) {
    if (!isCommandStateToken(token)) { rest.push(token); continue; }
    const row = ROW_TOKEN.exec(token);
    const table = row ? null : TABLE_TOKEN.exec(token);
    if (row) {
      if (!declaredRows.has(`${row[1]}/${row[2]}/${row[3]}`)) problems.push(`'${token}' names a command row that no commandStates entry declares`);
      else rows.add(token);
    } else if (table) {
      if (!declaredTables.has(table[1])) problems.push(`'${token}' names a table that no commandStates entry declares`);
      else tables.add(token);
    } else {
      problems.push(`'${token}' is not overwrite:command-state:<table>/<bar>/<row id>/<64 hex> or publish:command-state-table:<table>/<64 hex>, exactly as the build prints it`);
    }
  }
  return { rows, tables, rest, problems };
}

module.exports = {
  LOCATION_BY_BAR, BAR_BY_LOCATION, UNSUPPORTED_BAR, ROW_VERSION, ROW_SELECT, REASONS, CODE_BY_REASON,
  codeForReasons, canonicalRowId, guidOf, CommandStateError, serviceAnswerText, SERVICE_PROBLEMS, SERVICE_FIELDS, withCheckedDisplay, checkedDisplay,
  COMMAND_STATES_MIN_VERSION, WIRE_FLAG, SPEC_FLAG,
  usesCommandStates, validateCommandStates, normalizeCommandState, normalizeCommandStates, wireDesired, diffCommandFlags, canonicalOrigin,
  commandStateApprovalKey, commandTablePublishApprovalKey, commandStateAuthorizationKeys, isCommandStateToken,
};
