#!/usr/bin/env node
'use strict';

// Asked before this command loads any module of its own (lib/pcf-entry.js says why): was the output guard's module loaded already?
const GUARD_LOADED_BEFORE_ENTRY = require('./lib/pcf-entry.js').guardLoadedBeforeEntry();
const { parseArgs, validateFlags, readJsonArg } = require('./host/dataverse-auth.js');
const { makeWritesBlocking, guardCommand } = require('./host/output-redaction.js');
// This command reads what it prints itself (lib/pcf-report.js), so the stream guard goes on where it always did: at the first token, or before the first program.
guardCommand.declined = true;
const {
  makePcfSdk,
  findCustomControl,
  findForm,
  readFormXml,
} = require('./lib/pcf-dataverse.js');
const { errorText } = require('./lib/pcf-error-text.js');
const { resultJson, withoutCredentials, installLastStep } = require('./lib/pcf-report.js');
const {
  parseOrgControlName,
  validatePublisherPrefix,
  validateNamespace,
  validateControlName,
  validateVersion,
} = require('./lib/pcf-names.js');
const { verifyBinding } = require('./lib/pcf-binding-verify.js');
const { PROPERTY_TYPES } = require('./lib/pcf-manifest.js');

const USAGE = `Usage:
  node scripts/verify-pcf.js --env <url> --control <prefix_ns.ctor> [--version <x.y.z>] --table <logical> --form <name|guid> (--column <col>|--control-id <id>) [--clients web,phone,tablet] [--param name=column:<col>] [--param name=static:<value>[:<type>]]
  node scripts/verify-pcf.js --env <url> --control <prefix_ns.ctor> [--version <x.y.z>] --intent @pcf-intent.json`;

const KNOWN = [
  'env',
  'control',
  'version',
  'table',
  'form',
  'column',
  'control-id',
  'clients',
  'param',
  'intent',
  // Left out of USAGE (and the skills and docs) but still accepted with its value, so that a call written for the released version
  // keeps working. The value is ignored: pcf opens no SDK workspace (lib/pcf-dataverse.js). It is still a value-taking flag, so
  // giving it none stays the usage error it always was.
  'workspace',
];
const NEED_VALUE = ['env', 'control', 'version', 'table', 'form', 'column', 'control-id', 'clients', 'param', 'intent', 'workspace'];
const ALLOWED_CLIENTS = Object.freeze(new Set(['web', 'phone', 'tablet']));
const CLIENTS_HINT = 'allowed values: web,phone,tablet';
// systemform rows carry numeric type values, not the intent's semantic formType names.
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/systemform#type
const FORM_TYPE_CODES = Object.freeze({ main: 2, 'quick-create': 7, 'quick-view': 6, card: 11, other: 100 });

// A usage message can quote what the caller typed (a control's name, a flag's value), so it passes the same reading as every other
// text the command prints.
function usageError(message) {
  makeWritesBlocking(process.stdout, process.stderr);
  process.stderr.write(withoutCredentials(`${USAGE}\n${message}`) + '\n');
  process.exit(1);
}

async function main(argv = process.argv.slice(2)) {
  const parsed = parseArgs(argv);
  const flagError = validateFlags(argv, {
    known: KNOWN,
    needValue: NEED_VALUE,
    hints: {
      clients: 'comma-separated values: web,phone,tablet',
      param: 'name=column:<col> or name=static:<value>[:<type>], where a trailing :<type> counts only when it is a PCF property type such as Whole.None',
      intent: '@path-to-json',
      workspace: 'accepted and ignored (pcf writes no SDK metadata cache)',
    },
  });
  if (flagError) usageError(flagError);

  const { flags } = parsed;
  if (!flags.env) usageError('--env is required');
  if (!flags.control) usageError('--control is required');
  validateControlFlag(String(flags.control));
  if (flags.version) {
    const versionError = validateVersion(String(flags.version));
    if (versionError) usageError(versionError);
  }

  const bindings = readBindings(flags);
  if (bindings.length === 0) usageError('--table and --form are required unless --intent is supplied');
  for (const binding of bindings) {
    if (!binding.table) usageError('--table is required');
    if (!binding.form) usageError('--form is required');
    if (!binding.target.column && !binding.target.controlId) usageError('--column or --control-id is required');
  }
  const cliParameters = parseRepeatedParams(argv);

  const env = String(flags.env);
  let registered = { ok: false, version: null, expected: flags.version ? String(flags.version) : null, componentState: null };
  const bindingResults = [];

  try {
    const sdk = await makePcfSdk(env);
    registered = await registrationResult(sdk, String(flags.control), flags.version ? String(flags.version) : undefined);

    for (const binding of bindings) {
      const form = await findForm(sdk, {
        table: binding.table,
        form: binding.form,
        ...(binding.formType !== undefined ? { types: [FORM_TYPE_CODES[binding.formType]] } : {}),
      });
      const expected = {
        kind: binding.kind || 'field',
        controlName: String(flags.control),
        column: binding.target.column,
        controlId: binding.target.controlId,
        clients: binding.clients || parseClients(flags.clients),
        parameters: binding.parameters || cliParameters,
      };
      const draftXml = await readFormXml(sdk, form.formid, { layer: 'draft' });
      const publishedXml = await readFormXml(sdk, form.formid, { layer: 'published' });
      const draft = verifyBinding(draftXml, expected);
      const published = verifyBinding(publishedXml, expected);
      const entry = {
        table: binding.table,
        form: { id: form.formid, name: form.name || binding.form },
        target: binding.target.column ? { column: binding.target.column } : { controlId: binding.target.controlId },
        draft,
        published,
      };
      if (draft.status === 'bound' && published.status !== 'bound') {
        entry.message = 'bound but not published - publish the form';
      }
      bindingResults.push(entry);
    }
  } catch (err) {
    writeResult(false, {
      ok: false,
      error: errorMessage(err),
      control: { registered },
      bindings: bindingResults,
      runtime: 'not-checked',
    });
    return;
  }

  const ok = !!registered.ok && bindingResults.every((binding) => binding.draft.status === 'bound' && binding.published.status === 'bound');
  writeResult(ok, {
    ok,
    control: { registered },
    bindings: bindingResults,
    runtime: 'not-checked',
  });
}

async function registrationResult(sdk, controlName, expectedVersion) {
  const row = await findCustomControl(sdk, controlName);
  if (!row) {
    return { ok: false, version: null, expected: expectedVersion || null, componentState: null };
  }
  return {
    ok: !expectedVersion || row.version === expectedVersion,
    version: row.version || null,
    expected: expectedVersion || null,
    componentState: row.componentState,
  };
}

function readBindings(flags) {
  if (flags.intent) {
    const intent = readJsonArg(String(flags.intent));
    const rawBindings = Array.isArray(intent) ? intent : (intent && Array.isArray(intent.bindings) ? intent.bindings : []);
    return rawBindings.map((binding) => normalizeBinding(binding));
  }
  return [normalizeBinding({
    table: flags.table,
    form: flags.form,
    column: flags.column,
    controlId: flags['control-id'],
    clients: parseClients(flags.clients),
  })];
}

function normalizeBinding(binding) {
  const target = normalizeBindingTarget(binding);
  if (binding.formType !== undefined && (typeof binding.formType !== 'string' || !Object.hasOwn(FORM_TYPE_CODES, binding.formType))) {
    usageError(`intent binding formType '${binding.formType}' must be one of: ${Object.keys(FORM_TYPE_CODES).join(', ')}`);
  }
  return {
    kind: binding.kind || 'field',
    table: binding.table,
    form: binding.form,
    formType: binding.formType,
    target,
    clients: Array.isArray(binding.clients) ? parseIntentClients(binding.clients) : parseClients(binding.clients),
    parameters: binding.parameters,
  };
}

function normalizeBindingTarget(binding) {
  const canonical = binding && binding.target && typeof binding.target === 'object' && !Array.isArray(binding.target)
    ? binding.target
    : {};
  return {
    // The intent contract uses `binding.target.column/controlId`. The flat fields are accepted only
    // for direct CLI normalization and any older hand-authored JSON that copied the CLI flag names.
    column: canonical.column || (binding && binding.column),
    controlId: canonical.controlId || (binding && (binding.controlId || binding['control-id'])),
  };
}

function parseClients(value) {
  if (!value) return undefined;
  const clients = String(value).split(',').map((client) => client.trim()).filter(Boolean);
  for (const client of clients) {
    if (!ALLOWED_CLIENTS.has(client)) usageError(`--clients contains unknown value '${client}' - ${CLIENTS_HINT}`);
  }
  return clients.length ? clients : undefined;
}

function parseIntentClients(value) {
  const clients = value.map((client) => String(client).trim()).filter(Boolean);
  if (clients.length === 0) usageError(`intent binding clients must include at least one of: ${CLIENTS_HINT.replace('allowed values: ', '')}`);
  for (const client of clients) {
    if (!ALLOWED_CLIENTS.has(client)) usageError(`intent binding clients contains unknown value '${client}' - ${CLIENTS_HINT}`);
  }
  return [...new Set(clients)];
}

function parseRepeatedParams(argv) {
  const parameters = {};
  let count = 0;
  // parseArgs intentionally keeps only the last repeated flag. PCF bindings can have many
  // parameters, so this CLI reads raw argv for every --param occurrence after validateFlags has
  // already proved each occurrence carries a value.
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    let raw = null;
    if (arg === '--param') {
      raw = argv[i + 1];
      i++;
    } else if (typeof arg === 'string' && arg.startsWith('--param=')) {
      raw = arg.slice('--param='.length);
    }
    if (!raw) continue;
    count += 1;
    const parsed = parseParam(raw, count);
    parameters[parsed.name] = parsed.value;
  }
  return parameters;
}

// An invalid --param is reported by its NAME, or by its place among the --param flags when it has no credible one: the rest of it
// can be the static value itself, which a message never repeats.
//   apiKey=statik:c2VjcmV0     → invalid --param 'apiKey'
//   static:c2VjcmV0a2V5==      → invalid --param 2      (what stands before the first `=` is not a name)
//   c2VjcmV0a2V5==             → invalid --param 2      (its only `=` are the padding at the end of a value)
//   not-a-param                → invalid --param 1      (no `=` at all)
const PARAM_NAME = /^[A-Za-z_][\w.-]{0,63}$/;

function paramName(raw) {
  const text = String(raw);
  const eq = text.indexOf('=');
  if (eq <= 0 || text.slice(eq).replace(/=+$/, '') === '') return null;
  const name = text.slice(0, eq);
  return PARAM_NAME.test(name) ? name : null;
}

function invalidParam(raw, ordinal) {
  const name = paramName(raw);
  usageError(name === null ? `invalid --param ${ordinal}` : `invalid --param '${name}'`);
}

function parseParam(raw, ordinal) {
  const eq = String(raw).indexOf('=');
  if (eq <= 0) invalidParam(raw, ordinal);
  const name = String(raw).slice(0, eq);
  const body = String(raw).slice(eq + 1);
  if (body.startsWith('column:')) {
    return { name, value: { column: body.slice('column:'.length) } };
  }
  if (body.startsWith('static:')) {
    // `static:<value>[:<type>]`. A value can hold colons, as in `site=static:https://contoso.example`,
    // so the text after the last colon is the type only when it is a PCF property type such as
    // Whole.None; otherwise all of it is the value. A value that itself ends in such a type name takes
    // an explicit type: `note=static:a:Whole.None:SingleLine.Text`.
    const rest = body.slice('static:'.length);
    const colon = rest.lastIndexOf(':');
    const type = colon === -1 ? '' : rest.slice(colon + 1);
    if (!PROPERTY_TYPES.includes(type)) return { name, value: { static: rest } };
    return { name, value: { static: rest.slice(0, colon), type } };
  }
  invalidParam(raw, ordinal);
}

function validateControlFlag(controlName) {
  const parsed = parseOrgControlName(controlName);
  if (!parsed) usageError('--control must be shaped as <publisherPrefix>_<namespace>.<constructor>');
  const prefixError = validatePublisherPrefix(parsed.prefix);
  if (prefixError) usageError(prefixError);
  const namespaceError = validateNamespace(parsed.namespace, parsed.constructor);
  if (namespaceError) usageError(namespaceError);
  const controlError = validateControlName(parsed.constructor, parsed.namespace);
  if (controlError) usageError(controlError);
}

// The error's message, with the reason the SDK keeps out of it when Dataverse could not be reached at all (lib/pcf-error-text.js).
function errorMessage(err) {
  return errorText(err);
}

// The result quotes what Dataverse holds — the registered version, a form's name, the form cell a binding was found in — and the
// reason a read failed. It is printed as its reporting copy (resultJson, lib/pcf-report.js): a member whose name is a credential's
// is withheld whole and each other string is read by the shared shape grammar, after the output guard; the form's own evidence
// already reports a value held under a credential's name by that name and its presence alone (lib/pcf-binding-verify.js).
function writeResult(ok, payload) {
  // The process exits right after printing the result, which grows with the bindings an intent names: blocking writes put the whole
  // text in the pipe first (on Linux and macOS a pipe's writes are queued, and process.exit does not wait for them — host/output-redaction.js).
  makeWritesBlocking(process.stdout, process.stderr);
  if (ok) {
    process.stdout.write(resultJson(payload) + '\n');
    process.exit(0);
  }
  if (payload instanceof Error) {
    const errorPayload = { ok: false, error: withoutCredentials(payload.message || String(payload)) };
    process.stdout.write(resultJson(errorPayload) + '\n');
    process.stderr.write(errorPayload.error + '\n');
  } else if (payload && typeof payload === 'object') {
    process.stdout.write(resultJson(payload) + '\n');
    if (typeof payload.error === 'string') process.stderr.write(withoutCredentials(payload.error.trim()) + '\n');
    else process.stderr.write('Operation failed with an unstructured error; see stdout JSON\n');
  } else {
    process.stderr.write(withoutCredentials(String(payload)) + '\n');
  }
  process.exit(1);
}

if (require.main === module) {
  // Before anything is written: the last step reads every text this process writes to stdout and stderr, after everything else
  // has (lib/pcf-report.js) — the value after `AccountKey=`, `SharedAccessKey=` and a query's `sig=` is withheld there.
  installLastStep({ guardLoadedBeforeEntry: GUARD_LOADED_BEFORE_ENTRY });
  main().catch((err) => writeResult(false, err));
}

module.exports = { main };
