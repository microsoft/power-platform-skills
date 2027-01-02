'use strict'; // @test area=architecture layer=unit kind=guard
// The write permission's graph (plugins/model-apps/engine/transport/write-outcome.js). After a change set that creates a new table's
// ordinary columns fails, the build may create the columns one at a time, read the table's columns once, or send the change set again -
// only in an invocation that holds a write permission, and only a stock apply composition mints one: the build command line's apply and
// runBuildCommand's (scripts/build-model-app.js), provision-entities.js --apply, and the Node engine host's app.build with its own
// defaults (scripts/host/build-apply-node.js). These tests pin every place the permission is minted, handed on, privately installed and
// checked, by an exact allow-list of the files that name each of its parts and how often, read from tokens (a name in a comment or a
// string is not a site). A new site, a re-export, a new composition root or a decision that does not go through the check fails here.
//
// One exception is named, and is kept as it was: createNodeEngine({ defaults: true, tokens }) - the engine host given the caller's own
// token source - keeps the fallback it has today, so `tokens` is not among the ports whose presence makes a composition unauthorized.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const arch = require('../helpers/architecture');
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');

const REPO = path.resolve(PLUGIN_ROOT, '..', '..');
const TREES = ['plugins/model-apps', 'plugins/pcf', 'evals/model-apps', 'evals/pcf'];
const SELF = path.relative(REPO, __filename).split(path.sep).join('/');
const SKIP = new Set(['node_modules', '.git']);
const MA = 'plugins/model-apps/';
const SUITE = 'evals/model-apps/suite/scripts/tests/';

const sources = (() => {
  const out = new Map();
  for (const tree of TREES) {
    for (const file of arch.listSources(path.join(REPO, tree), SKIP)) {
      const rel = path.relative(REPO, file).split(path.sep).join('/');
      if (rel !== SELF) out.set(rel, fs.readFileSync(file, 'utf8'));
    }
  }
  return out;
})();
const tokensOf = new Map();
const tokens = (rel) => {
  if (!tokensOf.has(rel)) tokensOf.set(rel, tokenized(sources.get(rel)));
  return tokensOf.get(rel);
};
const source = (rel) => {
  assert.ok(sources.has(rel), `${rel} is in the tree`);
  return sources.get(rel);
};

// Each part of the permission, with every file that names it in code and how many times. The plugin's sites, then the suite's.
const SITES = Object.freeze({
  // The proof: a private field of a class no other module can construct.
  'WritePermission': { [`${MA}engine/transport/write-outcome.js`]: 5 },
  // Minted: by permitWrites, and by provision-entities.js --apply for the two sessions it makes and keeps to itself.
  'mintWritePermission': { [`${MA}engine/transport/write-outcome.js`]: 3, [`${MA}scripts/provision-entities.js`]: 1 },
  // Put on the engine input of a build root a stock composition makes: the command line's and runBuildCommand's apply, the engine host's.
  'permitWrites': { [`${MA}engine/transport/write-outcome.js`]: 2, [`${MA}scripts/build-model-app.js`]: 1, [`${MA}scripts/host/build-apply-node.js`]: 1 },
  // Read off that input by the engine command's root alone.
  'inputPermission': { [`${MA}engine/transport/write-outcome.js`]: 2, [`${MA}engine/build/apply-root.js`]: 1 },
  // The input's key. The suite's host fixture only REMOVES it, when a test watches the SDKs the bases make.
  'WRITE_PERMISSION': { [`${MA}engine/transport/write-outcome.js`]: 4, [`${SUITE}helpers/engine-host-fixture.js`]: 2 },
  // Installed once on a session: by the build root on the two bases it made, and by provision-entities.js on its own two sessions.
  'INSTALL_WRITE_PERMISSION': {
    [`${MA}engine/transport/write-outcome.js`]: 2, [`${MA}engine/transport/sdk-session.js`]: 3, [`${MA}engine/transport/sdk-facade.js`]: 2,
    [`${MA}engine/build/apply-root-leases.js`]: 1, [`${MA}scripts/provision-entities.js`]: 2,
  },
  // Handed on to the views the engine derives over its own layers (the build's `bind(t, 'dataverse')`). The route oracle's recorder
  // observes that derivation where it observes `withTransport`; it calls the session's own, and mints, installs and holds nothing.
  'AUTHORIZED_VIEW': {
    [`${MA}engine/features/app/app-sent-record.js`]: 3,
    [`${SUITE}build/unfinished-app-build.test.js`]: 2,
    [`${MA}engine/transport/write-outcome.js`]: 2, [`${MA}engine/transport/sdk-session.js`]: 3, [`${MA}engine/transport/sdk-facade.js`]: 3,
    [`${MA}engine/build/apply-root-leases.js`]: 1, [`${SUITE}helpers/route-oracle-recorder.js`]: 3,
  },
  'holdsWritePermission': { [`${MA}engine/transport/write-outcome.js`]: 2, [`${MA}engine/transport/sdk-session.js`]: 2 },
  // Checked: by the session before it hands a change set's dispatch a receipt, and by the change set's recorder when it seals. The
  // decision controls' harness is the one test file that substitutes it.
  'writeAuthorized': {
    [`${MA}engine/transport/write-outcome.js`]: 2, [`${MA}engine/transport/sdk-session.js`]: 2, [`${MA}engine/transport/dataverse-requests.js`]: 1,
    [`${SUITE}helpers/authorized-decision-graph.js`]: 1,
  },
  // The public withTransport's view holds none.
  'NONE_HELD': { [`${MA}engine/transport/sdk-session.js`]: 2 },
  // The dispatch receipt's key: the plugin's HTTP client (and PCF's byte copy of it) and the session that carries it.
  'DISPATCH_RECEIPT': { [`${MA}engine/transport/send-hooks.js`]: 3, [`${MA}engine/transport/sdk-session.js`]: 2, 'plugins/pcf/engine/transport/send-hooks.js': 3 },
});

function sitesOf(name) {
  const found = {};
  for (const rel of sources.keys()) {
    let count = 0;
    for (const t of tokens(rel)) if (t.type === 'name' && t.value === name) count += 1;
    if (count) found[rel] = count;
  }
  return found;
}

test('every part of the write permission is named only at its pinned sites, as often as pinned', () => {
  for (const [name, expected] of Object.entries(SITES)) assert.deepEqual(sitesOf(name), expected, name);
});

test('the permission is minted at the four stock apply roots and nowhere else', () => {
  // Roots 1 and 3: the command line's apply and the exported runBuildCommand's both run commandRunnerOf's apply, over this module's own host.
  const build = source(`${MA}scripts/build-model-app.js`);
  assert.equal(build.split("applyPortsOf((made) => host.make(require('../engine/transport/write-outcome.js').permitWrites(made)), commandLine)").length, 2, 'commandRunnerOf');
  // Root 2: provision-entities.js mints for --apply only, and installs on the two sessions makeSdk made (makeSdk is not exported).
  const provision = source(`${MA}scripts/provision-entities.js`);
  assert.ok(provision.includes('if (apply === true) { const w = require(\'../engine/transport/write-outcome.js\'), held = w.mintWritePermission();'), 'makeSdk');
  assert.ok(provision.includes('await makeSdk(env, input, opts.apply);'), 'main');
  assert.match(provision, /module\.exports = \{ provisionEntities \};/);
  // Root 4: the engine host's apply ports, the stock composition's only.
  const node = source(`${MA}scripts/host/build-apply-node.js`);
  assert.ok(node.includes("const stockEngineMake = (made) => engineMake(require('../../engine/transport/write-outcome.js').permitWrites(made));"));
  assert.ok(node.includes("applyPortsOver(hostApplyCaptures, stderrReport, key ? stockEngineMake : engineMake)"));
});

test('the engine host is the stock composition only when the caller gave no port of its own - its token source is the one named exception', () => {
  const core = source(`${MA}scripts/host/engine-node-core.js`);
  const line = 'const stock = filled !== null && [ownLegacy, ownEnvironment, ownFiles, ownJournal].every((own) => own === undefined);';
  assert.equal(core.split(line).length, 2, 'the stock test, once');
  // The named exception: `tokens` is not in that list, so createNodeEngine({ defaults: true, tokens }) keeps its fallback.
  assert.doesNotMatch(line, /tokens/);
  // `stock` reaches only the two default factories that make app.build's ports.
  assert.equal(core.split('filled.environment(stock)').length, 2);
  assert.equal(core.split('filled.files(stock)').length, 2);
});

test('nothing re-exports the permission or a session module whole', () => {
  // A module that requires write-outcome.js or sdk-session.js takes named members (`const { a } = require(...)` or `require(...).a`);
  // the two that bind the whole module keep it in a local.
  const whole = [];
  for (const rel of sources.keys()) {
    const t = tokens(rel);
    for (let k = 0; k + 3 < t.length; k++) {
      if (t[k].type !== 'name' || t[k].value !== 'require' || t[k + 1].value !== '(' || t[k + 2].type !== 'string' || t[k + 3].value !== ')') continue;
      if (!/(^|\/)(write-outcome|sdk-session)\.js$/.test(t[k + 2].value)) continue;
      const after = t[k + 4] && t[k + 4].value;
      if (after === '.' || (t[k - 1] && t[k - 1].value === '=' && t[k - 2] && t[k - 2].value === '}')) continue;
      whole.push(`${rel} ${t[k - 2] && t[k - 2].value} ${t[k - 1] && t[k - 1].value} ${after}`);
    }
  }
  assert.deepEqual(whole.sort(), [
    `${MA}engine/transport/sdk-facade.js keys = ;`,
    `${MA}scripts/provision-entities.js w = ,`,
  ]);
});

test('the checks stand where the fallback is decided', () => {
  const session = source(`${MA}engine/transport/sdk-session.js`);
  // The public withTransport's view holds none; the engine's own derivation keeps the session's.
  assert.ok(session.includes('const NONE_HELD = () => null;'));
  // Nor is a publish made through it heard as the session's (`heard` false); the engine's own derivation keeps what its view hears.
  assert.ok(session.includes('withTransport: (wrap) => transportView(sessionLike, over, client, clients, wrap, NONE_HELD, false),'));
  assert.ok(session.includes('Object.defineProperty(sessionView, AUTHORIZED_VIEW, { value: (wrap) => transportView(sessionLike, over, client, clients, wrap, held, heard) });'));
  assert.ok(session.includes('const dispatch = heard ? bind(held()) : null;'));
  // The receipt is carried only under the verdict; the installer takes one permission, once.
  assert.ok(session.includes('const granted = writeAuthorized(authority);'));
  assert.ok(session.includes('if (exact && granted) args[2] = { ...args[2], [DISPATCH_RECEIPT]:'));
  assert.ok(session.includes("if (permission !== null || !holdsWritePermission(minted)) throw new TypeError("));
  // The view a caller is handed by the SDK facade derives through the session's public withTransport.
  const facade = source(`${MA}engine/transport/sdk-facade.js`);
  assert.ok(facade.includes('withTransport: (wrap) => flat(view.withTransport(wrap), keys),'));
  // The recorder seals what the verdict said of the permission it was bound with, or the refusing lease's.
  const requests = source(`${MA}engine/transport/dataverse-requests.js`);
  assert.ok(requests.includes("granted: require('./write-outcome.js').writeAuthorized(bound ? held : isRecord(refusal) ? refusal.authority : null)"));
  // Every outcome of decideBatch goes through `out`, which turns any fallback into a keyed read unless the evidence is granted.
  const decision = source(`${MA}engine/features/tables/lost-table-read-back.js`);
  assert.ok(decision.includes("const granted = valid && (evidence.granted === true || evidence.handed === false);"));
  assert.ok(decision.includes("Object.freeze(granted || kind === 'ended' || kind === 'keyed' ? { kind, wording, said, lag } : { kind: 'keyed', wording: 'said', said, lag: null })"));
  const t = tokens(`${MA}engine/features/tables/lost-table-read-back.js`);
  const start = t.findIndex((x, k) => x.value === 'function' && t[k + 1].value === 'decideBatch');
  assert.ok(start > 0, 'decideBatch');
  let depth = 0;
  let end = start;
  for (let k = start; k < t.length; k++) {
    if (t[k].value === '{') depth += 1;
    if (t[k].value === '}') { depth -= 1; if (depth === 0) { end = k; break; } }
  }
  // Each `return` of decideBatch, to its `;`: every one calls `out`, and none builds an outcome of its own (`{`, Object.freeze).
  const returns = [];
  for (let k = start; k < end; k++) {
    if (t[k].type !== 'name' || t[k].value !== 'return') continue;
    let j = k + 1;
    while (j < end && !(t[j].value === ';' && t[j].depth === t[k].depth)) j += 1;
    returns.push(t.slice(k + 1, j));
  }
  assert.ok(returns.length >= 10, `decideBatch returns ${returns.length} times`);
  for (const r of returns) {
    const said = r.map((x) => x.value).join(' ');
    assert.ok(r.some((x) => x.type === 'name' && x.value === 'out'), `a decideBatch outcome not through out: ${said}`);
    assert.ok(!r.some((x) => x.value === '{' || x.value === 'Object' || x.value === 'freeze'), `a decideBatch outcome built in place: ${said}`);
  }
  assert.equal(t.slice(start, end).filter((x) => x.value === 'freeze').length, 1, 'only `out` freezes an outcome');
  // The evidence's verdict is read only by decideBatch; decideBatch is called only beside it (and by the settlement tests).
  assert.deepEqual(Object.keys(sitesOf('decideBatch')).sort(), [`${MA}engine/features/tables/lost-table-read-back.js`, `${SUITE}build/metadata-create-settlement.test.js`].sort());
  const reads = [...sources.keys()].filter((rel) => rel.startsWith(MA) && tokens(rel).some((x, k) => x.value === 'granted' && k > 0 && tokens(rel)[k - 1].value === '.'));
  assert.deepEqual(reads, [`${MA}engine/features/tables/lost-table-read-back.js`]);
});

test('a copy, a wrapper or the shape of a permission is no permission', () => {
  const w = require(path.join(PLUGIN_ROOT, 'engine', 'transport', 'write-outcome.js'));
  const held = w.mintWritePermission();
  assert.equal(w.writeAuthorized(held), true);
  assert.ok(Object.isFrozen(held));
  for (const copy of [{ ...held }, Object.create(held), new Proxy(held, {}), JSON.parse(JSON.stringify(held)), null, undefined, true, {}]) {
    assert.equal(w.writeAuthorized(copy), false);
    assert.equal(w.inputPermission({ [w.WRITE_PERMISSION]: copy }), null);
  }
  // The input's key is unregistered: the same description does not reach it.
  assert.notEqual(Symbol.for(w.WRITE_PERMISSION.description), w.WRITE_PERMISSION);
  assert.equal(w.inputPermission({ [Symbol.for('write permission')]: held }), null);
  assert.equal(w.inputPermission(w.permitWrites({ a: 1 })) !== null, true);
  for (const key of [w.WRITE_PERMISSION, w.INSTALL_WRITE_PERMISSION, w.AUTHORIZED_VIEW]) assert.equal(Symbol.keyFor(key), undefined);
});

// The permission's graph, read from tokens: every module that loads write-outcome.js, sdk-session.js or build-apply-node.js and what
// it takes from it, and every production place an authority operation is declared, called, referenced or exported.
// Tokens by source text, so the graph of an edited copy of the tree re-reads only the file that was edited.
const byText = new Map();
const tokenized = (src) => { if (!byText.has(src)) byText.set(src, arch.tokenize(src)); return byText.get(src); };
const isP = (x, v) => !!x && x.type === 'punct' && x.value === v;
const openerOf = (t, k) => { for (let j = k - 1; j >= 0; j--) if (t[j].type === 'punct' && '([{'.includes(t[j].value) && t[j].depth === t[k].depth - 1) return j; return -1; };
const closerOf = (t, o) => { for (let k = o + 1; k < t.length; k++) if (t[k].type === 'punct' && ')]}'.includes(t[k].value) && t[k].depth === t[o].depth) return k; return t.length - 1; };
const matchOpen = (t, c) => { for (let j = c - 1; j >= 0; j--) if (isP(t[j], '{') && t[j].depth === t[c].depth) return j; return -1; };
const text = (t, a, b) => t.slice(a, b).map((x) => x.value).join('');
function calleeStart(t, o) {
  if (!isP(t[o], '(') || !t[o - 1] || t[o - 1].type !== 'name') return -1;
  let j = o - 1;
  while (isP(t[j - 1], '.') && t[j - 2] && t[j - 2].type === 'name') j -= 2;
  return j;
}
// The call a token is an argument of, climbed through enclosing calls up to the first `require(...)` or `load(...)` (a path is often
// built by a call inside the loader's): [start, end] of that call, or null outside any.
const LOADERS = new Set(['require', 'load']);
function callAround(t, k) {
  let [start, end] = [k, k];
  for (;;) {
    const o = openerOf(t, start);
    const s = o < 0 ? -1 : calleeStart(t, o);
    if (s < 0) break;
    [start, end] = [s, closerOf(t, o)];
    if (LOADERS.has(t[o - 1].value)) break;
  }
  return start === k ? null : [start, end];
}
const keysOf = (t, open) => {
  if (open < 0) return ['?'];
  const out = [];
  for (let k = open + 1; k < closerOf(t, open); k++) if (t[k].depth === t[open].depth + 1 && t[k].type === 'name' && (k === open + 1 || isP(t[k - 1], ','))) out.push(t[k].value);
  return out;
};
// What the expression [start, end] - the module, or its path - is bound to: `.member`, `{ destructured }`, a local (then every use of
// it, the same way), a spread, or anything else, spelled by its neighbours.
function bound(t, start, end, depth) {
  const [after, before, before2] = [t[end + 1], t[start - 1], t[start - 2]];
  if (isP(after, '.') && t[end + 2] && t[end + 2].type === 'name') return [`.${t[end + 2].value}`];
  if (isP(before, '=') && isP(before2, '}')) return [`{${keysOf(t, matchOpen(t, start - 2)).join(',')}}`];
  if (isP(before, '=') && before2 && before2.type === 'name') return [`${before2.value} = ${usesOf(t, before2.value, start - 2, depth).join(' ') || '(unused)'}`];
  if (isP(before, '...')) return ['...'];
  return [`other(${before ? before.value : ''} _ ${after ? after.value : ''})`];
}
function usesOf(t, name, decl, depth) {
  if (depth > 3) return ['(deep)'];
  const out = [];
  for (let j = 0; j < t.length; j++) {
    if (j === decl || t[j].type !== 'name' || t[j].value !== name || isP(t[j - 1], '.')) continue;
    const next = t[j + 1];
    if (isP(next, ':') && (isP(t[j - 1], '{') || isP(t[j - 1], ','))) continue; // an object key of the same spelling
    if (isP(next, '.') && t[j + 2] && t[j + 2].type === 'name') out.push(`.${t[j + 2].value}`);
    else if (isP(t[j - 1], '=') && isP(t[j - 2], '}')) out.push(`{${keysOf(t, matchOpen(t, j - 2)).join(',')}}`);
    else if (isP(t[j - 1], '...')) out.push('...');
    else {
      const around = callAround(t, j);
      if (around) out.push(`${text(t, around[0], openerOf(t, j))}(${name})→${bound(t, around[0], around[1], depth + 1).join(' ')}`);
      else out.push(`use(${t[j - 1] ? t[j - 1].value : ''} _ ${next ? next.value : ''})`);
    }
  }
  return out;
}
const MODULES = { 'write-outcome': /(^|[/\\])write-outcome(\.js)?$/, 'sdk-session': /(^|[/\\])sdk-session(\.js)?$/, 'build-apply-node': /(^|[/\\])build-apply-node(\.js)?$/ };
function importsOf(srcs) {
  const out = [];
  for (const [rel, src] of srcs) {
    const t = tokenized(src);
    for (let k = 0; k < t.length; k++) {
      const mod = t[k].type === 'string' && Object.keys(MODULES).find((m) => MODULES[m].test(t[k].value));
      if (!mod) continue;
      const around = callAround(t, k);
      if (around) out.push(`${rel} ${mod} ${bound(t, around[0], around[1], 0).join(' ')}`);
      else if (isP(t[k - 1], '=') && t[k - 2] && t[k - 2].type === 'name') out.push(`${rel} ${mod} path ${t[k - 2].value} = ${usesOf(t, t[k - 2].value, k - 2, 0).join(' ')}`);
      else out.push(`${rel} ${mod} text(${t[k - 1] ? t[k - 1].value : ''} _ ${t[k + 1] ? t[k + 1].value : ''})`);
    }
  }
  return out.sort();
}
// An import is authority-bearing when it takes a part of the permission or nodeApplyPorts by name, or binds the module (or its path)
// in any way other than by named members. One that takes only unrelated names (causeChain, outcomeUnknown, openSdkSession...) is not.
const AUTHORITY = /\b(WritePermission|mintWritePermission|permitWrites|inputPermission|holdsWritePermission|writeAuthorized|WRITE_PERMISSION|INSTALL_WRITE_PERMISSION|AUTHORIZED_VIEW|nodeApplyPorts)\b/;
const authorityImports = (srcs) => importsOf(srcs).filter((e) => AUTHORITY.test(e) || !/^\S+ \S+ (\{[^}]*\}|\.\w+)$/.test(e));
const OPS = ['WritePermission', 'mintWritePermission', 'permitWrites', 'inputPermission', 'holdsWritePermission', 'writeAuthorized', 'WRITE_PERMISSION',
  'INSTALL_WRITE_PERMISSION', 'AUTHORIZED_VIEW', 'nodeApplyPorts', 'stockEngineMake', 'applyForwarders', 'defaultEnvironment', 'defaultFiles'];
// `stock`, the engine host's selection of the stock composition, is followed through the three modules that carry it to nodeApplyPorts.
const STOCK_FILES = /^plugins\/model-apps\/scripts\/host\/(build-apply-node|engine-node-core|engine-node-host)\.js$/;
function opsOf(srcs) {
  const out = {};
  for (const [rel, src] of srcs) {
    if (!rel.startsWith('plugins/')) continue;
    const t = tokenized(src);
    for (let k = 0; k < t.length; k++) {
      if (t[k].type !== 'name' || !(OPS.includes(t[k].value) || (t[k].value === 'stock' && STOCK_FILES.test(rel)))) continue;
      const [prev, next, o] = [t[k - 1], t[k + 1], openerOf(t, k)];
      let form;
      if (prev && (prev.value === 'function' || prev.value === 'class' || ((prev.value === 'const' || prev.value === 'let') && isP(next, '=')))) form = 'decl';
      else if (isP(t[o], '{') && text(t, Math.max(0, o - 4), o) === 'module.exports=') form = 'export';
      else if (isP(next, '(')) form = `call(${t.slice(k + 2, closerOf(t, k + 1)).map((x) => x.value).join(' ')})`;
      else {
        const s = o < 0 ? -1 : calleeStart(t, o);
        form = `ref(${prev ? prev.value : ''} _ ${next ? next.value : ''})${s < 0 ? '' : ` in ${text(t, s, o)}()`}`;
      }
      ((out[t[k].value] = out[t[k].value] || {})[rel] = out[t[k].value][rel] || []).push(form);
    }
  }
  return out;
}

// Every production declaration, call, reference and export of an authority operation, by file, in source order.
const OPS_PINNED = Object.freeze({
  AUTHORIZED_VIEW: {
    [`${MA}engine/build/apply-root-leases.js`]: ['ref(. _ ])'],
    [`${MA}engine/features/app/app-sent-record.js`]: ['ref({ _ })', 'ref([ _ ])', 'ref([ _ ])'],
    [`${MA}engine/transport/sdk-facade.js`]: ['ref(, _ })', 'ref(, _ ,) in Object.defineProperty()', 'ref([ _ ])'],
    [`${MA}engine/transport/sdk-session.js`]: ['ref(, _ })', 'ref(, _ ,) in Object.defineProperty()', 'export'],
    [`${MA}engine/transport/write-outcome.js`]: ['decl', 'export'],
  },
  INSTALL_WRITE_PERMISSION: {
    [`${MA}engine/build/apply-root-leases.js`]: ['ref(. _ ])'],
    [`${MA}engine/transport/sdk-facade.js`]: ['ref(. _ ,) in Object.defineProperty()', 'ref(. _ ])'],
    [`${MA}engine/transport/sdk-session.js`]: ['ref(, _ ,)', 'ref(, _ ,) in Object.defineProperty()', 'export'],
    [`${MA}engine/transport/write-outcome.js`]: ['decl', 'export'],
    [`${MA}scripts/provision-entities.js`]: ['ref(. _ ])', 'ref(. _ ])'],
  },
  WRITE_PERMISSION: {
    [`${MA}engine/transport/write-outcome.js`]: ['decl', 'ref([ _ ])', 'ref([ _ ])', 'export'],
  },
  // The proof's class: declared, constructed once (by the mint) and checked, inside its own module only.
  WritePermission: {
    [`${MA}engine/transport/write-outcome.js`]: ['decl', 'call()', 'ref(> _ .)', 'ref(> _ .)', 'ref(return _ .)'],
  },
  applyForwarders: {
    [`${MA}scripts/host/engine-node-host.js`]: ['call(files , stock)', 'decl', 'call(environment , stock)'],
  },
  defaultEnvironment: {
    [`${MA}scripts/host/engine-node-host.js`]: ['decl', 'ref(: _ ,)'],
  },
  defaultFiles: {
    [`${MA}scripts/host/engine-node-host.js`]: ['decl', 'ref(: _ ,)'],
  },
  holdsWritePermission: {
    [`${MA}engine/transport/sdk-session.js`]: ['ref(, _ ,)', 'call(minted)'],
    [`${MA}engine/transport/write-outcome.js`]: ['decl', 'export'],
  },
  inputPermission: {
    [`${MA}engine/build/apply-root.js`]: ['call(input)'],
    [`${MA}engine/transport/write-outcome.js`]: ['decl', 'export'],
  },
  mintWritePermission: {
    [`${MA}engine/transport/write-outcome.js`]: ['decl', 'call()', 'export'],
    [`${MA}scripts/provision-entities.js`]: ['call()'],
  },
  // Called once, by the engine host's forwarders, with the stock selection; exported only by its module.
  nodeApplyPorts: {
    [`${MA}scripts/host/build-apply-node.js`]: ['decl', 'export'],
    [`${MA}scripts/host/engine-node-host.js`]: ['call(stock = = = true)'],
  },
  permitWrites: {
    [`${MA}engine/transport/write-outcome.js`]: ['decl', 'export'],
    [`${MA}scripts/build-model-app.js`]: ['call(made)'],
    [`${MA}scripts/host/build-apply-node.js`]: ['call(made)'],
  },
  // The stock selection: decided once in engine-node-core.js (beside an unrelated local of the same name in its verify checks), handed
  // only to the two default factories, through applyForwarders to nodeApplyPorts, where it picks stockEngineMake.
  stock: {
    [`${MA}scripts/host/build-apply-node.js`]: ['ref(( _ =) in nodeApplyPorts()', 'ref(= _ =)'],
    [`${MA}scripts/host/engine-node-core.js`]: ['decl', 'ref(( _ )) in STOCK_VERIFY_CHECKS.add()', 'ref(return _ ;)', 'decl', 'ref(( _ )) in filled.environment()', 'ref(( _ )) in filled.files()'],
    [`${MA}scripts/host/engine-node-host.js`]: ['ref(( _ )) in defaultFiles()', 'ref(, _ )) in applyForwarders()', 'ref(, _ )) in applyForwarders()', 'ref(( _ =) in nodeApplyPorts()', 'ref(( _ )) in defaultEnvironment()', 'ref(, _ )) in applyForwarders()'],
  },
  stockEngineMake: {
    [`${MA}scripts/host/build-apply-node.js`]: ['decl', 'ref(? _ :) in applyPortsOver()'],
  },
  writeAuthorized: {
    [`${MA}engine/transport/dataverse-requests.js`]: ['call(bound ? held : isRecord ( refusal ) ? refusal . authority : null)'],
    [`${MA}engine/transport/sdk-session.js`]: ['ref(, _ ,)', 'call(authority)'],
    [`${MA}engine/transport/write-outcome.js`]: ['decl', 'export'],
  },
});
// Every authority-bearing load of the three modules, in either tree: production's, the suite's (the host fixture removes the input's
// key, the route oracle's recorder observes the engine's own derivation, the decision controls' harness substitutes the verdict - the
// only substitution), and the paths tests name as text (lists of modules, a source read).
const IMPORTS_PINNED = Object.freeze([
  'evals/model-apps/suite/engine/tests/strict-sessions.test.js sdk-session text(: _ ,)',
  `${SUITE}architecture/architecture-one-route.test.js build-apply-node text(, _ ])`,
  `${SUITE}build/build-route-edges.test.js build-apply-node text(, _ ])`,
  `${SUITE}build/build-route-edges.test.js build-apply-node text({ _ :)`,
  `${SUITE}build/metadata-create-settlement.test.js sdk-session text(: _ ,)`,
  `${SUITE}build/sdk-build-entry.test.js write-outcome text(, _ ,)`,
  `${SUITE}build/unfinished-app-build.test.js write-outcome {AUTHORIZED_VIEW}`,
  `${SUITE}gates/gate-pairs.test.js sdk-session text(, _ ,)`,
  `${SUITE}gates/gate-pairs.test.js write-outcome text(, _ ,)`,
  `${SUITE}helpers/architecture.js build-apply-node text(: _ ,)`,
  `${SUITE}helpers/authorized-decision-graph.js write-outcome VERDICT = require(VERDICT)→real = ... require.resolve(VERDICT)→other([ _ ])`,
  `${SUITE}helpers/bare-sdk.js sdk-session text([ _ ,)`,
  `${SUITE}helpers/bare-sdk.js write-outcome path WRITE_OUTCOME = use([ _ ]) fs.readFileSync(path.join(WRITE_OUTCOME)→other(: _ ,)`,
  `${SUITE}helpers/engine-host-fixture.js write-outcome {WRITE_PERMISSION}`,
  `${SUITE}helpers/gate-pairs.js sdk-session text(: _ ,)`,
  `${SUITE}helpers/route-oracle-recorder.js write-outcome {AUTHORIZED_VIEW}`,
  `${SUITE}helpers/sdk-read-guard-exceptions.js sdk-session text(: _ ,)`,
  `${MA}engine/build/apply-root-leases.js write-outcome .AUTHORIZED_VIEW`,
  `${MA}engine/build/apply-root-leases.js write-outcome .INSTALL_WRITE_PERMISSION`,
  `${MA}engine/build/apply-root.js write-outcome .inputPermission`,
  `${MA}engine/features/app/app-sent-record.js write-outcome {AUTHORIZED_VIEW}`,
  `${MA}engine/transport/dataverse-requests.js write-outcome .writeAuthorized`,
  `${MA}engine/transport/sdk-facade.js sdk-session keys = use(, _ )) {CONNECTION,AUTHORIZED_VIEW} flat(keys)→other(> _ ,) flat(keys)→other(> _ ,) .openCheckedSession flat(keys)→root = Object.defineProperty(root)→other(; _ ;) .dispose use(return _ ;) .INSTALL_WRITE_PERMISSION .INSTALL_WRITE_PERMISSION`,
  `${MA}engine/transport/sdk-session.js write-outcome {refusedWrite,notedForm,holdsWritePermission,writeAuthorized,INSTALL_WRITE_PERMISSION,AUTHORIZED_VIEW}`,
  `${MA}scripts/build-model-app.js write-outcome .permitWrites`,
  `${MA}scripts/host/build-apply-node.js write-outcome .permitWrites`,
  `${MA}scripts/host/engine-node-host.js build-apply-node .nodeApplyPorts`,
  `${MA}scripts/provision-entities.js write-outcome w = .mintWritePermission .INSTALL_WRITE_PERMISSION .INSTALL_WRITE_PERMISSION`,
]);

test('every authority operation is declared, called, referenced and exported only where pinned, including nodeApplyPorts and the stock selection', () => {
  assert.deepEqual(opsOf(sources), OPS_PINNED);
});

test('every authority-bearing load of the permission\'s modules is pinned, destructured and member forms alike', () => {
  assert.deepEqual(authorityImports(sources), IMPORTS_PINNED);
});

test('an added caller, a public re-export, a new authority-bearing import or a second substitution changes the pinned graph', () => {
  const HOST = `${MA}scripts/host/engine-node-host.js`;
  const edit = (rel, change) => new Map([...sources].map(([r, s]) => [r, r === rel ? change(s) : s]));
  const graph = (srcs) => ({ ops: opsOf(srcs), imports: authorityImports(srcs) });
  const pinned = graph(sources);
  assert.deepEqual(pinned, { ops: OPS_PINNED, imports: IMPORTS_PINNED });
  const changed = {
    'an added nodeApplyPorts caller': edit(HOST, (s) => `${s}\nrequire('./build-apply-node.js').nodeApplyPorts(true);\n`),
    'an added permitWrites caller in a production module': edit(`${MA}scripts/modelapps.js`, (s) => `${s}\nconst { permitWrites } = require('../engine/transport/write-outcome.js');\npermitWrites({});\n`),
    'a public re-export of nodeApplyPorts': edit(HOST, (s) => s.replace(/module\.exports = \{\r?\n/, "module.exports = {\n  nodeApplyPorts: require('./build-apply-node.js').nodeApplyPorts,\n")),
    'a public re-export of the module whole': edit(HOST, (s) => `${s}\nmodule.exports.applyPorts = require('./build-apply-node.js');\n`),
    'a destructured import of the verdict': edit(`${SUITE}build/stock-apply-roots.test.js`, (s) => `${s}\nconst { writeAuthorized } = require('../../../../plugins/model-apps/engine/transport/write-outcome.js');\n`),
    'a member import of the mint': edit(`${SUITE}build/stock-apply-roots.test.js`, (s) => `${s}\nrequire(path.join(PLUGIN_ROOT, 'engine', 'transport', 'write-outcome.js')).mintWritePermission();\n`),
    'a second verdict substitution': new Map([...sources, [`${SUITE}helpers/another-graph.js`, sources.get(`${SUITE}helpers/authorized-decision-graph.js`)]]),
  };
  assert.match(sources.get(HOST), /module\.exports = \{\r?\n/, 'the host module exports an object literal');
  for (const [what, srcs] of Object.entries(changed)) assert.notDeepEqual(graph(srcs), pinned, what);
  // A load that takes only names unrelated to the permission stays allowed and leaves the graph as pinned.
  const unrelated = edit(`${MA}scripts/modelapps.js`, (s) => `${s}\nconst { causeChain, outcomeUnknown } = require('../engine/transport/write-outcome.js');\nconst { openSdkSession } = require('../engine/transport/sdk-session.js');\n`);
  assert.deepEqual(graph(unrelated), pinned);
});

test('only the decision controls\' harness substitutes the verdict, and only the decision-control files load it', () => {
  const users = [...sources.keys()].filter((rel) => tokens(rel).some((t) => t.type === 'string' && /authorized-decision-graph(\.js)?$/.test(t.value)));
  assert.deepEqual(users.sort(), [
    `${SUITE}build/entity-provision-golden.test.js`,
    `${SUITE}build/metadata-create-settlement.test.js`,
    `${SUITE}build/post-create-lag.test.js`,
    `${SUITE}build/table-columns-in-create.test.js`,
    `${SUITE}build/writer-tables-bare-v8.test.js`,
    `${SUITE}build/writer-tables-ports.test.js`,
  ]);
  // The verdict's line is spelled only where it is, and in the harness that edits a bundled copy of it.
  const spelled = [...sources.keys()].filter((rel) => sources.get(rel).includes('WritePermission.holds(value);'));
  assert.deepEqual(spelled.sort(), [`${MA}engine/transport/write-outcome.js`, `${SUITE}helpers/authorized-decision-graph.js`].sort());
  // The harness is a test helper: nothing in either plugin, nor in PCF's evaluations, names it or the permission.
  for (const rel of sources.keys()) {
    if (!rel.startsWith('plugins/') && !rel.startsWith('evals/pcf/')) continue;
    assert.ok(!/authorized-decision-graph|authorizedBundle|authorizedDecisionGraph/.test(sources.get(rel)), rel);
  }
  for (const rel of sources.keys()) {
    if (!rel.startsWith('plugins/pcf/') && !rel.startsWith('evals/pcf/')) continue;
    for (const name of Object.keys(SITES)) if (name !== 'DISPATCH_RECEIPT') assert.ok(!tokens(rel).some((t) => t.type === 'name' && t.value === name), `${rel}: ${name}`);
  }
});
