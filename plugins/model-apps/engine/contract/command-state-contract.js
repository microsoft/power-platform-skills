'use strict';
// The command-state contract: what a spec declares and how the build normalizes and diffs it, the platform's answers (row versions,
// the reasons a row is no candidate, the checked wording of a service answer) and the approval keys. scripts/host/command-state-contract.js
// binds it for the library, with the approval keys (./command-state-approvals.js) beside it.
// app-spec.js requires this module, so its exports are read when a command state is checked, not while the two load.
const appSpec = () => require('./app-spec.js');

// The App Spec's name of a bar -> the row's `location` value, and back.
const LOCATION_BY_BAR = Object.freeze({ MainTab: 0, HomeTab: 1, ContextualTab: 2 });
// The bars a listing may be held to, by the App Spec's names. Here, with the data, so that app.commandStates' descriptor (its input and
// result schemas name them) reads them without evaluating the listing (features/commands/command-list.js passes this on).
const BARS = Object.freeze(Object.keys(LOCATION_BY_BAR));

// A row id as the App Spec and the listing write it: lower case, hyphenated, no braces, not all zeros.
const ZERO_GUID = '00000000-0000-0000-0000-000000000000';

// A row id in the one spelling this feature uses, or null when the text is not one: braces are not taken off here, because the App Spec
// writes ids without them and a listing prints them without them; the platform's answers are normalised with `guidOf`.
function canonicalRowId(text) {
  if (typeof text !== 'string' || text !== text.toLowerCase() || !appSpec().FORM_GUID_RE.test(text) || text === ZERO_GUID) return null;
  return text;
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The App Spec's `commandStates[]`: the hidden / disabled state of an EXISTING table-scoped modern command, named by its row id.
//   { "entity": "contoso_order", "location": "MainTab", "scope": "table", "rowId": "11111111-1111-4111-8111-111111111111", "hidden": true }
// The first four keys are required, and at least one of `hidden` / `disabled`. A flag left out keeps what the row stores; `false` is an
// instruction. `disabled` is the row's `isdisabled` column.

const COMMAND_STATES_MIN_VERSION = '2.24.0';
const SPEC_INVALID = 'command-state-spec-invalid';
const APP_SCOPE_UNVERIFIED = 'command-state-app-scope-unverified';
const ENTRY_KEYS = Object.freeze(['entity', 'location', 'scope', 'rowId', 'hidden', 'disabled']);
// Keys an author may reach for from `commands[]` or the row itself. Each is an unknown field here; `isdisabled` names its spelling.
const FIELD_HINTS = Object.freeze({ isdisabled: 'use disabled' });

const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const show = (value) => {
  try { return JSON.stringify(value); } catch { return String(value); }
};

// A row id an author wrote, in the one spelling this feature uses: hex in either case is taken and lower-cased; braces, whitespace and the
// all-zero id are not.
const authoredRowId = (value) => (typeof value === 'string' ? canonicalRowId(value.toLowerCase()) : null);

/**
 * Offline checks of `spec.commandStates`. Absent: nothing to check. Every finding is one line that starts with its stable code and names the
 * entry and the reason:
 *   command-state-spec-invalid: commandStates[1].location (location-invalid): ...
 *   command-state-app-scope-unverified: commandStates[0].scope: ...
 * @returns {{ errors: string[], findings: { code: string, subreason: string|null, path: string, message: string }[] }}
 */
function validateCommandStates(spec) {
  const findings = [];
  const add = (code, subreason, path, message) => findings.push({ code, subreason, path, message });
  const invalid = (subreason, path, message) => add(SPEC_INVALID, subreason, path, message);
  const out = () => ({
    findings,
    errors: findings.map((f) => `${f.code}: ${f.path}${f.subreason ? ` (${f.subreason})` : ''}: ${f.message}`),
  });
  if (!spec || typeof spec !== 'object' || !own(spec, 'commandStates') || spec.commandStates === undefined) return out();
  const states = spec.commandStates;
  if (!Array.isArray(states)) {
    invalid('array-required', 'commandStates', `must be an array of command states (or left out); got ${show(states)}`);
    return out();
  }
  if (!states.length) return out();
  // The App Spec's declared tables by logical name (the schema name in lower case), the way commands[] and the build name them.
  const declared = new Set();
  for (const e of Array.isArray(spec.entities) ? spec.entities : []) {
    if (e && typeof e.schemaName === 'string' && e.schemaName.trim()) declared.add(e.schemaName.toLowerCase());
  }
  const seen = new Map();
  states.forEach((entry, i) => {
    const at = `commandStates[${i}]`;
    if (!isRecord(entry)) {
      invalid('object-required', at, `must be an object; got ${Array.isArray(entry) ? 'an array' : show(entry)}`);
      return;
    }
    for (const key of Object.keys(entry)) {
      if (ENTRY_KEYS.includes(key)) continue;
      const hint = FIELD_HINTS[key] ? ` (${FIELD_HINTS[key]})` : '';
      invalid('unknown-field', `${at}.${key}`, `is not a command-state field${hint}; a command state takes only ${ENTRY_KEYS.join(', ')}. `
        + 'It changes the hidden or disabled state of an existing button and nothing else about it');
    }
    if (typeof entry.entity !== 'string' || !declared.has(entry.entity.toLowerCase())) {
      invalid('entity-undeclared', `${at}.entity`, `must name a table declared in entities[]; got ${show(entry.entity)}`);
    }
    if (typeof entry.location !== 'string' || !own(LOCATION_BY_BAR, entry.location)) {
      invalid('location-invalid', `${at}.location`, `must be exactly MainTab, HomeTab or ContextualTab; got ${show(entry.location)}`);
    }
    if (entry.scope === 'app') {
      add(APP_SCOPE_UNVERIFIED, null, `${at}.scope`, 'app-scoped command rows are not supported in this version; only scope "table" is');
    } else if (entry.scope !== 'table') {
      invalid('scope-invalid', `${at}.scope`, `must be exactly "table"; got ${show(entry.scope)}`);
    }
    const rowId = authoredRowId(entry.rowId);
    if (!rowId) {
      invalid('row-id-invalid', `${at}.rowId`, `must be a row id like 11111111-1111-4111-8111-111111111111 (no braces, not all zeros); got ${show(entry.rowId)}. `
        + 'List the app\'s buttons with list-command-states.js to find it');
    } else if (seen.has(rowId)) {
      invalid('row-id-duplicate', `${at}.rowId`, `names the same row as commandStates[${seen.get(rowId)}]; give each row one entry with all its flags`);
    } else {
      seen.set(rowId, i);
    }
    for (const flag of ['hidden', 'disabled']) {
      if (own(entry, flag) && typeof entry[flag] !== 'boolean') invalid('boolean-required', `${at}.${flag}`, `must be true or false; got ${show(entry[flag])}`);
    }
    if (!own(entry, 'hidden') && !own(entry, 'disabled')) invalid('flags-required', at, 'must set hidden, disabled or both');
  });
  if (!spec.app || typeof spec.app.uniqueName !== 'string' || !spec.app.uniqueName.trim()) {
    invalid('app-unique-name-required', 'app.uniqueName', 'commandStates needs the app\'s unique name, which is how the build finds the app the buttons are checked against');
  }
  const { isPluginVersion, compareVersions } = appSpec();
  const floor = spec.minimumPluginVersion;
  if (!isPluginVersion(floor) || compareVersions(floor, COMMAND_STATES_MIN_VERSION) < 0) {
    invalid('version-floor-required', 'minimumPluginVersion', `must be '${COMMAND_STATES_MIN_VERSION}' or newer when commandStates is used, so an older plugin refuses the spec rather than ignoring it`);
  }
  return out();
}

// The App Spec's flag name -> the row's column.
const WIRE_FLAG = Object.freeze({ hidden: 'hidden', disabled: 'isdisabled' });
const SPEC_FLAG = Object.freeze({ hidden: 'hidden', isdisabled: 'disabled' });

/** True when the spec declares at least one command state. Absent and `[]` are the feature switched off. */
function usesCommandStates(spec) {
  return !!spec && typeof spec === 'object' && Array.isArray(spec.commandStates) && spec.commandStates.length > 0;
}

/**
 * One valid entry in the form the build uses. Call only on a spec validateCommandStates found nothing wrong with.
 * @returns {{ entity: string, bar: string, location: number, scope: 'table', rowId: string, desired: { hidden?: boolean, isdisabled?: boolean } }}
 */
function normalizeCommandState(entry) {
  return {
    entity: entry.entity.toLowerCase(),
    bar: entry.location,
    location: LOCATION_BY_BAR[entry.location],
    scope: 'table',
    rowId: authoredRowId(entry.rowId),
    desired: wireDesired(entry),
  };
}

/** Every entry, normalized, in the spec's order; [] when the feature is off. */
function normalizeCommandStates(spec) {
  return usesCommandStates(spec) ? spec.commandStates.map(normalizeCommandState) : [];
}

/** The flags an entry sets, by the row's column name: { hidden?: boolean, isdisabled?: boolean }. A flag left out is not in it. */
function wireDesired(entry) {
  const desired = {};
  for (const flag of ['hidden', 'disabled']) if (own(entry, flag) && typeof entry[flag] === 'boolean') desired[WIRE_FLAG[flag]] = entry[flag];
  return desired;
}

/**
 * The PATCH body: only the declared flags whose stored value differs, by column name. `false` is kept: it is an instruction.
 * @param {{ hidden?: boolean, isdisabled?: boolean }} desired
 * @param {{ hidden: boolean, isdisabled: boolean }} stored
 */
function diffCommandFlags(desired, stored) {
  const delta = {};
  for (const key of ['hidden', 'isdisabled']) if (own(desired, key) && desired[key] !== stored[key]) delta[key] = desired[key];
  return delta;
}

const BAR_BY_LOCATION = Object.freeze({ 0: 'MainTab', 1: 'HomeTab', 2: 'ContextualTab' });
const UNSUPPORTED_BAR = 'unsupported';

// A row's version is the weak entity tag the platform sends with the row, e.g.
//   "@odata.etag": "W/\"4893215\""
// It is used exactly as it came; a version is never built from `versionnumber`, compared as a number or replaced by "*".
// See https://learn.microsoft.com/power-apps/developer/data-platform/webapi/perform-conditional-operations-using-web-api
const ROW_VERSION = /^W\/"\d+"$/;

// The columns a row is read with. Every one of them must be in the answer: a column the platform left out is not a null, and a null is not a false.
const ROW_SELECT = Object.freeze([
  'appactionid', 'name', 'uniquename', 'buttonlabeltext', 'context', 'contextvalue', '_contextentity_value', '_appmoduleid_value', 'location',
  'type', 'origin', 'statecode', 'statuscode', 'ismanaged', 'iscustomizable', '_parentappactionid_value', 'hidden', 'isdisabled', 'visibilitytype',
  'visibilityformulacomponentlibrary', '_visibilityformulacomponentlibraryid_value', 'visibilityformulacomponentname', 'visibilityformulafunctionname',
  'onclickeventtype',
]);

// Why a row is not a candidate, one word each, in the order a listing shows them. A row that is a candidate has none.
//   shape-unreadable    a selected column is missing, or holds a value of the wrong kind (a number as text, a null where a number belongs)
//   id-mismatch         the answer is another row than the one asked for
//   context-not-table   the command is not bound to a table (`context` is not 1, Entity)
//   context-mismatch    its table (by logical name or by the table's metadata id) is not the one asked for
//   table-not-in-app    the table is not a component of the app
//   location-unsupported  the bar is none of MainTab, HomeTab, ContextualTab
//   location-mismatch   the bar is another one than the declared one
//   app-scoped          the row is scoped to an app (this one or another), not to its table: only table-scoped rows are edited in this version
//   not-standard-button  a drop-down, split button or group, not a plain button (`type` 0)
//   nested              the button sits inside another (it has a parent)
//   not-default-origin  migrated from the classic ribbon (`origin` is not 0, Default)
//   inactive            the row is deactivated
//   managed             the row came with a managed solution
//   not-customizable    the row is marked not customizable
//   flags-unreadable    `hidden` or `isdisabled` is not a true or a false
//   visibility-formula  the button's visibility is a Power Fx formula or classic rules (`visibilitytype` other than null or 0, or a formula field set)
//   formula-action      its on-click is a Power Fx formula
//   version-unavailable  no usable row version: optimistic concurrency is off for the table of commands, or the row came without its version
const REASONS = Object.freeze([
  'shape-unreadable', 'id-mismatch', 'context-not-table', 'context-mismatch', 'table-not-in-app', 'location-unsupported', 'location-mismatch',
  'app-scoped', 'not-standard-button', 'nested', 'not-default-origin', 'inactive', 'managed', 'not-customizable',
  'flags-unreadable', 'visibility-formula', 'formula-action', 'version-unavailable',
]);

// The refusal a reason stands for, when a row-state edit meets it: the first reason that applies decides.
const CODE_BY_REASON = Object.freeze({
  'shape-unreadable': 'command-state-row-unreadable',
  'flags-unreadable': 'command-state-row-unreadable',
  'id-mismatch': 'command-state-target-mismatch',
  'context-not-table': 'command-state-target-mismatch',
  'context-mismatch': 'command-state-target-mismatch',
  'location-mismatch': 'command-state-target-mismatch',
  'location-unsupported': 'command-state-target-mismatch',
  'app-scoped': 'command-state-app-scope-unverified',
  'table-not-in-app': 'command-state-context-unverified',
  'not-standard-button': 'command-state-target-unsupported',
  nested: 'command-state-target-unsupported',
  'not-default-origin': 'command-state-target-unsupported',
  inactive: 'command-state-target-unsupported',
  managed: 'command-state-target-unsupported',
  'not-customizable': 'command-state-target-unsupported',
  'visibility-formula': 'command-state-target-unsupported',
  'formula-action': 'command-state-target-unsupported',
  'version-unavailable': 'command-state-version-unavailable',
});
// Unreadable outranks mismatch, mismatch outranks unsupported: a row that cannot be read cannot be said to be the wrong one. An app-scoped row is
// refused for its scope before anything else is said about it: app scope is not supported in this version, whichever app the row belongs to.
const CODE_ORDER = ['command-state-row-unreadable', 'command-state-context-unverified', 'command-state-app-scope-unverified', 'command-state-target-mismatch', 'command-state-target-unsupported', 'command-state-version-unavailable'];

function codeForReasons(reasons) {
  const codes = new Set((reasons || []).map((reason) => CODE_BY_REASON[reason]).filter(Boolean));
  return CODE_ORDER.find((code) => codes.has(code)) || null;
}

// A GUID the platform answered, in lower case without braces, or null when the value is no GUID.
//   "_appmoduleid_value": "{5F0D3A2B-...}"  or  "5f0d3a2b-..."  or  null
function guidOf(value) {
  if (typeof value !== 'string') return null;
  const key = value.replace(/^\{|\}$/g, '').toLowerCase();
  return appSpec().FORM_GUID_RE.test(key) ? key : null;
}

class CommandStateError extends Error {
  constructor(code, message, detail) {
    super(message);
    this.name = 'CommandStateError';
    this.code = code;
    if (detail !== undefined) this.detail = detail;
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The one way this feature says what was wrong with an answer of the service: a failed read, a refused write, an answer it could not use.
// The design of row-state edits does not let ETags, digests, handlers or raw responses into a halt, a journal or a verify detail, and the
// service's free text can carry any of them. A refusal is answered as, e.g.
//   HTTP 403  { "error": { "code": "0x80040220", "message": "Principal user (Id=...) is missing prvReadAppAction privilege ..." } }
// and a malformed answer can hold anything in any field (a row id that is no GUID, a next-page link to anywhere). So the text below is built
// only from values that are checked here, each dropped when it is not of its shape, and fixed words:
//   status         an HTTP status, an integer
//   dataverseCode  `0x` and 8 hex digits, said in lower case: https://learn.microsoft.com/power-apps/developer/data-platform/reference/web-service-error-codes
//   systemCode     a system error code of a read with no answer at all (ECONNRESET), upper case letters, digits and `_`
//   field          the NAME of a field the answer got wrong, one of SERVICE_FIELDS - never its value
//   problem        one of SERVICE_PROBLEMS
// Every CommandStateError that says something about an answer is worded here; every other one is fixed text and values the feature checked
// itself (a row id, a table name, a bar), so a CommandStateError's message is safe to journal. tests/command-state-taint.test.js plants a
// marker in every service string a build, a listing and a verify read, and proves it reaches none of them.
const DATAVERSE_CODE = /^0x[0-9a-f]{8}$/i;
const SYSTEM_CODE = /^[A-Z][A-Z0-9_]{2,63}$/;
const SERVICE_FIELDS = new Set([
  ...ROW_SELECT, '@odata.etag', '@odata.nextLink', 'value', 'appmoduleid', 'appmoduleidunique', 'componentstate', 'objectid', 'componenttype',
  'MetadataId', 'EntitySetName', 'LogicalName', 'IsOptimisticConcurrencyEnabled',
]);
const RUN_AGAIN = 'run it again, and if it persists check the environment\'s answer for this read';
const SERVICE_PROBLEMS = Object.freeze({
  // A read that was answered with an error status, or not answered: said by the facts alone (see serviceAnswerText).
  failed: null,
  'write-refused': null,
  // A table publication (PublishXml) that was refused or not answered: said by the facts alone, like a refused write.
  'publish-refused': null,
  'not-a-list': `the answer is not a list of rows; ${RUN_AGAIN}`,
  'not-a-record': `the answer holds something that is not a record; ${RUN_AGAIN}`,
  'repeated-link': `the answer repeated a next-page link; ${RUN_AGAIN}`,
  'malformed-link': `the answer's next-page link is not a link; ${RUN_AGAIN}`,
  'link-outside': 'the next-page link pointed outside the expected API and was not followed',
  'malformed-field': `the answer holds an unreadable value; ${RUN_AGAIN}`,
  unplaceable: `the answer holds a row that cannot be placed; ${RUN_AGAIN}`,
  'layer-ambiguous': `the answer does not name exactly one current layer of the app; ${RUN_AGAIN}`,
  unexpected: `the answer could not be read; ${RUN_AGAIN}`,
});

/**
 * @param {{ problem?: string, status?: number, dataverseCode?: string, systemCode?: string, field?: string|string[] }} facts
 * @returns {string} e.g. "HTTP 403, Dataverse error 0x80040220; check that the signed-in account can read it, and look the error code up"
 *   or "no usable answer (ECONNRESET); check the connection and run it again"
 *   or "the answer holds an unreadable value (objectid); run it again, ..."
 *   or, for 'publish-refused', "PublishXml answered HTTP 503, Dataverse error 0x80040220" (the warning around it says the remedy)
 */
function serviceAnswerText({ problem = 'failed', status, dataverseCode, systemCode, field } = {}) {
  const facts = [];
  if (Number.isInteger(status)) facts.push(`HTTP ${status}`);
  if (typeof dataverseCode === 'string' && DATAVERSE_CODE.test(dataverseCode)) facts.push(`Dataverse error ${dataverseCode.toLowerCase()}`);
  const said = facts.join(', ');
  if (problem === 'write-refused') return said ? `the platform refused the write (${said})` : 'the platform refused the write';
  const system = typeof systemCode === 'string' && SYSTEM_CODE.test(systemCode) ? ` (${systemCode})` : '';
  if (problem === 'publish-refused') return said ? `PublishXml answered ${said}` : `PublishXml got no usable answer${system}`;
  if (!Object.prototype.hasOwnProperty.call(SERVICE_PROBLEMS, problem)) problem = 'unexpected';
  if (problem === 'failed') {
    if (said) return `${said}; check that the signed-in account can read it, and look the error code up`;
    return `no usable answer${system}; check the connection and run it again`;
  }
  const fields = (Array.isArray(field) ? field : [field]).filter((name) => typeof name === 'string' && SERVICE_FIELDS.has(name));
  const [what, remedy] = SERVICE_PROBLEMS[problem].split('; ');
  return `${what}${fields.length ? ` (${fields.join(', ')})` : ''}${remedy ? `; ${remedy}` : ''}`;
}

// What a halt says about an error a build with commandStates caught at a table publication (sdk-build.js createTablePublication) and
// threw on unchanged. The error stays the one thrown - its message, code, cause and status are what decide a retry (retry-policy.js
// judgeFailure reads its words), so none of them is rewritten - and this mark beside it is what the runner that turns it into a halt
// (entity-provision.js makeRunner) says instead: the checked text (serviceAnswerText) and a code that is the error's own only when it has a
// system code's shape (an SDK's CONNECTION_ERROR, ARTIFACT_NOT_FOUND), else the runner's own `sdk-error`. An error carries no mark in a
// build without commandStates, so there the halt is the one 2.23.0 made. Non-enumerable, so nothing that copies or serialises the error
// carries it; an error that cannot take it (frozen, or not an object) keeps its own words.
const CHECKED_DISPLAY = Symbol.for('model-apps.command-state.checked-display');
function withCheckedDisplay(error, text) {
  if (!error || typeof error !== 'object') return error;
  const code = typeof error.code === 'string' && SYSTEM_CODE.test(error.code) ? error.code : 'sdk-error';
  try { Object.defineProperty(error, CHECKED_DISPLAY, { value: { text: String(text), code }, enumerable: false, configurable: true }); } catch { /* keeps its own words */ }
  return error;
}
/** @returns {{ text: string, code: string }} what a halt says of `error`: its checked mark, else its own message and code. */
function checkedDisplay(error) {
  const mark = error && typeof error === 'object' ? error[CHECKED_DISPLAY] : undefined;
  if (mark) return mark;
  return { text: String((error && error.message) || error), code: (error && error.code) || 'sdk-error' };
}

const CODES = Object.freeze({
  transport: 'command-state-transport-unavailable',
  publishRequired: 'command-state-publish-required',
  phaseUnsupported: 'command-state-phase-unsupported',
  keyedUnsupported: 'command-state-keyed-unsupported',
  legacyCreateConflict: 'command-state-legacy-create-conflict',
  approvalRequired: 'command-state-approval-required',
  approvalStale: 'command-state-approval-stale',
  publicationApprovalRequired: 'command-state-publication-approval-required',
  rowNotFound: 'command-state-row-not-found',
  rowUnreadable: 'command-state-row-unreadable',
  versionUnavailable: 'command-state-version-unavailable',
  versionConflict: 'command-state-version-conflict',
  updateRejected: 'command-state-update-rejected',
  writeUnknown: 'command-state-write-unknown',
  notConfirmed: 'command-state-not-confirmed',
  publishUnconfirmed: 'command-state-publish-unconfirmed',
});

// What to do next, one fixed sentence per code: never a service's own words, which can quote a record value.
const REMEDY = Object.freeze({
  [CODES.transport]: 'this build has no way to read and write command rows; run it through build-model-app.js',
  [CODES.publishRequired]: 'run the build with --publish: a command state is applied only by a build that also publishes its table',
  [CODES.phaseUnsupported]: 'run a full build (or exactly --stage data, which leaves command states alone)',
  [CODES.keyedUnsupported]: 'a build cannot use commandStates together with keyed commands[] (key) yet: remove one of them',
  [CODES.legacyCreateConflict]: 'commands[] would create a new command bar on a table whose existing button commandStates edits: create the button in one build, then add its state in a later one',
  [CODES.approvalRequired]: 'review each change above and run the build again with every --authorize it printed',
  [CODES.approvalStale]: 'the row changed after it was approved: run a dry run to see what it holds now, and approve the new token',
  [CODES.publicationApprovalRequired]: 'run the build again with every --authorize publish:command-state-table:... it printed; it publishes ALL saved customizations on that table',
  [CODES.rowNotFound]: 'no such row in this environment: list the app\'s buttons with list-command-states.js and correct rowId (a row is never created)',
  [CODES.rowUnreadable]: 'the row could not be read, so nothing about it is assumed: check access and the environment, then run the build again',
  [CODES.versionUnavailable]: 'the row has no usable version to make a conditional write against, so it is not written',
  [CODES.versionConflict]: 'someone changed the row after it was read; nothing was overwritten. Run a dry run, review the row and approve its new token',
  [CODES.updateRejected]: 'the platform refused the write; nothing was changed by it. Check access to the row, then run the build again',
  [CODES.writeUnknown]: 'the write may still complete; nothing was sent again. Read the row (list-command-states.js) before running the build again',
  [CODES.notConfirmed]: 'the declared flags are not confirmed on the row. Read the row (list-command-states.js) before running the build again',
  [CODES.publishUnconfirmed]: 'run the build again with publishing',
  'command-state-context-unverified': 'the app or its tables could not be confirmed: check app.uniqueName and that each table is in the app',
  'command-state-target-mismatch': 'the row is not the declared table\'s button on the declared bar: list the app\'s buttons and correct the entry',
  'command-state-target-unsupported': 'this kind of button is not edited in this version (only active, unmanaged, top-level plain buttons with no visibility formula are)',
  'command-state-app-scope-unverified': 'app-scoped command rows are not edited in this version; only table-scoped rows are',
  'command-state-spec-invalid': 'correct the commandStates entries named above (or leave commandStates out)',
});

const sameSet = (a, b) => Array.isArray(a) && a.length === b.length && a.every((x, i) => x === b[i]);

function fail(code, message, detail) {
  return new CommandStateError(code, `${message} \u2014 ${REMEDY[code] || 'see the message above'}`, detail);
}

/**
 * The exact --authorize tokens an approval halt asks for, kept OFF the error's message: a halt's message reaches the generic build journal
 * (build-log.jsonl, build-status.json), where an exact approval token or row digest must not be stored. They ride on the error as a
 * non-enumerable `approvalDisplay` (so no serialization carries them either), which build-model-app.js prints to the maker with the halt, on
 * the console only; a direct caller reads it there. A dry run prints the same tokens.
 */
function withApprovalDisplay(error, text) {
  try {
    Object.defineProperty(error, 'approvalDisplay', { value: text, enumerable: false, configurable: true, writable: true });
  } catch { /* a frozen error keeps its message; a dry run still prints every token */ }
  return error;
}

// What a build does with the spec's command states, and the halts it stops with for them, made over the phases and stages
// (engine/support/stages.js) and `halts()`, which answers { BuildHalt, RETRY } and is called only when a halt is made.
// features/commands/command-state-run.js makes them for a build; the command line's offline plan makes them without the rows' reader.
function commandStateRulesOver({ PHASES, STAGES, halts }) {
  /**
   * How a build treats the spec's command states:
   *   off          the feature is not used (absent or []): nothing below runs, nothing is read
   *   plan         a dry run: read-only planning when the commands phase is selected
   *   data-stage   exactly --stage data: command states are not applied, needs no approval, reads nothing
   *   apply        a full build with --publish
   * or an error: { code, message } for any other apply - refused before the build writes anything.
   */
  function commandStateMode(spec, { apply = false, publish = false, phases = PHASES, changedOnlyFast = false } = {}) {
    if (!usesCommandStates(spec)) return { mode: 'off' };
    if (!apply) return { mode: 'plan' };
    if (!changedOnlyFast && sameSet(phases, STAGES.data)) return { mode: 'data-stage' };
    if (changedOnlyFast || !sameSet(phases, PHASES)) {
      return { mode: 'error', code: CODES.phaseUnsupported, message: `commandStates: a partial apply (${(phases || []).join(',')}) cannot apply command states. ${REMEDY[CODES.phaseUnsupported]}` };
    }
    if (!publish) return { mode: 'error', code: CODES.publishRequired, message: `commandStates: ${REMEDY[CODES.publishRequired]}.` };
    const keyed = (c) => !!(c && (c.key !== undefined || (Array.isArray(c.children) && c.children.some(keyed))));
    if ((Array.isArray(spec.commands) ? spec.commands : []).some(keyed)) {
      return { mode: 'error', code: CODES.keyedUnsupported, message: `commandStates: ${REMEDY[CODES.keyedUnsupported]}.` };
    }
    return { mode: 'apply' };
  }

  /**
   * The build halt for a command-state refusal or unknown outcome: never retried automatically (host/retry-policy.js RETRY.NEVER), with its code
   * and the CommandStateError as its cause. Any other error is returned as it is.
   */
  function commandStateHalt(error, phase) {
    if (!(error instanceof CommandStateError)) return error;
    // Loaded only when a halt is made, so a dry run or a run that succeeds never loads them (the transport's halt and retry policy, which
    // host/entity-provision.js and host/retry-policy.js re-export as these very values).
    const { BuildHalt, RETRY } = halts();
    const halt = new BuildHalt(`${error.code}: ${error.message}`, { phase, code: error.code, recoverable: false, retry: RETRY.NEVER, cause: error });
    if (error.approvalDisplay) withApprovalDisplay(halt, error.approvalDisplay);
    return halt;
  }

  /**
   * The offline check of the spec's commandStates (host/command-state-contract.js validateCommandStates), as the build halt the engine throws
   * before it does anything else, or null when the declaration is absent, empty or valid. The engine runs it itself because a direct caller
   * (or the CLI with a structural profile, where these findings are only warnings) never passed through the App Spec validator: a supplied
   * value that is not valid (null, an object, an entry with a commands[] field or app scope) is refused, never treated as absent. Any
   * malformed entry makes it command-state-spec-invalid; app scope alone is command-state-app-scope-unverified.
   */
  function commandStateSpecHalt(spec) {
    const { findings, errors } = validateCommandStates(spec);
    if (!findings.length) return null;
    const code = findings.some((f) => f.code === 'command-state-spec-invalid') ? 'command-state-spec-invalid' : 'command-state-app-scope-unverified';
    return commandStateHalt(fail(code, `the App Spec's commandStates is not valid: ${errors.join('; ')}`), 'preflight');
  }

  return Object.freeze({ commandStateMode, commandStateHalt, commandStateSpecHalt });
}

module.exports = {
  LOCATION_BY_BAR,
  BARS,
  canonicalRowId,
  COMMAND_STATES_MIN_VERSION,
  own,
  authoredRowId,
  validateCommandStates,
  WIRE_FLAG,
  SPEC_FLAG,
  usesCommandStates,
  normalizeCommandState,
  normalizeCommandStates,
  wireDesired,
  diffCommandFlags,
  BAR_BY_LOCATION,
  UNSUPPORTED_BAR,
  ROW_VERSION,
  ROW_SELECT,
  REASONS,
  CODE_BY_REASON,
  codeForReasons,
  guidOf,
  CommandStateError,
  serviceAnswerText,
  SERVICE_PROBLEMS,
  SERVICE_FIELDS,
  withCheckedDisplay,
  checkedDisplay,
  CODES,
  REMEDY,
  fail,
  withApprovalDisplay,
  commandStateRulesOver,
};
