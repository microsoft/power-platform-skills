'use strict'; // @test area=support layer=unit kind=behaviour
// A callable that cannot be called is refused when it is TAKEN, not when it is first called. A Proxy of a function that is already
// revoked still answers `typeof` 'function', but every operation on it throws; taken as it is, it would fail only at its first call
// — after the entry made a folder, initialised an SDK or read a source — and a `try` written for the port's own failures would read
// that TypeError as one of them (a scratch folder left while dispose reports success; a web resource answered `unknown`). So
// takePorts and requirePorts ask each function port whether it can be called, with a question that reads none of its properties and
// fires none of its traps (Array.isArray: false for any live function, a throw for a revoked Proxy), and refuse it with the typed
// PORT_MISSING naming the slot. An OPTIONAL port with such a method is left out, as one with a method that is not a function is.
// A Proxy revoked AFTER it was taken fails at its call: nothing at take time can see that, and nothing here changes it.
// Run on Node and in a bare V8 context (helpers/bare-vm.js), with the revoked proxies made in the realm under test.

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { loadBare } = require('./helpers/bare-vm.js');

const ENTRIES = {
  required: 'support/required-ports.js',
  preview: 'build/push-preview.js',
  content: 'features/web-resources/web-resource-content.js',
};
const node = Object.fromEntries(Object.entries(ENTRIES).map(([k, rel]) => [k, require(`../../../../../plugins/model-apps/engine/${rel}`)]));
const bare = loadBare(ENTRIES);

const REALMS = [
  ['node', node, (source) => vm.runInThisContext(source)],
  ['bare V8', bare.exports, (source) => vm.runInContext(source, bare.context)],
];

// In the realm under test: a revoked Proxy of each kind of function, and a live one whose every trap throws (and counts).
const MAKE = `(function () {
  'use strict';
  const revoked = (target) => { const r = Proxy.revocable(target, {}); r.revoke(); return r.proxy; };
  const hits = [];
  const trapAll = {};
  for (const trap of ['get', 'getOwnPropertyDescriptor', 'getPrototypeOf', 'has', 'ownKeys', 'isExtensible', 'defineProperty', 'set', 'deleteProperty', 'preventExtensions', 'setPrototypeOf', 'construct']) {
    trapAll[trap] = function () { hits.push(trap); throw new Error('trap ' + trap); };
  }
  return {
    revokedPlain: () => revoked(function plain() {}),
    revokedArrow: () => revoked(() => 1),
    revokedAsync: () => revoked(async function work() {}),
    revokedClass: () => revoked(class Task {}),
    revocable: (fn) => Proxy.revocable(fn, {}),
    trapped: (fn) => new Proxy(fn, trapAll),
    hits: () => hits.slice(),
  };
})()`;

// A refusal answered in the realm under test, read as plain host values.
function refusal(fn) {
  try {
    fn();
  } catch (error) {
    return { name: error.name, code: error.code, message: error.message, ports: error.ports === undefined ? undefined : [...error.ports], frozen: Object.isFrozen(error.ports) };
  }
  return null;
}
const missing = (where, ports) => ({ name: 'TypeError', code: 'PORT_MISSING', message: `${where}: the host must supply ${ports.join(', ')}`, ports, frozen: true });

for (const [where, api, evaluate] of REALMS) {
  const { takePorts, requirePorts } = api.required;

  test(`required-ports (${where}): an already revoked callable is refused at take as PORT_MISSING naming its slot — root, member, group, beside others`, () => {
    const make = evaluate(MAKE);
    for (const kind of ['revokedPlain', 'revokedArrow', 'revokedAsync', 'revokedClass']) {
      const dead = make[kind]();
      for (const check of [takePorts, requirePorts]) {
        const label = `${kind} / ${check.name}`;
        assert.deepEqual(refusal(() => check('w', { p: dead }, { p: null })), missing('w', ['p']), label);
        assert.deepEqual(refusal(() => check('w', { p: { run: dead } }, { p: ['run'] })), missing('w', ['p.run']), label);
        assert.deepEqual(refusal(() => check('w', { a: { p: dead, q: { run: dead } } }, { 'a.p': null, 'a.q': ['run'] })), missing('w', ['a.p', 'a.q.run']), label);
        // In spec order, among a working port and an absent one.
        assert.deepEqual(refusal(() => check('w', { ok: () => 1, p: { run: () => 2, stop: dead } }, { ok: null, p: ['run', 'stop'], x: null })), missing('w', ['p.stop', 'x']), label);
      }
    }
  });

  test(`required-ports (${where}): an optional port with a revoked method is left out, as one whose method is not a function is`, () => {
    const make = evaluate(MAKE);
    const taken = takePorts('w', { p: () => 1, hash: { digest: make.revokedPlain() } }, { p: null }, { hash: ['digest'] });
    assert.deepEqual(Object.keys(taken), ['p']);
    const whole = takePorts('w', { p: () => 1, hash: { digest: (x) => `#${x}` } }, { p: null }, { hash: ['digest'] });
    assert.equal(whole.hash.digest('a'), '#a', 'control: a live method is taken');
  });

  test(`required-ports (${where}): a live callable is taken without a trap fired or its metadata read; one revoked after the take fails at its call`, () => {
    const make = evaluate(MAKE);
    const seen = [];
    const ports = { p: make.trapped(function plain(a) { seen.push(['p', this === ports, a]); return 'p'; }), m: { run: make.trapped(async function run(a) { return a * 2; }) } };
    const taken = takePorts('w', ports, { p: null, m: ['run'] });
    requirePorts('w', ports, { p: null, m: ['run'] });
    assert.deepEqual([...make.hits()], [], 'no trap fired at take or check');
    assert.equal(taken.p(7), 'p');
    assert.deepEqual(seen, [['p', true, 7]]);
    for (const fn of [function plain() { return 'f'; }, () => 'a', async function work() { return 'w'; }]) {
      assert.equal(typeof takePorts('w', { p: fn }, { p: null }).p, 'function', fn.name || 'arrow');
    }
    const late = make.revocable(() => 'late');
    const lateTaken = takePorts('w', { p: late.proxy }, { p: null });
    assert.equal(lateTaken.p(), 'late');
    late.revoke();
    const error = refusal(() => lateTaken.p());
    assert.equal(error.name, 'TypeError');
    assert.equal(error.code, undefined, 'a proxy revoked after its take fails at the call, as it must');
  });

  test(`required-ports (${where}): real consumers refuse a revoked port when made — no scratch folder, no source read`, () => {
    const make = evaluate(MAKE);
    const made = [];
    const scratch = { make: (prefix) => { made.push(prefix); return `${prefix}1`; }, remove: make.revokedPlain() };
    assert.deepEqual(refusal(() => api.preview.createPushPreview({ scratch, loadMakerSdk: () => ({}) })), missing('createPushPreview', ['scratch.remove']));
    assert.deepEqual(made, [], 'no folder made');

    const read = [];
    const files = { appSource: (dir, rel) => { read.push(rel); return `${dir}/${rel}`; }, readText: make.revokedArrow() };
    assert.deepEqual(refusal(() => api.content.createWebResourceContent({ files })), missing('createWebResourceContent', ['files.readText']));
    assert.deepEqual(read, [], 'no source located');
  });
}
