#!/usr/bin/env node
'use strict';
// Bundle the model-apps engine (engine/, CommonJS) into ONE script for a host that has no module system: no `require`, no
// Node API, no global beyond ECMAScript's own (an embedded V8 such as ClearScript, a vm context).
//
// THE BUNDLE'S INTERFACE. The output is a classic script (not an ES module) holding one expression statement:
//
//   (function (definitions) { ...loader... return load(<entry id>); })([ ...one [factory, requireTable] per module... ])
//
// Evaluated as a script, its completion value is the entry module's `module.exports` - `{ createEngine, ... }` for
// engine/index.js. A host reads that value (V8 `Script::Run`, ClearScript `Evaluate`, Node `vm.runInContext`) and hands
// the engine its services. (`entries`, for a test that needs several entries in one realm, bundles them as ONE module graph
// and completes with `{ <name>: <that entry's exports>, ... }`; a module they share is one copy, as under Node.) The script declares nothing at the top level and writes no global: the factories sit in an
// array literal, and the loader's own names are locals of a function the factories cannot see, so a module that reads a
// free name reaches the global object exactly as it would under Node.
//
// What it keeps from Node's CommonJS (https://nodejs.org/api/modules.html), and nothing more:
//   - each module runs as `function (exports, require, module) { <source> }` with `this === module.exports`;
//   - one module per file: two requires that resolve to the same admitted canonical path evaluate that file once;
//   - a cycle answers the partly filled `exports` of the module still loading, as Node does;
//   - a module that throws while loading is dropped from the cache, so a second require runs it again (Node does the same);
//   - a `.json` module is `JSON.parse` of its text (not an object literal: `"__proto__"` stays an own key, as in Node).
//
// Resolution is static, done here, never at run time, and FAILS CLOSED. The loader is found on the syntax tree by its
// binding, not by its spelling: the one accepted use of it is a direct call `require('<string literal>')` whose callee is the
// module's own free `require` (escapes decoded, so `requ\u0069re('./a')` is one; a method or key NAMED require is not). The
// specifier must start with `./` or `../`, use forward slashes only and end in a name (Node resolves a trailing `/`, `/.`
// or `/..` as a folder only); it is tried as Node does - `x`, `x.js`, `x.json`, then `x/index.js`, `x/index.json`.
// It refuses, naming the file and line: any other reference to `require` (aliased, passed, parenthesized, optional,
// `require.<member>`); a local binding named `require` or `module`; `module.<anything but exports>` or `module` read
// otherwise; a free `arguments` (outside any function it is the wrapper's argument list, and `arguments[1]` is the loader);
// `__dirname`, `__filename`, `eval`, `with`, `import()`, `import.meta` and ES module syntax; a computed name, a package or
// Node built-in, an absolute path; source the parser cannot read; and source it reads but V8 does not compile (each wrapped
// module, then the whole script, is compiled without being run: the TypeScript parser accepts type annotations in a .js
// file). The entry's spelling is judged first (a path inside the folder: no drive, no leading or trailing '/', no empty, '.'
// or '..' segment). The entry and every dependency then pass ONE gate (`admit`): lexically and canonically inside the
// folder, not under tests/, no link (symlink or junction) on the way, the disk's spelling, a .js or .json file. A module's
// identity is its canonical path.
//
// LIMITS. The bundler assumes a TRUSTED tree that does not change while it runs: `admit` checks a path and the file is read
// afterwards, by path, so a link swapped in between is not seen. It refuses a link at or below the root's children (each
// segment is lstat-ed); it does NOT see a root that is itself a link, or a link above the root (the root is resolved to its
// canonical path once and taken as given), nor a hard link (one file under two names inside the folder is two modules, and
// a hard link to a file outside the folder reads as an ordinary file inside it).
//
// The vendored SDK is NOT bundled: the host evaluates it (after checking its hash) and hands it to the engine's composition
// root (engine/transport/sdk-facade.js `createMakerSdkFactory(core, ...)`). A require of it is refused with that fix.
//
// Deterministic: modules are numbered in path order, text is normalized (BOM dropped, CRLF and CR to LF, a hashbang turned
// into a comment), and nothing time- or machine-dependent is written. Same input, same bytes.
//
// The scan parses with the TypeScript compiler the plugin vendors (scripts/host/typescript-compiler.js, hash-checked) and
// resolves scopes with engine/build/js-scopes.js, the resolver the strict scan of the bundle uses too: a tokenizer cannot
// tell a regular expression from a division, and misses a load after a U+2028 line terminator or behind an escaped name.
//
//   node scripts/host/bundle-engine.js --out <file> [--entry <path in the engine folder>] [--root <engine folder>]
// Prints `sha256 <hex>  <n> bytes  <m> modules -> <file>`. Nothing it generates is committed.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { loadVendoredTypeScript } = require('./typescript-compiler.js');
const { analyzeScopes } = require('../../engine/build/js-scopes.js');

const ENGINE_ROOT = path.resolve(__dirname, '..', '..', 'engine');
// A specifier that names the vendored SDK. Not named after the SDK: the SDK-surface contract test reads `<name with "sdk">.<m>(`
// anywhere under scripts/ as a call of method <m> on an SDK instance, and this pattern's `.test(` is not one.
const VENDORED_BUNDLE_PATH = /(^|\/)cds-maker-sdk\.[^/]*$|(^|\/)scripts\/vendor\//;
const USAGE = 'usage: node scripts/host/bundle-engine.js --out <file> [--entry <path in the engine folder>] [--root <engine folder>]\n';

class BundleError extends Error {
  constructor(where, message) {
    super(`${where}: ${message}`);
    this.name = 'BundleError';
  }
}

// The vendored TypeScript compiler, loaded on the first scan (~200 ms): the scan needs a real parser and real scopes.
let tsCache = null;
const typescript = () => (tsCache = tsCache || loadVendoredTypeScript());

// A name a module declares itself: `const require = ...`, `function f(module) {}`, `{ require } = x`. Not a member or key.
function isDeclarationName(ts, node) {
  const p = node.parent;
  return Boolean(p) && p.name === node && (ts.isVariableDeclaration(p) || ts.isParameter(p) || ts.isBindingElement(p)
    || ts.isFunctionDeclaration(p) || ts.isFunctionExpression(p) || ts.isClassDeclaration(p) || ts.isClassExpression(p));
}

const hasExportModifier = (ts, node) => ts.canHaveModifiers(node)
  && (ts.getModifiers(node) || []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword || m.kind === ts.SyntaxKind.DefaultKeyword);

/**
 * Every require call and every refused construct in one module's source, read from its syntax tree.
 * @returns {{ requires: { spec: string, line: number }[], problems: { line: number, message: string }[] }}
 *   `spec` is '(computed)' for a require whose argument is not one string literal. Problems are in line order.
 */
function scanModule(text, file) {
  const ts = typescript();
  const sf = ts.createSourceFile(file, normalize(text), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const { isFree } = analyzeScopes(ts, sf);
  const requires = [];
  const problems = [];
  const lineOf = (node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const problem = (node, message) => problems.push({ line: lineOf(node), message });
  (function visit(node) {
    if (ts.isIdentifier(node)) {
      const name = node.text; // escapes decoded: `requ\u0069re` is `require`
      const p = node.parent;
      if ((name === 'require' || name === 'module') && isDeclarationName(ts, node)) {
        problem(node, `declares '${name}', the name the module wrapper gives Node's ${name === 'require' ? 'loader' : 'module record'}; rename the binding`);
      } else if (isFree(node)) {
        if (name === 'require') {
          if (ts.isCallExpression(p) && p.expression === node && !p.questionDotToken) {
            if (p.arguments.length === 1 && ts.isStringLiteral(p.arguments[0])) requires.push({ spec: p.arguments[0].text, line: lineOf(node) });
            else {
              requires.push({ spec: '(computed)', line: lineOf(node) });
              problem(node, 'a require of a computed name; only require(\'<relative path>\') can be bundled');
            }
          } else if (ts.isPropertyAccessExpression(p) && p.expression === node) {
            problem(node, `require.${p.name.text} is Node's loader, which a bundle does not have`);
          } else problem(node, 'require read as a value; only a direct require(\'<relative path>\') can be bundled');
        } else if (name === 'module') {
          if (!(ts.isPropertyAccessExpression(p) && p.expression === node)) problem(node, '\'module\' read other than as module.exports');
          else if (p.name.text !== 'exports') problem(node, `module.${p.name.text} is Node's loader state, which a bundle does not have`);
        } else if (name === '__dirname' || name === '__filename') {
          problem(node, `${name}: a bundle has no location on a file system`);
        } else if (name === 'arguments') {
          problem(node, 'arguments outside any function is the module wrapper\'s argument list (arguments[1] is the loader)');
        } else if (name === 'eval') {
          problem(node, 'eval runs code from text, which the bundler can neither resolve nor check');
        }
      }
    } else if (ts.isWithStatement(node)) {
      problem(node, 'a with statement: its names resolve against an object at run time, which neither the bundler nor the scan can follow');
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      problem(node, 'a dynamic import() loads at run time; only a static require can be bundled');
    } else if (ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword) {
      problem(node, 'import.meta belongs to ES modules; the engine is CommonJS');
    } else if (ts.isImportDeclaration(node) || ts.isImportEqualsDeclaration(node) || ts.isExportDeclaration(node) || ts.isExportAssignment(node)
      || hasExportModifier(ts, node)) {
      problem(node, 'ES module syntax (import / export); the engine is CommonJS');
    }
    ts.forEachChild(node, visit);
  })(sf);
  // Fail closed on anything the parser could not read: a tree with an error in it may hide a load.
  for (const d of sf.parseDiagnostics || []) {
    problems.push({ line: sf.getLineAndCharacterOfPosition(d.start || 0).line + 1, message: `does not parse: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}` });
  }
  problems.sort((a, b) => a.line - b.line); // stable: on one line, a construct's own message comes before the parser's
  return { requires, problems };
}

// BOM dropped (Node's loader drops it too), CRLF and lone CR to LF, a hashbang made a comment (it is legal only at the very
// start of a script, and a module's source is not at the start of the bundle).
function normalize(text) {
  const t = (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).replace(/\r\n?/g, '\n');
  return t.startsWith('#!') ? `//${t.slice(2)}` : t;
}

const posix = (p) => p.split(path.sep).join('/');
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// Path segments the bundle may name: it writes each module's path into a `/* id: path */` comment and into messages.
const SAFE_SEGMENT = /^[A-Za-z0-9_.@+-]+$/;
const leaves = (rel) => rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);

/**
 * The one gate for the entry and for every dependency. A file is admitted when it is lexically inside the root, not under
 * tests/, reached through no link (a symlink or a junction, checked with lstat segment by segment - a link could lead out of
 * the folder, into tests/, or give one file two spellings and so two module records), spelled segment by segment as the
 * disk spells it (a case-insensitive file system would load `./Errors.js` for errors.js here and the same source would
 * fail on Linux), a .js or .json file, and canonically (realpath) inside the root too.
 * @returns {{ canonical: string, rel: string }}  the canonical path, which is the module's identity, and its posix path
 */
function admit(root, realRoot, abs, what, refuse) {
  const rel = path.relative(root, abs);
  if (leaves(rel)) refuse(`${what} leaves the engine folder`);
  const segments = rel.split(path.sep);
  if (segments[0].toLowerCase() === 'tests') refuse(`${what} is under engine/tests/, which is never bundled`);
  let dir = root;
  for (const segment of segments) {
    if (!SAFE_SEGMENT.test(segment)) refuse(`${what} has a character outside [A-Za-z0-9_.@+-] in '${segment}'`);
    let names;
    try { names = fs.readdirSync(dir); } catch { refuse(`${what} does not exist`); }
    if (!names.includes(segment)) {
      const disk = names.find((name) => name.toLowerCase() === segment.toLowerCase());
      refuse(disk ? `${what} differs in case from ${disk} on disk` : `${what} does not exist`);
    }
    dir = path.join(dir, segment);
    if (fs.lstatSync(dir).isSymbolicLink()) {
      refuse(`${what}: '${posix(path.relative(root, dir))}' is a link (a symlink or junction); the bundler refuses links rather than following them`);
    }
  }
  if (!fs.statSync(abs).isFile()) refuse(`${what} is not a file`);
  if (!/\.(js|json)$/.test(abs)) refuse(`${what} is not a module the bundle can hold: only .js and .json files`);
  const canonical = fs.realpathSync.native(abs);
  if (leaves(path.relative(realRoot, canonical))) refuse(`${what} leaves the engine folder once resolved on disk`);
  return { canonical, rel: segments.join('/') };
}

// Compile a module's wrapped text as JavaScript WITHOUT running it. The TypeScript parser reads a .js file leniently - a type
// annotation (`const x: number = 1`) gives no parse diagnostic in JS mode - so its tree is not a JavaScript syntax check;
// V8's compiler is. `lineOffset: -1` lines the wrapper's first line up before the module's, so a reported line is the
// module's own. V8 reports a SyntaxError's position as the first line of `stack`:
//   index.js:1
//   const x: number = 1;
//         ^
//
//   SyntaxError: Missing initializer in const declaration
function compileModule(body, rel) {
  try {
    new vm.Script(`(function (exports, require, module) {\n${body}\n})`, { filename: rel, lineOffset: -1 });
  } catch (error) {
    const at = /^(?:.*):(\d+)\r?\n/.exec(String(error && error.stack));
    throw new BundleError(`${rel}:${at ? Number(at[1]) : 1}`, `not JavaScript: ${error && error.message}`);
  }
}

// The entry's own spelling, judged before it is resolved: a path inside the folder written as a specifier without its './'.
// `path.resolve` would otherwise map `/a.js`, `C:/a.js`, `a.js/` or `//server/share/../../a.js` silently onto a file in
// the root; each is refused instead, as are empty, '.' and '..' segments and any segment outside SAFE_SEGMENT.
function checkEntrySpelling(entry, refuse) {
  if (typeof entry !== 'string') refuse('the entry is not a path inside the engine folder: name it as a string');
  if (entry.includes('\\')) refuse(`'${entry}' has a backslash; name the entry with forward slashes`);
  const segments = (entry.startsWith('./') ? entry.slice(2) : entry).split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..' || !SAFE_SEGMENT.test(s))) {
    refuse(`the entry '${entry}' is not a path inside the engine folder: write <folder>/<file>.js with forward slashes \u2014 no drive, no leading or trailing '/', no empty, '.' or '..' segment`);
  }
  return segments;
}

const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const isDirectory = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

// A specifier, resolved as Node's LOAD_AS_FILE then LOAD_AS_DIRECTORY would (https://nodejs.org/api/modules.html#all-together)
// for the one form accepted - `./` or `../`, forward slashes, a file or folder name at the end - and refused otherwise.
function resolveSpec(root, realRoot, fromAbs, spec, where) {
  const refuse = (message) => { throw new BundleError(where, message); };
  if (VENDORED_BUNDLE_PATH.test(spec.replace(/\\/g, '/'))) {
    refuse(`requires '${spec}': the vendored SDK is not bundled. The host evaluates it (after checking its hash) and hands it to the composition root, `
      + 'which passes it on (engine/transport/sdk-facade.js createMakerSdkFactory(core, \u2026)); take it as a parameter there instead');
  }
  if (spec.startsWith('node:')) refuse(`requires the Node built-in '${spec}'; the engine runs where Node is absent`);
  if (path.isAbsolute(spec) || /^[A-Za-z]:/.test(spec) || spec.startsWith('/')) refuse(`'${spec}' is an absolute path; only a path relative to the module can be bundled`);
  // Node on Windows reads `\` as a separator and on Linux as part of a name: the same source would load different files.
  if (spec.includes('\\')) refuse(`'${spec}' has a backslash; a specifier uses forward slashes only`);
  if (!spec.startsWith('./') && !spec.startsWith('../')) refuse(`requires the package '${spec}'; the engine has no dependencies (a Node built-in named without node: is one too)`);
  // Node resolves these as a folder only, skipping the file forms (Module._findPath's `trailingSlash`); name the file instead.
  if (/\/(\.\.?)?$/.test(spec)) refuse(`'${spec}' has a trailing slash, '/.' or '/..', which Node resolves as a folder only; name the file`);
  const base = path.resolve(path.dirname(fromAbs), spec);
  const rel = path.relative(root, base);
  if (leaves(rel)) refuse(`'${spec}' leaves the engine folder`);
  if (rel.split(path.sep)[0].toLowerCase() === 'tests') refuse(`'${spec}' is under engine/tests/, which is never bundled`);
  let target = [base, `${base}.js`, `${base}.json`].find(isFile) || null;
  if (!target && isDirectory(base)) {
    if (fs.existsSync(path.join(base, 'package.json'))) refuse(`'${spec}' is a folder with a package.json, which Node would read for its "main"; name the file`);
    target = [path.join(base, 'index.js'), path.join(base, 'index.json')].find(isFile) || null;
  }
  if (!target) refuse(`'${spec}' does not exist`);
  return admit(root, realRoot, target, `'${spec}'`, refuse);
}

// The loader. Its locals live inside the outer function; the module factories are written in the array literal it is CALLED
// with, so their scope chain is the script's global scope and no loader name is visible to them.
const LOADER = [
  '(function (definitions) {',
  '  var cache = [];',
  '  function load(id) {',
  '    if (cache[id]) return cache[id].exports;',
  '    var module = { exports: {} };',
  '    var table = definitions[id][1];',
  '    cache[id] = module;',
  '    var require = function (specifier) {',
  '      if (!Object.prototype.hasOwnProperty.call(table, specifier)) throw new Error("Cannot find module \'" + specifier + "\'");',
  '      return load(table[specifier]);',
  '    };',
  '    try {',
  '      definitions[id][0].call(module.exports, module.exports, require, module);',
  '    } catch (error) {',
  '      delete cache[id];',
  '      throw error;',
  '    }',
  '    return module.exports;',
  '  }',
];

/**
 * @param {{ root?: string, entry?: string, entries?: Record<string, string> }} [options]  `root`: the engine folder (default
 *   engine/); `entry`: a path inside it; `entries`: instead of `entry`, several paths inside it by name, bundled as ONE module
 *   graph whose completion value is `{ <name>: <that entry's exports>, ... }` - so a module two of them require is one copy, as
 *   under Node (a module that keeps per-copy identity, such as context/request-scope.js's private marks, needs that)
 * @returns {{ code: string, sha256: string, modules: { id: number, path: string, bytes: number, line: number, requires: string[] }[] }}
 *   `line` is the bundle line where the module's own first line sits, so a bundle line maps back to `path:line`.
 */
function bundleEngine({ root = ENGINE_ROOT, entry = 'index.js', entries = null } = {}) {
  const absRoot = path.resolve(root);
  const realRoot = fs.realpathSync.native(absRoot);
  if (entries !== null && (typeof entries !== 'object' || Object.keys(entries).length === 0)) throw new TypeError('bundleEngine: entries must name at least one entry');
  const named = entries === null ? [[null, entry]] : Object.entries(entries);
  const starts = named.map(([name, one]) => {
    const refuseEntry = (message) => { throw new BundleError(one, message); };
    if (typeof one !== 'string') refuseEntry('an entry is a path inside the folder');
    return { name, first: admit(absRoot, realRoot, path.join(absRoot, ...checkEntrySpelling(one, refuseEntry)), `the entry '${one}'`, refuseEntry) };
  });
  const first = starts[0].first;
  const found = new Map(); // canonical path -> { rel, text, json, deps: Map(spec -> canonical path) }
  const queue = starts.map((start) => start.first);
  while (queue.length) {
    const { canonical: abs, rel } = queue.shift();
    if (found.has(abs)) continue;
    const text = normalize(fs.readFileSync(abs, 'utf8'));
    const record = { rel, text, json: abs.endsWith('.json'), deps: new Map() };
    found.set(abs, record);
    if (record.json) {
      try { JSON.parse(text); } catch (error) { throw new BundleError(rel, `not valid JSON (${error.message})`); }
      continue;
    }
    const { requires, problems } = scanModule(text, rel);
    if (problems.length) throw new BundleError(`${rel}:${problems[0].line}`, problems[0].message);
    for (const { spec, line } of requires) {
      const target = resolveSpec(absRoot, realRoot, path.join(absRoot, ...rel.split('/')), spec, `${rel}:${line}`);
      record.deps.set(spec, target.canonical);
      queue.push(target);
    }
  }
  const ordered = [...found.entries()].sort(([, a], [, b]) => byText(a.rel, b.rel));
  const idOf = new Map(ordered.map(([abs], id) => [abs, id]));
  const count = ordered.length;
  const parts = entries === null ? [
    `// The model-apps engine as one script (entry ${first.rel}, ${count} module${count === 1 ? '' : 's'}), made by scripts/host/bundle-engine.js.`,
    '// Evaluate it as a classic script: its completion value is the entry module\'s exports.',
    ...LOADER,
    `  return load(${idOf.get(first.canonical)});`,
  ] : [
    `// The model-apps engine as one script (entries ${starts.map((start) => start.first.rel).join(', ')}, ${count} module${count === 1 ? '' : 's'}), made by scripts/host/bundle-engine.js.`,
    '// Evaluate it as a classic script: its completion value is an object of each named entry module\'s exports.',
    ...LOADER,
    `  return { ${starts.map((start) => `${JSON.stringify(start.name)}: load(${idOf.get(start.first.canonical)})`).join(', ')} };`,
  ];
  parts.push('})([');
  let physical = parts.length;
  const modules = [];
  for (const [abs, record] of ordered) {
    const id = idOf.get(abs);
    const table = Object.fromEntries([...record.deps.entries()].sort(([a], [b]) => byText(a, b)).map(([spec, target]) => [spec, idOf.get(target)]));
    const body = record.json ? `module.exports = JSON.parse(${JSON.stringify(record.text)});` : record.text.replace(/\n$/, '');
    if (!record.json) compileModule(body, record.rel);
    modules.push({
      id,
      path: record.rel,
      bytes: Buffer.byteLength(record.text, 'utf8'),
      line: physical + 2,
      requires: [...new Set([...record.deps.values()].map((target) => found.get(target).rel))].sort(byText),
    });
    parts.push(`/* ${id}: ${record.rel} */ [function (exports, require, module) {`, body, `}, ${JSON.stringify(table)}]${id === count - 1 ? '' : ','}`);
    physical += 2 + body.split(/\n|\u2028|\u2029/).length; // V8 counts U+2028 and U+2029 as line ends too
  }
  parts.push(']);', '');
  const code = parts.join('\n');
  // And the whole script once, as a host will read it (each module compiled alone above, so a failure here is the loader's).
  compileModule(code, '(the bundle)');
  return { code, sha256: crypto.createHash('sha256').update(code, 'utf8').digest('hex'), modules };
}

function main(argv) {
  const args = {};
  for (let k = 0; k < argv.length; k += 2) {
    if (!['--out', '--entry', '--root'].includes(argv[k]) || argv[k + 1] === undefined) {
      process.stderr.write(`${USAGE}unknown or incomplete flag: ${argv[k]}\n`);
      return 2;
    }
    args[argv[k].slice(2)] = argv[k + 1];
  }
  if (!args.out) {
    process.stderr.write(USAGE);
    return 2;
  }
  let bundle;
  try {
    bundle = bundleEngine({ root: args.root, entry: args.entry });
  } catch (error) {
    if (!(error instanceof BundleError)) throw error;
    process.stderr.write(`bundle-engine: ${error.message}\n`);
    return 1;
  }
  const out = path.resolve(args.out);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, bundle.code);
  const count = bundle.modules.length;
  process.stdout.write(`sha256 ${bundle.sha256}  ${Buffer.byteLength(bundle.code, 'utf8')} bytes  ${count} module${count === 1 ? '' : 's'} -> ${out}\n`);
  return 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { bundleEngine, admit, BundleError, ENGINE_ROOT };
