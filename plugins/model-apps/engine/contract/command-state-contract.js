'use strict';
// The pure App Spec contract half of scripts/lib/command-state-contract.js, which re-exports these names, and the checked words said of a
// service answer, which any host can say since they are built from the facts handed in alone.
// app-spec.js requires this module, so its exports are read when a command state is checked, not while the two load.
const appSpec = () => require('./app-spec.js');

// The App Spec's name of a bar -> the row's `location` value, and back.
const LOCATION_BY_BAR = Object.freeze({ MainTab: 0, HomeTab: 1, ContextualTab: 2 });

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

// The columns a row is read with. Every one of them must be in the answer: a column the platform left out is not a null, and a null is not a false.
const ROW_SELECT = Object.freeze([
  'appactionid', 'name', 'uniquename', 'buttonlabeltext', 'context', 'contextvalue', '_contextentity_value', '_appmoduleid_value', 'location',
  'type', 'origin', 'statecode', 'statuscode', 'ismanaged', 'iscustomizable', '_parentappactionid_value', 'hidden', 'isdisabled', 'visibilitytype',
  'visibilityformulacomponentlibrary', '_visibilityformulacomponentlibraryid_value', 'visibilityformulacomponentname', 'visibilityformulafunctionname',
  'onclickeventtype',
]);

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
//   field          the NAME of a field the answer got wrong, one of SERVICE_FIELDS — never its value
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
// threw on unchanged. The error stays the one thrown — its message, code, cause and status are what decide a retry (retry-policy.js
// judgeFailure reads its words), so none of them is rewritten — and this mark beside it is what the runner that turns it into a halt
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

module.exports = {
  LOCATION_BY_BAR,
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
  ROW_SELECT,
  SERVICE_FIELDS,
  SERVICE_PROBLEMS,
  serviceAnswerText,
  withCheckedDisplay,
  checkedDisplay,
};
