'use strict';
// THE INVENTORY OF PORT METHODS AND ARGUMENT ROLES (engine/tests/fixtures/port-roles.json): what an operation run through the
// public entry hands its host, method by method, and which of it the engine reads.
//
//   told        the port methods through which an operation TELLS its host something (plugins/model-apps/engine/redaction.js
//               SINKS): a DIAGNOSTIC exit. Every argument is DATA the engine's rule reads before the host is handed it, and a
//               function among the arguments is a PRODUCER: the host calls it, and what it answers is read then.
//   asked       every other port method an operation declares (its descriptor's `calls`): a WORK interface, trusted and NOT read.
//               `args` is how many arguments a call was seen to carry — each of them DATA of the work (a request to send, a
//               text to write, a spec to build), unless `lent` names it — and `lent` is every place a FUNCTION was handed,
//               at the top (`arg1`) or anywhere inside what is handed with the call — a member of a plain object
//               (`arg1.tokens.get`), an item of an array (`arg0.steps[].run`), a value of a Map or a member of a Set
//               (`arg0.byName<>`), however deep — with its kind:
//                 signer        answers the run's token; its return goes to the host, whose transport builds the header
//                 continuation  the host calls it under what it holds (a lease, a session) and hands its answer back to the
//                               operation: its return goes to the host, and from the host back to the engine
//                 lent          any other function of the operation's the host calls as it works (a reader, a client, a budget,
//                               a step runner, a listener): what the host passes in goes to the engine, its return to the host
//               `args: null` is a method no engine made through the public entry called in the suite.
//   invocation  the methods of the ports a NATIVE operation is handed with its invocation (the caller's, not the engine's
//               ports): work interfaces too, read from the PORT CONTRACTS a composition takes (plugins/model-apps/engine/ports:
//               capabilities.js and every contract it requires) — each method a contract takes, whichever configuration of a
//               port asks for it and whether the port is required or not, named as the contract names it in a problem
//               (`records.createExclusive`, `records.owner.stamp`, `staging.session.commit` — a method of what
//               `staging.open` answers) — and the managed restore a local host may hand beside its ports (`managed.restore`,
//               engine/native-views.js). `sdk.core` is the SDK service, an object the contract takes whole and does not
//               look inside. `warn` and `progress` are sinks the contract defines; no operation tells them
//               anything today (a native run warns through the `onWarning` hook), and one that starts to must hand over
//               through the reading.
//
// HOW IT IS KEPT. The declared methods are read from the operation registry, so a method an operation newly declares is not in
// the inventory until it is written again. The roles are WATCHED: scripts/run-tests.js (helpers/port-roles-watch.js) loads
// helpers/port-roles-preload.js into every process of a run, which looks at each call of an asked method by an engine made
// through the public entry; a function handed at a role the inventory does not list fails the run, and so does a call that
// carries more arguments than the inventory says the method was seen with (a new position, whatever it holds). To write the
// inventory again:
//   PORT_ROLES_WRITE=<file> node scripts/run-tests.js          (every role seen is added to <file>; run each area, or all)
//   node scripts/tests/helpers/port-roles.js --write <file>    (the inventory from the registry, the memory host and <file>)
// engine/tests/port-roles.test.js holds the committed inventory to the registry and to what this file would write for its roles.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { PLUGIN_ROOT } = require('./plugin-root.js');
const { callsOf } = require('./failure-codes.js');

const INVENTORY = path.join(__dirname, '..', '..', '..', 'engine', 'tests', 'fixtures', 'port-roles.json');

// The port methods whose function argument is a continuation: the host runs it under a lease, a session or a throwaway client it
// holds, and hands back what it answered (engine/build, engine/teardown and the page operations call them so). The teardown's
// `endWarned(warn)` is not one: it lends the run's warning LISTENER, which the host's lease calls with a message
// (engine/teardown/apply-end.js `warned`), and `endFenced(ran, tombstoned)` is handed a promise and a flag, no function.
const CONTINUATIONS = Object.freeze(['underLease', 'withSession', 'withSampleRun', 'withThrowawaySdk', 'withAppBuildLease', 'appLease', 'withLease', 'endLeased']);
// The kind of a function handed at `role` of `method` ('environment.request', 'arg1.tokens.get').
function kindOf(method, role) {
  if (/\.tokens\.get$/.test(role)) return 'signer';
  if (/^arg\d+$/.test(role) && CONTINUATIONS.includes(method.split('.')[1])) return 'continuation';
  return 'lent';
}

// Every port method an operation declares, 'capability.method', sorted.
function declaredMethods() {
  // Every descriptor, loaded and checked on this ask (the registry loads none until an operation is asked for): an inventory, so all.
  const operations = require(path.join(PLUGIN_ROOT, 'engine', 'operations', 'registry.js')).allOperations();
  return [...new Set(operations.flatMap((op) => [...Object.entries(op.calls || {}), ...(op.conditionalCalls || []).map((c) => [c.capability, c.methods])].flatMap(([capability, methods]) => (Array.isArray(methods) ? methods : []).map((method) => `${capability}.${method}`))))].sort();
}
const toldMethods = () => {
  const { SINKS } = require(path.join(PLUGIN_ROOT, 'engine', 'redaction.js'));
  return Object.entries(SINKS).flatMap(([capability, methods]) => methods.map((method) => `${capability}.${method}`)).sort();
};
// THE DECLARED METHODS OF A NATIVE INVOCATION'S PORTS, read from the source of the port contracts — not from a host, which offers
// one configuration of each port. A contract takes a method with `takeMethod(port, name, at, problems)` (ports/shape.js), where
// `at` is the name the contract gives the port in a problem it reports. The forms read, each as the contracts write it:
//   takeMethod(port, 'load', 'compiler', problems)                                      a name and a place, literal
//   for (const name of ['read', 'probe', 'list', 'withLease']) … takeMethod(port, name, 'records', problems)
//   for (const name of SESSION_METHODS) …                                              a list the contract's file declares
//   for (const name of WRITE_METHODS[writes]) …                                        every list of a table: both ways to write
//   for (const [name, needed] of [['publish', …], ['retire', …]]) …                    the first of each pair
//   function takeTokens(port, at = 'tokens') … takeMethod(port, 'read', at, problems)   the place its callers give
//                                                                                      (takeTokens(…, 'http.tokens')), else its default
// Answers { methods, sinks, unresolved }: 'port.method' sorted; the ports that are a sink (a function, ports/sinks.js); and each
// call this could not read — a form a contract newly writes — which port-roles.test.js holds to nothing.
// `call.…` is left out: the per-call cancel signal the ENGINE puts in a request it makes of the http port (ports/http.js checks
// it with the cancel port's contract) is no port of a host.
const ENGINE_OWN = /^call\./;
function declaredInvocation() {
  const portsDir = path.join(PLUGIN_ROOT, 'engine', 'ports');
  const sources = new Map();
  for (const queue = ['capabilities.js']; queue.length > 0;) {
    const file = queue.pop();
    if (sources.has(file)) continue;
    sources.set(file, fs.readFileSync(path.join(portsDir, file), 'utf8'));
    for (const [, required] of sources.get(file).matchAll(/require\('\.\/([\w-]+\.js)'\)/g)) queue.push(required);
  }
  const methods = new Set();
  const unresolved = [];
  // The strings of a list or of a table of lists a contract's file declares: `const NAME = Object.freeze(…);` on one line.
  const constant = (code, name) => {
    const declared = new RegExp(`^const ${name} = (Object\\.freeze\\(.*\\));$`, 'm').exec(code);
    if (!declared) return null;
    const flat = (value) => (typeof value === 'string' ? [value] : value !== null && typeof value === 'object' ? Object.values(value).flatMap(flat) : []);
    try { return flat(vm.runInNewContext(declared[1])); } catch { return null; }
  };
  const literal = (expression) => (/^'[^']+'$/.test(expression) ? expression.slice(1, -1) : null);
  for (const [file, code] of sources) {
    if (file === 'shape.js') continue; // where takeMethod is made
    let from = 0;
    for (const call of callsOf(code, /\btakeMethod\(/g)) {
      const at = code.indexOf(call, from);
      from = at + call.length;
      const [, nameArg, placeArg] = call.slice('takeMethod('.length, -1).split(',').map((part) => part.trim());
      const before = code.slice(0, at);
      const enclosing = before.lastIndexOf('\nfunction ');
      let names = literal(nameArg) === null ? null : [literal(nameArg)];
      if (names === null && /^\w+$/.test(nameArg)) {
        const loop = Math.max(before.lastIndexOf(`for (const ${nameArg} of `), before.lastIndexOf(`for (const [${nameArg},`));
        if (loop > enclosing) {
          const [head] = callsOf(code.slice(loop), /^for \(/g);
          const list = head.slice(head.indexOf(' of ') + 4, -1).trim();
          if (head.startsWith('for (const [')) names = [...list.matchAll(/\[\s*'([^']+)'\s*,/g)].map(([, name]) => name);
          else if (list.startsWith('[')) names = [...list.matchAll(/'([^']+)'/g)].map(([, name]) => name);
          else names = constant(code, /^\w+/.exec(list)[0]);
        }
      }
      let places = literal(placeArg) === null ? null : [literal(placeArg)];
      if (places === null && /^\w+$/.test(placeArg) && enclosing !== -1) {
        const [, taker, params] = /^\nfunction (\w+)\(([^)]*)\)/.exec(code.slice(enclosing)) || [];
        if (taker) {
          const given = [...sources.values()].flatMap((text) => [...text.matchAll(new RegExp(`\\b${taker}\\([^()]*,\\s*'([\\w.]+)'\\)`, 'g'))].map(([, place]) => place));
          const byDefault = new RegExp(`\\b${placeArg} = '([\\w.]+)'`).exec(params);
          places = given.length > 0 ? given : byDefault ? [byDefault[1]] : null;
        }
      }
      if (!names || names.length === 0 || !places) { unresolved.push(`ports/${file}: ${call}`); continue; }
      for (const place of places) if (!ENGINE_OWN.test(place)) for (const name of names) methods.add(`${place}.${name}`);
    }
  }
  // A sink is a function, taken whole:   warn: (port) => takeSink(port, 'warn'), progress: (port) => takeSink(port, 'progress'),
  const sinks = [...sources.get('capabilities.js').matchAll(/\(port\) => takeSink\(port, '(\w+)'\)/g)].map(([, name]) => name);
  if (sinks.length === 0) unresolved.push('ports/capabilities.js: no sink');
  // The managed restore is no port of the composition: a local host hands it with the invocation, `{ restore(args) }`
  // (engine/native-views.js managedPortOf), and the run calls it —   const answer = await managedPort.restore(args);
  if (/\bmanagedPort\.restore\(/.test(fs.readFileSync(path.join(PLUGIN_ROOT, 'engine', 'native-views.js'), 'utf8'))) methods.add('managed.restore');
  else unresolved.push('native-views.js: managedPort.restore');
  // The SDK service is taken WHOLE: the contract reads its `core` and does not look inside (ports/sdk.js), so every method of it
  // a run calls is the host's work —   const core = readMember(service, 'core', 'sdk', problems);
  if (/readMember\(service, 'core', 'sdk', problems\)/.test(sources.get('sdk.js') || '')) methods.add('sdk.core');
  else unresolved.push('ports/sdk.js: core');
  return { methods: [...methods, ...sinks].sort(), sinks, unresolved };
}
const invocationMethods = () => declaredInvocation().methods;

// The methods the strict in-memory host offers (engine/tests/helpers/memory-host.js) in one configuration: a function at the top
// (`warn`) or inside a port (`http.send`, `http.tokens.read`). A host that holds itself to the contracts offers nothing the
// contracts do not declare: port-roles.test.js holds each configuration to the declared methods.
function memoryHostMethods(options) {
  const { createMemoryHost } = require('../../../engine/tests/helpers/memory-host.js');
  const host = createMemoryHost(options);
  const out = [];
  const walk = (value, at, depth) => {
    for (const key of Object.keys(value)) {
      const member = value[key];
      if (typeof member === 'function') out.push(`${at}.${key}`);
      else if (member !== null && typeof member === 'object' && !Array.isArray(member) && depth < 2) walk(member, `${at}.${key}`, depth + 1);
    }
  };
  for (const [name, port] of Object.entries(host.ports)) {
    if (typeof port === 'function') out.push(name);
    else if (port !== null && typeof port === 'object') walk(port, name, 0);
  }
  return out.sort();
}

// What a run saw (the lines port-roles-preload.js writes): 'capability.method<TAB>role' for a function handed, and
// 'capability.method<TAB>#3' for a call that carried three arguments. A line is split at its FIRST tab: the role after it is kept
// whole (a member's name can hold a tab), and the marker `!stack` is that whole role, nothing it ends with.
function readSeen(file) {
  const lent = new Map();
  const args = new Map();
  if (!fs.existsSync(file)) return { lent, args };
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const tab = line.indexOf('\t');
    const method = tab === -1 ? '' : line.slice(0, tab);
    const role = tab === -1 ? '' : line.slice(tab + 1);
    if (!method || !role) continue;
    if (role.startsWith('#')) args.set(method, Math.max(args.get(method) || 0, Number(role.slice(1))));
    else lent.set(method, (lent.get(method) || new Set()).add(role));
  }
  return { lent, args };
}

/** The inventory as it is written: from the registry, the memory host, and what a run saw. */
function buildInventory(seen) {
  const told = toldMethods();
  const asked = {};
  for (const method of declaredMethods().filter((name) => !told.includes(name))) {
    // The exact `!stack` is the watch's stated limit (port-roles-preload.js STACK), no role. Any other mark — a call the watch
    // could not look through (`!unread`) — is no role either, and the inventory is not written from it.
    const roles = [...(seen.lent.get(method) || [])].filter((role) => role !== '!stack').sort();
    if (roles.some((role) => role.startsWith('!'))) throw new Error(`${method}: a call was not looked through (${roles.filter((role) => role.startsWith('!')).join(', ')})`);
    asked[method] = { args: seen.args.has(method) ? seen.args.get(method) : null, lent: Object.fromEntries(roles.map((role) => [role, kindOf(method, role)])) };
  }
  const declared = declaredInvocation();
  if (declared.unresolved.length > 0) throw new Error(`a port contract takes a method in a form this does not read:\n${declared.unresolved.join('\n')}`);
  const invocation = Object.fromEntries(declared.methods.map((name) => [name, declared.sinks.includes(name) ? 'sink' : 'work']));
  return { told, asked, invocation };
}
const readInventory = () => JSON.parse(fs.readFileSync(INVENTORY, 'utf8'));

if (require.main === module) {
  const at = process.argv.indexOf('--write');
  if (at === -1 || !process.argv[at + 1]) {
    process.stderr.write('Usage: node scripts/tests/helpers/port-roles.js --write <file of roles seen>\n');
    process.exit(2);
  }
  const inventory = buildInventory(readSeen(process.argv[at + 1]));
  fs.writeFileSync(INVENTORY, `${JSON.stringify(inventory, null, 2)}\n`);
  const lent = Object.values(inventory.asked).flatMap((entry) => Object.values(entry.lent));
  const count = (kind) => lent.filter((k) => k === kind).length;
  process.stdout.write(`${path.relative(process.cwd(), INVENTORY)}: ${inventory.told.length} told, ${Object.keys(inventory.asked).length} asked (${Object.values(inventory.asked).filter((entry) => entry.args !== null).length} called), `
    + `${lent.length} functions lent (${count('signer')} signer, ${count('continuation')} continuation, ${count('lent')} lent), ${Object.keys(inventory.invocation).length} invocation methods\n`);
}

module.exports = { INVENTORY, declaredMethods, toldMethods, declaredInvocation, invocationMethods, memoryHostMethods, kindOf, readSeen, buildInventory, readInventory };
