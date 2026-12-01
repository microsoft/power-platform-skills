'use strict';
// What a connector question is and what its answer prints — the rules scripts/connector.js held, moved here unchanged so the engine
// operation connector.describe (engine/operations/connector-describe.js) and the command line hold one copy:
//   connectorShortName  a connector's short name, from itself or its full API id, or null when it is no connector name
//   CONNECTION_ID       a connection id as the plugin meets them
//   plainValue          text passed on as one command-line argument
//   pacArgs             the `pac model genpage` command a question is (the command line's pac fallback runs it)
//   SHAPES              what each form's JSON must hold to be the answer it is
//   answerOf            the answer as the command line prints it, less `ok`
// Pure: no I/O, nothing of the process.

const FORMS = Object.freeze(['operations', 'operation', 'table']);
const SOURCES = Object.freeze(['sdk', 'pac']);

const CONNECTOR_PREFIX = '/providers/Microsoft.PowerApps/apis/';
// A connector's short name: 1–128 letters, digits, `_`, `.` or `-` (the same rule the maker SDK applies before it asks about a
// connector), and `.`/`..` are never one: the name becomes a path
// segment of a URL, and a dot segment would be resolved away by any HTTP stack, naming another resource of the same host.
const CONNECTOR_NAME = /^[A-Za-z0-9_.-]{1,128}$/;
// A connection id as the plugin meets them — 32 hex digits, a GUID, `shared-<connector>-<guid>` or a full resource path — and nothing a
// command line would read as more than one value.
const CONNECTION_ID = /^[A-Za-z0-9/][A-Za-z0-9_./:@-]{0,299}$/;

// A value that is text to be passed on as one argument: not empty, not a flag (pac would read a leading dash as an option), no control
// characters (a line break ends a command) and not unreasonably long.
function plainValue(value, max) {
  return typeof value === 'string' && value.trim() !== '' && value.length <= max && !value.startsWith('-') && !/[\u0000-\u001f\u007f]/.test(value);
}

function connectorShortName(value) {
  const text = String(value);
  const short = text.slice(0, CONNECTOR_PREFIX.length).toLowerCase() === CONNECTOR_PREFIX.toLowerCase() ? text.slice(CONNECTOR_PREFIX.length) : text;
  return CONNECTOR_NAME.test(short) && !/^\.{1,2}$/.test(short) ? short : null;
}

// The `pac model genpage` command a form is, pinned to the environment the script was given (without `--environment` pac answers for the
// active organization of its auth profile, which is not necessarily the one asked about). Only these two verbs are run.
function pacArgs(request) {
  const common = ['--environment', request.env, '--connector-id', request.connector, '--connection-id', request.connectionId];
  if (request.form === 'operations') return ['model', 'genpage', 'list-connector-operations', ...common];
  if (request.form === 'operation') return ['model', 'genpage', 'get-connector-schema', ...common, '--operation', request.operation];
  return ['model', 'genpage', 'get-connector-schema', ...common, '--dataset', request.dataset, '--table', request.table];
}

// What each form's JSON must hold to be the answer it is — pac's own shapes. An error printed as JSON, or a changed layout, is refused.
const SHAPES = {
  operations: [(p) => Array.isArray(p.operations), 'an "operations" list'],
  operation: [(p) => typeof p.operation === 'string' && Array.isArray(p.parameters), 'an "operation" and a "parameters" list'],
  table: [(p) => Array.isArray(p.columns), 'a "columns" list'],
};

// What a successful run prints, less `ok`: pac's own JSON — `ok`, `source` and `fallback` are the plugin's words, so a pac payload that
// happened to carry one of those keys cannot change what they say.
function answerOf(outcome) {
  const { ok: _ok, source: _source, fallback: _fallback, ...payload } = outcome.value;
  return { ...payload, source: outcome.source, ...(outcome.fallback ? { fallback: outcome.fallback } : {}) };
}

module.exports = { FORMS, SOURCES, CONNECTOR_PREFIX, CONNECTION_ID, plainValue, connectorShortName, pacArgs, SHAPES, answerOf };
