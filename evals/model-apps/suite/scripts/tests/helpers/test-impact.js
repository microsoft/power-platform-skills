'use strict';
// The reference graph behind `run-tests.js --changed` (test-changed.js): which repository files each file can reach. An edge is
//   - a literal require / import / require.resolve specifier, at top level or inside a function (a lazy require runs when it is called);
//   - a path the code spells: path.join / path.resolve over literals and the roots below, a constant built that way, or a string
//     that names a file ('scripts/genpage.js', 'app-build.json') - how a test names the script it starts as a child process, the
//     preload it hands to it, and the fixture, golden or recording it reads;
//   - a folder that is not a code folder, named that way: every file under it (it is read by a computed name, or listed).
// It over-approximates on purpose: a reference is not a read, and a path that could be two files is taken for both. What it
// cannot see is a path assembled from values it does not have; test-changed.js names the files that no test reaches.
// Pure: the caller passes the repository's file names and a reader.

const path = require('node:path').posix;
const { tokenize, moduleSpecifiers } = require('./architecture.js');
const { LABELS } = require('./test-stamp.js');

const PLUGIN = 'plugins/model-apps';
const SUITE = 'evals/model-apps/suite';
const PCF = 'plugins/pcf';
// The names the suite and the plugins give their roots (helpers/plugin-root.js and the files that spell their own).
const rootsFor = (file) => {
  const plugin = file.startsWith(`${PCF}/`) || file.startsWith('evals/pcf/') ? PCF : PLUGIN;
  return { PLUGIN_ROOT: plugin, PLUGIN_DIR: plugin, TESTS_ROOT: SUITE, SUITE_ROOT: SUITE, TESTS_DIR: `${SUITE}/scripts/tests`, SORTED_TESTS_DIR: `${SUITE}/scripts/tests`, REPO_ROOT: '' };
};
// Folders of code. Naming one is how a path to a file in it starts, so it is not a reference to everything in it. A test that
// walks one (a guard over the whole tree) is picked by what it is, not by this graph (test-changed.js, treeReaders).
const CODE_FOLDERS = new Set([
  '', 'plugins', 'evals', 'evals/model-apps', 'shared', PLUGIN, `${PLUGIN}/scripts`, `${PLUGIN}/scripts/lib`, `${PLUGIN}/scripts/host`,
  `${PLUGIN}/engine`, `${PLUGIN}/hooks`, SUITE, `${SUITE}/scripts`, `${SUITE}/engine`, `${SUITE}/scripts/tests`, `${SUITE}/engine/tests`,
  `${SUITE}/scripts/tests/helpers`, ...LABELS.area.map((area) => `${SUITE}/scripts/tests/${area}`), 'evals/pcf', PCF, `${PCF}/scripts`,
  `${PCF}/scripts/lib`, `${PCF}/scripts/tests`, `${PCF}/scripts/tests/helpers`,
]);
const CODE = /\.(?:js|cjs|mjs)$/;
const VENDOR = /(?:^|\/)(?:vendor|_vendor-build)\//;
const EXTENSION = /\.(?:js|cjs|mjs|json|jsonl|md|txt|tsx?|xml|yml|yaml|zip|html|css|snap|resx)$/i;
// A file name alone ('index.js', 'package.json') that more files than this share names no one of them.
const SHARED_NAME_LIMIT = 4;

const isPunct = (tok, value) => !!tok && tok.type === 'punct' && tok.value === value;
const isLiteral = (tok) => !!tok && (tok.type === 'string' || (tok.type === 'template' && tok.simple));
const normal = (p) => {
  const out = path.normalize(p).replace(/\/+$/, '');
  return out === '.' ? '' : out;
};

function indexOfFiles(files) {
  const all = new Set(files);
  const folders = new Map();
  const bySuffix = new Map();
  const put = (map, key, value) => (map.get(key) || map.set(key, []).get(key)).push(value);
  for (const file of files) {
    const parts = file.split('/');
    for (let at = 0; at < parts.length; at += 1) put(bySuffix, parts.slice(at).join('/'), file);
    for (let at = 1; at < parts.length; at += 1) put(folders, parts.slice(0, at).join('/'), file);
  }
  return { all, folders, bySuffix };
}

// The files a repository-relative path names: the file, or everything under a data folder.
function filesAt(index, rel) {
  if (index.all.has(rel)) return [rel];
  if (CODE_FOLDERS.has(rel)) return [];
  return index.folders.get(rel) || [];
}

// The files a path tail names when its start is not known: every file it ends; for a tail of two or more segments that is no
// file, every data folder it ends.
function filesEnding(index, tail) {
  if (!tail) return [];
  const found = index.bySuffix.get(tail);
  if (found) return tail.includes('/') || found.length <= SHARED_NAME_LIMIT ? found : [];
  // The end of a code folder's name ('scripts/tests') is how a path into it goes on, not a data folder.
  if (!tail.includes('/') || [...CODE_FOLDERS].some((folder) => folder === tail || folder.endsWith(`/${tail}`))) return [];
  const out = [];
  for (const [folder, held] of index.folders) if (folder === tail || folder.endsWith(`/${tail}`)) out.push(...held);
  return out;
}

// A name that is only compared (`rel === 'scripts/run-tests.js'`, `file.endsWith('.json')`, `case 'x.js':`) is not read.
function isCompared(tokens, k) {
  const before = tokens[k - 1];
  if (!before) return false;
  if (before.value === 'case') return true;
  if (before.value === '=' && tokens[k - 2] && (tokens[k - 2].value === '=' || tokens[k - 2].value === '!')) return true;
  if (tokens[k + 1] && (tokens[k + 1].value === '=' || tokens[k + 1].value === '!') && tokens[k + 2] && tokens[k + 2].value === '=') return true;
  return isPunct(before, '(') && ['startsWith', 'endsWith', 'includes', 'indexOf'].includes(tokens[k - 2] && tokens[k - 2].value);
}

// The tokens of each argument of the call whose `(` is tokens[open], and the index of its `)`.
function argumentsOf(tokens, open) {
  const args = [[]];
  const depth = tokens[open].depth;
  let at = open + 1;
  for (; at < tokens.length && !(isPunct(tokens[at], ')') && tokens[at].depth === depth); at += 1) {
    if (isPunct(tokens[at], ',') && tokens[at].depth === depth + 1) args.push([]);
    else args[args.length - 1].push(tokens[at]);
  }
  if (!args[args.length - 1].length) args.pop();
  return { args, close: at };
}

const isPathCall = (tokens, k) => tokens[k].type === 'name' && tokens[k].value === 'path' && isPunct(tokens[k + 1], '.')
  && !!tokens[k + 2] && (tokens[k + 2].value === 'join' || tokens[k + 2].value === 'resolve') && isPunct(tokens[k + 3], '(');

// What a path expression names: { base, tail, open }. `base` is a repository-relative folder when the first part is known,
// else null; `tail` the literal segments after it; `open` whether a part that is not a literal follows (a computed name).
function pathValue(tokens, k, known, dir) {
  const { args, close } = argumentsOf(tokens, k + 3);
  let base = null;
  let tail = [];
  let open = false;
  args.forEach((arg, at) => {
    const [first] = arg;
    if (arg.length === 1 && isLiteral(first)) { if (!open) tail.push(first.value); return; }
    let value = null;
    if (arg.length === 1 && first.type === 'name') value = first.value === '__dirname' ? { base: dir, tail: [] } : known.get(first.value) || null;
    else if (arg.length > 3 && isPathCall(arg, 0)) value = pathValue(arg, 0, known, dir);
    if (value && at === 0) { base = value.base; tail = [...value.tail]; open = !!value.open; return; }
    if (at === 0) return;
    // A part that is not known: what follows it names a file under some folder, so keep only what follows.
    if (tail.length || base !== null) open = true;
    else tail = [];
  });
  return { base, tail, open, close };
}

function referencesOf(file, source, index) {
  const out = new Set();
  const dir = path.dirname(file) === '.' ? '' : path.dirname(file);
  const add = (list) => { for (const target of list) if (target !== file) out.add(target); };

  for (const { spec } of moduleSpecifiers(source)) {
    if (!spec.startsWith('.')) continue;
    const base = normal(path.join(dir, spec));
    const candidates = [base, `${base}.js`, `${base}.cjs`, `${base}.json`, `${base}/index.js`];
    const found = candidates.find((candidate) => index.all.has(candidate));
    // A target that is not there is a file this change deleted or renamed: keep every name it could have had.
    add(found ? [found] : candidates);
  }

  const tokens = tokenize(source);
  const known = new Map(Object.entries(rootsFor(file)).map(([name, base]) => [name, { base, tail: [] }]));
  const consumed = new Set();
  const refer = ({ base, tail, open }, at) => {
    const rel = tail.join('/');
    // `require(path.join(ROOT, 'scripts', 'host', 'name'))` names a module without its extension, as a specifier does.
    const required = !open && isPunct(tokens[at - 1], '(') && !!tokens[at - 2] && tokens[at - 2].value === 'require';
    const spelled = (name, held) => (required && ['', '.js', '.cjs', '.json', '/index.js'].map((end) => `${name}${end}`).find(held)) || name;
    if (base !== null) {
      const full = normal(path.join(base, rel));
      if (!open || !CODE_FOLDERS.has(full)) add(filesAt(index, spelled(full, (one) => index.all.has(one))));
      return;
    }
    const tailName = normal(rel).replace(/^(?:\.\.\/)+/, '');
    add(filesEnding(index, spelled(tailName, (one) => index.bySuffix.has(one))));
  };
  // `const X = path.join(...)` or `const X = __dirname`: what X names, for the paths built on it.
  const declared = new Set();
  for (let k = 0; k < tokens.length; k += 1) {
    if (tokens[k].value !== 'const' || !tokens[k + 1] || tokens[k + 1].type !== 'name' || !isPunct(tokens[k + 2], '=') || !tokens[k + 3]) continue;
    const name = tokens[k + 1].value;
    if (isPathCall(tokens, k + 3)) {
      const value = pathValue(tokens, k + 3, known, dir);
      known.set(name, value);
      declared.add(k + 1);
      for (let at = k + 3; at <= value.close; at += 1) consumed.add(at);
    }
  }
  for (let k = 0; k < tokens.length; k += 1) {
    const t = tokens[k];
    if (consumed.has(k)) continue;
    if (isPathCall(tokens, k)) {
      const value = pathValue(tokens, k, known, dir);
      refer(value, k);
      for (let at = k; at <= value.close; at += 1) consumed.add(at);
      continue;
    }
    if (t.type === 'name' && known.has(t.value) && !declared.has(k) && !isPunct(tokens[k - 1], '.') && !isPunct(tokens[k + 1], ':')) {
      refer(known.get(t.value), k);
      continue;
    }
    // A template head that starts a relative path: `./ports/${key}.js` reads something in that folder.
    if (t.type === 'template-head' && /^\.\.?\//.test(t.value) && t.value.endsWith('/')) { add(filesAt(index, normal(path.join(dir, t.value)))); continue; }
    // The rest of a path after a substitution: `${HOST}entity-provision.js`.
    if (t.type === 'template' && !t.simple && file.startsWith('evals/') && EXTENSION.test(t.value) && !/\s/.test(t.value)) { add(filesEnding(index, t.value.replace(/^\/+/, ''))); continue; }
    // A list of path parts joined later: ['..', '..', '.plugin', 'plugin.json'].
    if (isPunct(t, '[') && isLiteral(tokens[k + 1]) && isPunct(tokens[k + 2], ',')) {
      const parts = [];
      let at = k + 1;
      for (; isLiteral(tokens[at]); at += isPunct(tokens[at + 1], ',') ? 2 : 1) parts.push(tokens[at].value);
      const last = parts[parts.length - 1];
      if (isPunct(tokens[at], ']') && parts.length > 1 && EXTENSION.test(last) && parts.slice(0, -1).every((part) => !EXTENSION.test(part))) {
        refer({ base: null, tail: parts.filter((part) => part !== '..' && part !== '.'), open: false });
        for (let done = k; done <= at; done += 1) consumed.add(done);
      }
      continue;
    }
    // A pattern over test file names (`/^configuration-foldb-pins.*\.test\.js$/`) is how a test picks other test files to run.
    if (t.type === 'regex' && file.startsWith(`${SUITE}/`) && t.value.startsWith('/^') && /\\\.test\\\.js\$\/[a-z]*$/.test(t.value)) {
      const pattern = new RegExp(t.value.slice(1, t.value.lastIndexOf('/')));
      add([...index.all].filter((one) => one.startsWith(`${SUITE}/scripts/tests/`) && pattern.test(path.basename(one))));
      continue;
    }
    if (!isLiteral(t) || t.value.length > 260 || /[\s*<>|"]/.test(t.value) || isCompared(tokens, k)) continue;
    const value = t.value.split('\\\\').join('/');
    if (/^\.\.?\//.test(value)) { add(filesAt(index, normal(path.join(dir, value)))); continue; }
    // In the plugin's own code a bare name is a label or a message; it reads a file through a path call, seen above.
    if (file.startsWith(`${PLUGIN}/`) || !EXTENSION.test(value)) continue;
    const own = normal(path.join(dir, value));
    add(index.all.has(own) ? [own] : filesEnding(index, value));
  }
  // A suite file that writes '.test.js' and a test's name without it (`SUITES = ['configuration-fold-pins']`) runs that test.
  if (file.startsWith(`${SUITE}/`) && source.includes('.test.js')) {
    for (const token of tokens) {
      if (token.type !== 'string' || !/^[\w-]+-[\w-]+$/.test(token.value)) continue;
      for (const named of index.bySuffix.get(`${token.value}.test.js`) || []) if (named.startsWith(`${SUITE}/`) && named !== file) out.add(named);
    }
  }
  return out;
}

// The first item of a list written in place, `[script, ...]`; anything else is the list's name, not known.
function firstItem(tokens) {
  if (!isPunct(tokens[0], '[')) return tokens;
  const inner = tokens[0].depth + 1;
  const end = tokens.findIndex((tok, at) => at && ((isPunct(tok, ',') && tok.depth === inner) || (isPunct(tok, ']') && tok.depth < inner)));
  return tokens.slice(1, end < 0 ? tokens.length : end);
}

// The calls that read a file or a folder, or ask whether one is there.
const READS = new Set(['readFileSync', 'readFile', 'readdirSync', 'readdir', 'opendirSync', 'opendir', 'openSync', 'createReadStream', 'cpSync', 'cp',
  'copyFileSync', 'copyFile', 'existsSync', 'statSync', 'lstatSync', 'accessSync', 'globSync', 'glob']);
const STARTS = new Set(['spawn', 'spawnSync', 'execFile', 'execFileSync', 'fork']);

// Why `source`, the text of `file`, reads the repository in a way the graph does not show, or null. A path the graph does not
// have the parts of counts, whatever it turns out to name: what is not known is run (test-changed.js).
function unshownRead(file, source) {
  const tokens = tokenize(source);
  const dir = path.dirname(file);
  const known = new Map(Object.entries(rootsFor(file)).map(([name, base]) => [name, { base, tail: [] }]));
  const given = (arg) => {
    if (arg.length === 1) return isLiteral(arg[0]) || arg[0].value === '__dirname' || arg[0].value === '__filename' || known.has(arg[0].value);
    return arg.length > 3 && isPathCall(arg, 0) && argumentsOf(arg, 3).args.every(given);
  };
  for (let k = 0; k < tokens.length; k += 1) {
    if (tokens[k].value === 'const' && tokens[k + 1]?.type === 'name' && isPunct(tokens[k + 2], '=') && tokens[k + 3] && isPathCall(tokens, k + 3)
      && argumentsOf(tokens, k + 6).args.every(given)) known.set(tokens[k + 1].value, pathValue(tokens, k + 3, known, dir));
  }
  let asksGit = false;
  for (let k = 0; k < tokens.length; k += 1) {
    const t = tokens[k];
    if (t.type === 'string' && (/^git\b[^\n]*\b(?:ls-files|grep)\b/.test(t.value) || t.value === 'ls-files')) asksGit = true;
    if (t.type === 'string' && t.value === 'grep' && tokens.some((one) => one.type === 'string' && one.value === 'git')) asksGit = true;
    if (t.type !== 'name') continue;
    // `__dirname + '/x/' + name`, `${PLUGIN_ROOT}/${rel}`: a repository path put together as a string.
    if ((t.value === '__dirname' || t.value in rootsFor(file)) && (isPunct(tokens[k + 1], '+') || ['template-head', 'template-middle'].includes(tokens[k - 1]?.type))) return 'puts together a repository path';
    const open = t.value === 'require' && isPunct(tokens[k + 1], '.') && tokens[k + 2]?.value === 'resolve' ? k + 3 : k + 1;
    if ((READS.has(t.value) || t.value === 'require' || STARTS.has(t.value)) && isPunct(tokens[open], '(')) {
      const { args } = argumentsOf(tokens, open);
      // A started script is `fork`'s first argument, else the first item of the list after the program: spawn(node, [script, ...]).
      const first = STARTS.has(t.value) && t.value !== 'fork' ? args[1] && firstItem(args[1]) : args[0];
      if (first?.length && !given(first)) return t.value === 'require' ? 'requires a module it computes' : STARTS.has(t.value) ? 'starts a script it computes' : 'reads a path it computes';
    }
    if (isPathCall(tokens, k)) {
      const value = pathValue(tokens, k, known, dir);
      if (value.open && value.base !== null && CODE_FOLDERS.has(normal(path.join(value.base, value.tail.join('/'))))) return 'computes a path into the code';
    }
  }
  return asksGit ? 'lists or searches files with git' : null;
}

// Map file -> the files it refers to. `files` are repository-relative posix names; `read(file)` answers a file's text.
function buildGraph(files, read) {
  const index = indexOfFiles(files);
  const graph = new Map();
  for (const file of files) graph.set(file, CODE.test(file) && !VENDOR.test(file) ? referencesOf(file, read(file), index) : new Set());
  return graph;
}

// Map file -> the files that refer to it.
function reverse(graph) {
  const out = new Map();
  for (const [from, targets] of graph) {
    for (const to of targets) (out.get(to) || out.set(to, []).get(to)).push(from);
  }
  return out;
}

// Breadth first from the changed files: Map file -> { distance, via }, where `via` is the next file towards the change.
function distances(reversed, changed) {
  const out = new Map();
  let ring = [];
  for (const file of changed) { out.set(file, { distance: 0, via: null }); ring.push(file); }
  for (let distance = 1; ring.length; distance += 1) {
    const next = [];
    for (const file of ring) {
      for (const from of reversed.get(file) || []) {
        if (out.has(from)) continue;
        out.set(from, { distance, via: file });
        next.push(from);
      }
    }
    ring = next;
  }
  return out;
}

module.exports = { PLUGIN, SUITE, buildGraph, reverse, distances, unshownRead };
