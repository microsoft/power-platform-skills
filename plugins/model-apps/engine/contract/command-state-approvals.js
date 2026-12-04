'use strict';
// The command-state approvals: the --authorize keys a build prints for a row-state change and for a table's publication, and the
// claiming of those keys back out of a command line. They are not in ./command-state-contract.js because the App Spec contract
// (./app-spec.js) requires that module to validate a spec, and these keys hash (declared-reconcile.js canonicalJson, support/sha256.js):
// kept apart, a module that only validates a spec does not carry a hash implementation it never calls.
// scripts/host/command-state-contract.js binds both for the library, reading the environment's origin through a url port it hands in.
const { requirePorts } = require('../support/required-ports.js');
const { BAR_BY_LOCATION, guidOf, validateCommandStates, normalizeCommandStates } = require('./command-state-contract.js');

// The environment's origin as an approval names it: https and the host in lower case, no path. Anything else is no origin.
// `url` is the url port (engine/ports/url.js): parse(text) -> the URL Standard's facts, or null where parsing fails. A value that is
// no text, or that the parser refuses (by null or by a throw), is no origin.
function canonicalOrigin(value, url) {
  requirePorts('canonicalOrigin', { url }, { url: ['parse'] });
  let facts;
  try { facts = url.parse(String(value)); } catch { return null; }
  return facts && facts.protocol === 'https:' ? facts.origin.toLowerCase() : null;
}

function digest(value) {
  const { canonicalJson } = require('./declared-reconcile.js');
  const { sha256Hex: sha256 } = require('../support/sha256.js');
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
 * `url` is the url port the origin is read with (canonicalOrigin).
 */
function commandStateApprovalKey(fields, url) {
  return commandStateApprovalKeyAt({ ...fields, origin: canonicalOrigin(fields.origin, url) });
}

/**
 * commandStateApprovalKey for an origin already read: `origin` is canonicalOrigin's answer (or null), hashed as it is. A run reads its
 * environment's origin once and hashes every key it decides from that answer, so the host's parser is not asked again between two writes.
 */
function commandStateApprovalKeyAt({ origin, appId, tableId, entity, location, rowId, ifMatch, desired }) {
  const hash = digest({
    contract: 'command-state-v1',
    origin,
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
 * `url` is the url port the origin is read with (canonicalOrigin).
 */
function commandTablePublishApprovalKey(fields, url) {
  return commandTablePublishApprovalKeyAt({ ...fields, origin: canonicalOrigin(fields.origin, url) });
}

/** commandTablePublishApprovalKey for an origin already read (canonicalOrigin's answer), as commandStateApprovalKeyAt. */
function commandTablePublishApprovalKeyAt({ origin, appId, tableId, entity }) {
  const hash = digest({
    contract: 'command-table-publish-v1', origin, appId: guidOf(appId), tableId: guidOf(tableId), entity: String(entity).toLowerCase(),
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
  canonicalOrigin,
  commandStateApprovalKey,
  commandStateApprovalKeyAt,
  commandTablePublishApprovalKey,
  commandTablePublishApprovalKeyAt,
  commandStateAuthorizationKeys,
  isCommandStateToken,
};
