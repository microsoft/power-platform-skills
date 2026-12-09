'use strict';
/* The maker SDK's error-code table, enumerated from the SDK's SOURCE at the commit being vendored.
 *
 * Why from the source: the SDK's `toSafeError` is public, but the table behind it is not exported, and in the vendored bundle it is
 * a minified object literal under a name the minifier picks. Asking `toSafeError` only about codes the plugin already knows cannot
 * see a code the SDK added. The source has the whole table, so the vendor build reads it there - once per vendored commit - and
 * writes the result OUTSIDE the installed plugin (build-sdk.js, CODES_TABLE), where tests hold the engine's pinned copy
 * (engine/sdk-safe-codes.json), the bundle's own table and the bundle's `toSafeError` to it.
 *
 * Where the two sources live in an SDK checkout is the CALLER's to say (`tableFile`, `catalogDir`; on the command line `--table`
 * and `--catalog`): this reader knows their syntax, not the checkout's folder layout, so a commit that moves them needs no change here.
 * Two sources are read, and they must agree:
 *   - the GENERATED runtime table - the one `toSafeError` looks codes up in - the file's one object-literal declaration, one row
 *     per code, every value a literal:
 *       export const TABLE: { readonly [code: string]: Row } = {
 *         AMBIGUOUS_ARTIFACT: { message: 'More than one row matches ...', thrown: true },
 *         PROMOTION_STAGE_UNKNOWN: { message: '...', thrown: false, phase: 'stage', unknown: true },
 *       };
 *   - the error CATALOG the SDK generates that table from, a folder of area files: `const area = registry('area')` and then one
 *     call per code,
 *       area.error('CODE', ['SdkError'], 'refusal', 'Template.', { evidence: { unknown: true }, today: { ... } })
 *       area.both('CODE', ['ConnectionError'], 'transport', 'Template.')
 *       area.reported('CODE', 'partial', 'Template.', { evidence: { phase: 'preflight' } })
 *     rendered the way the SDK's generator renders a row: message = the template, thrown = not `reported`, the status where the
 *     table's layout has one, then the evidence's phase, recoverable, transient and unknown when present.
 * A disagreement means the SDK commit ships a table its catalog does not describe; that is reported as a finding, not resolved here.
 *
 * Total on its input: anything that is not one of these literal shapes is REFUSED with the file and the code it was reading, never
 * guessed - a row whose message is computed, or a field this reader does not know, could change what `toSafeError` answers.
 */

const fs = require('node:fs');
const path = require('node:path');

// The row fields, in the order the SDK's generator writes them. `status` — the catalog's status of the code,
// e.g. 'refusal' or 'unknownOutcome' — is in every row of later SDK commits and in no row of earlier ones; both layouts are read.
const ROW_FIELDS = ['message', 'thrown', 'status', 'phase', 'recoverable', 'transient', 'unknown'];
const BOOLEAN_FIELDS = new Set(['thrown', 'recoverable', 'transient', 'unknown']);
const EVIDENCE_FIELDS = ['phase', 'recoverable', 'transient', 'unknown'];
const ENTRY_KINDS = new Set(['error', 'both', 'reported']);
const CODE_SHAPE = /^[A-Z][A-Z0-9_]*$/;

class EnumerationError extends Error {}

function refuse(where, what) {
  throw new EnumerationError(`${where}: ${what}`);
}

function parse(ts, file) {
  return ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}

function unwrap(ts, node) {
  let n = node;
  while (n && (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || (ts.isSatisfiesExpression && ts.isSatisfiesExpression(n)))) n = n.expression;
  return n;
}

function propertyName(ts, prop, where) {
  if (!ts.isPropertyAssignment(prop)) refuse(where, `a ${ts.SyntaxKind[prop.kind]} where a plain 'key: value' entry is expected`);
  if (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) return prop.name.text;
  return refuse(where, 'a computed key');
}

function literalString(ts, node, where) {
  const n = unwrap(ts, node);
  if (n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n))) return n.text;
  return refuse(where, 'a value that is not a string literal');
}

function literalValue(ts, node, field, where) {
  const n = unwrap(ts, node);
  if (BOOLEAN_FIELDS.has(field)) {
    if (n.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (n.kind === ts.SyntaxKind.FalseKeyword) return false;
    return refuse(where, `'${field}' is not a boolean literal`);
  }
  return literalString(ts, n, `${where} '${field}'`);
}

// A row in the generator's field order, so two equal tables also serialize to equal text.
function ordered(row) {
  const out = {};
  for (const f of ROW_FIELDS) if (row[f] !== undefined) out[f] = row[f];
  return out;
}

function sortedTable(table) {
  const out = {};
  for (const code of Object.keys(table).sort()) out[code] = table[code];
  return out;
}

function readTable(ts, file) {
  const label = path.basename(file);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) refuse('the SDK source', `no generated safe-error table at ${file}`);
  const sf = parse(ts, file);
  // The table is the file's one object-literal declaration (its row interface is a type, not a declaration of a value).
  const found = [];
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && node.initializer && ts.isObjectLiteralExpression(unwrap(ts, node.initializer))) found.push(node);
    ts.forEachChild(node, visit);
  };
  visit(sf);
  if (found.length !== 1) refuse(label, `expected one object-literal declaration (the table), found ${found.length}`);
  const init = unwrap(ts, found[0].initializer);
  const table = {};
  for (const prop of init.properties) {
    const code = propertyName(ts, prop, label);
    const where = `${label} ${code}`;
    if (!CODE_SHAPE.test(code)) refuse(where, 'a key that is not an upper-case code');
    if (Object.prototype.hasOwnProperty.call(table, code)) refuse(where, 'the code is listed twice');
    const value = unwrap(ts, prop.initializer);
    if (!ts.isObjectLiteralExpression(value)) refuse(where, 'the row is not an object literal');
    const row = {};
    for (const field of value.properties) {
      const name = propertyName(ts, field, where);
      if (!ROW_FIELDS.includes(name)) refuse(where, `an unknown field '${name}'`);
      if (Object.prototype.hasOwnProperty.call(row, name)) refuse(where, `the field '${name}' is given twice`);
      row[name] = literalValue(ts, field.initializer, name, where);
    }
    if (typeof row.message !== 'string' || typeof row.thrown !== 'boolean') refuse(where, "a row needs a 'message' and a 'thrown'");
    table[code] = ordered(row);
  }
  // One layout per table: a table where some rows carry a status and others do not is no generator's output.
  const withStatus = Object.values(table).filter((r) => r.status !== undefined).length;
  if (withStatus && withStatus !== Object.keys(table).length) refuse(label, `${withStatus} of ${Object.keys(table).length} rows carry a status`);
  return sortedTable(table);
}

// `const x = registry('area')` declarations of one catalog file: the receivers whose calls are catalog entries.
function registryReceivers(ts, sf) {
  const names = new Set();
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const init = unwrap(ts, node.initializer);
      if (ts.isCallExpression(init) && ts.isIdentifier(init.expression) && init.expression.text === 'registry') names.add(node.name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return names;
}

function evidenceOf(ts, more, where) {
  if (!more) return {};
  const obj = unwrap(ts, more);
  if (!ts.isObjectLiteralExpression(obj)) refuse(where, 'the options argument is not an object literal');
  const out = {};
  for (const prop of obj.properties) {
    if (propertyName(ts, prop, where) !== 'evidence') continue;
    const ev = unwrap(ts, prop.initializer);
    if (!ts.isObjectLiteralExpression(ev)) refuse(where, 'the evidence is not an object literal');
    for (const field of ev.properties) {
      const name = propertyName(ts, field, `${where} evidence`);
      if (!EVIDENCE_FIELDS.includes(name)) refuse(where, `an unknown evidence field '${name}'`);
      out[name] = literalValue(ts, field.initializer, name, `${where} evidence`);
    }
  }
  return out;
}

function readCatalog(ts, dir) {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) refuse('the SDK source', `no error catalog folder at ${dir}`);
  const table = {};
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.ts')).sort();
  for (const name of files) {
    // Written with '/' so a refusal names the same file on every platform.
    const rel = `${path.basename(dir)}/${name}`;
    const sf = parse(ts, path.join(dir, name));
    const receivers = registryReceivers(ts, sf);
    const visit = (node) => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
        && ts.isIdentifier(node.expression.expression) && receivers.has(node.expression.expression.text)
        && ENTRY_KINDS.has(node.expression.name.text)) {
        const kind = node.expression.name.text;
        const args = node.arguments;
        const code = literalString(ts, args[0], `${rel} a ${kind} entry's code`);
        const where = `${rel} ${code}`;
        if (!CODE_SHAPE.test(code)) refuse(where, 'a code that is not upper case');
        // error/both: (code, classes, status, template, more?); reported: (code, status, template, more?)
        const templateAt = kind === 'reported' ? 2 : 3;
        if (args.length < templateAt + 1 || args.length > templateAt + 2) refuse(where, `a ${kind} entry with ${args.length} arguments`);
        if (Object.prototype.hasOwnProperty.call(table, code)) refuse(where, 'the code is catalogued twice');
        const row = {
          message: literalString(ts, args[templateAt], `${where} template`),
          thrown: kind !== 'reported',
          status: literalString(ts, args[templateAt - 1], `${where} status`),
        };
        Object.assign(row, evidenceOf(ts, args[templateAt + 1], where));
        table[code] = ordered(row);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return sortedTable(table);
}

function sameRow(a, b) {
  return JSON.stringify(ordered(a)) === JSON.stringify(ordered(b));
}

/**
 * @param {{ tableFile: string, catalogDir: string, ts: object }} options - the SDK checkout's generated safe-error table (a .ts
 *   file), its error catalog folder (of .ts area files), and a TypeScript namespace (any 5.x reads this syntax)
 * @returns {{ codes: Record<string, object>, findings: { code: string, finding: string }[] }} `codes` is the generated table - what
 *   the runtime answers with - sorted by code; `findings` lists every way the catalog and that table disagree
 * @throws {EnumerationError} when either source is missing or holds a shape this reader does not know
 */
function enumerateSdkCodes({ tableFile, catalogDir, ts }) {
  if (!tableFile || !catalogDir) refuse('the caller', 'both the generated table file and the catalog folder must be named');
  const codes = readTable(ts, path.resolve(tableFile));
  const catalog = readCatalog(ts, path.resolve(catalogDir));
  // The catalog always states a status; a table of the earlier layout renders none, so the catalog is compared without it there.
  const tableHasStatus = Object.values(codes).some((r) => r.status !== undefined);
  const rendered = (row) => (tableHasStatus ? row : ordered({ ...row, status: undefined }));
  const findings = [];
  for (const code of new Set([...Object.keys(codes), ...Object.keys(catalog)])) {
    if (!catalog[code]) findings.push({ code, finding: 'in the generated table, not in the catalog' });
    else if (!codes[code]) findings.push({ code, finding: 'in the catalog, not in the generated table' });
    else if (!sameRow(codes[code], rendered(catalog[code]))) findings.push({ code, finding: 'the generated row differs from the catalog entry' });
  }
  findings.sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
  return { codes, findings };
}

/**
 * The part of the table the engine pins (engine/sdk-safe-codes.json): the codes `toSafeError` projects as themselves - the rows
 * an exception may carry (`thrown`) - each with its fixed message and, where the row declares it, whether the outcome is unknown.
 * Every other code becomes the SDK's generic code under `toSafeError`, so it has nothing to pin.
 */
function pinnedProjection(codes) {
  const out = {};
  for (const code of Object.keys(codes).sort()) {
    const row = codes[code];
    if (row.thrown !== true) continue;
    out[code] = { message: row.message };
    if (typeof row.unknown === 'boolean') out[code].unknown = row.unknown;
  }
  return out;
}

/** Every difference between a pinned table and the projection of an enumeration, one line per code, sorted. */
function pinDifferences(projection, pinned) {
  const out = [];
  for (const code of [...new Set([...Object.keys(projection), ...Object.keys(pinned)])].sort()) {
    if (!pinned[code]) out.push(`${code}: thrown by the SDK, missing from the pinned table`);
    else if (!projection[code]) out.push(`${code}: pinned, but not a thrown code of the SDK`);
    else if (JSON.stringify(projection[code]) !== JSON.stringify(pinned[code])) out.push(`${code}: the pinned row differs from the SDK's`);
  }
  return out;
}

/**
 * Every difference between two code-table files ({ sdkCommit, codes }, build-sdk.js codeListText), one line per difference, sorted by
 * code after the commit: what `--check` here and build.js --check print.
 */
function codeTableDifferences(recorded, built) {
  const out = [];
  if (recorded.sdkCommit !== built.sdkCommit) out.push(`sdkCommit: recorded ${recorded.sdkCommit}, built ${built.sdkCommit}`);
  const a = recorded.codes || {};
  const b = built.codes || {};
  for (const code of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
    if (!b[code]) out.push(`${code}: recorded, not built`);
    else if (!a[code]) out.push(`${code}: built, not recorded`);
    else if (!sameRow(a[code], b[code])) out.push(`${code}: the row differs`);
  }
  return out;
}

module.exports = { enumerateSdkCodes, pinnedProjection, pinDifferences, codeTableDifferences, EnumerationError };

// Command line:
//   node sdk-codes.js --table <generated table .ts> --catalog <catalog folder> [--pin <engine/sdk-safe-codes.json>]
//     prints the catalog findings and, with --pin, every difference from that pinned table; it exits 1 when there is either.
//   node sdk-codes.js --check --sdk <checkout> --commit <commit> --table <path in it> --catalog <path in it> [--codes <file>]
//     enumerates the two sources AS THEY ARE AT THE COMMIT (sdk-at-commit.js; the checkout is only read) and compares the result
//     with a code-table file, by default the one the vendor build writes (build-sdk.js CODES_TABLE); exits 1 on any difference.
if (require.main === module) {
  const arg = (flag) => {
    const i = process.argv.indexOf(flag);
    return i > -1 ? process.argv[i + 1] : undefined;
  };
  const check = process.argv.includes('--check');
  const tableFile = arg('--table');
  const catalogDir = arg('--catalog');
  if (!tableFile || !catalogDir || (check && (!arg('--sdk') || !arg('--commit')))) {
    require('../host/output-redaction.js').makeWritesBlocking(process.stderr);
    console.error('Usage: node sdk-codes.js --table <the SDK\'s generated safe-error table .ts> --catalog <its error catalog folder> [--pin <pinned-table.json>]');
    console.error('   or: node sdk-codes.js --check --sdk <checkout> --commit <commit> --table <path in the checkout> --catalog <path in the checkout> [--codes <code-table.json>]');
    process.exit(2);
  }
  // The build's own compiler when it is installed (npm install in this folder), else the one the plugin vendors.
  let ts;
  try { ts = require('typescript'); } catch { ts = require('../host/typescript-compiler.js').loadVendoredTypeScript(); }
  if (check) {
    const root = path.resolve(arg('--sdk'));
    // Paths in the checkout, as git names them: relative, with '/'. An absolute path inside the checkout is accepted too; one
    // outside it (`../x`, `a/../../x`, another folder) is refused before anything is taken out of git or written.
    const { pathInside, materialise } = require('./sdk-at-commit.js');
    for (const p of [tableFile, catalogDir]) {
      if (pathInside(root, p) === null) {
        require('../host/output-redaction.js').makeWritesBlocking(process.stderr);
        console.error(`REFUSING: with --check, ${p} must be a path in the checkout.`);
        process.exit(2);
      }
    }
    const inRepo = (p) => pathInside(root, p).split(path.sep).join('/');
    const scratch = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'sdk-codes-at-'));
    try {
      const { commit } = materialise({
        root, rev: arg('--commit'), dest: scratch, paths: [inRepo(tableFile), inRepo(catalogDir)],
      });
      const { codes, findings } = enumerateSdkCodes({ tableFile: path.join(scratch, inRepo(tableFile)), catalogDir: path.join(scratch, inRepo(catalogDir)), ts });
      const codesFile = arg('--codes') || require('./build-sdk.js').CODES_TABLE;
      const diffs = codeTableDifferences(JSON.parse(fs.readFileSync(codesFile, 'utf8')), { sdkCommit: commit, codes });
      console.log(`${Object.keys(codes).length} codes at ${commit}, compared with ${codesFile}`);
      for (const f of findings) console.log(`catalog: ${f.code}: ${f.finding}`);
      for (const d of diffs) console.log(`codes: ${d}`);
      if (!diffs.length) console.log('codes: identical');
      process.exitCode = findings.length || diffs.length ? 1 : 0;
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  } else {
    const { codes, findings } = enumerateSdkCodes({ tableFile, catalogDir, ts });
    const thrown = Object.values(codes).filter((r) => r.thrown).length;
    console.log(`${Object.keys(codes).length} codes (${thrown} thrown, ${Object.keys(codes).length - thrown} reported only)`);
    for (const f of findings) console.log(`catalog: ${f.code}: ${f.finding}`);
    const pin = arg('--pin');
    const diffs = pin ? pinDifferences(pinnedProjection(codes), JSON.parse(fs.readFileSync(pin, 'utf8'))) : [];
    for (const d of diffs) console.log(`pin: ${d}`);
    if (pin && !diffs.length) console.log('pin: identical');
    process.exitCode = findings.length || diffs.length ? 1 : 0;
  }
}
