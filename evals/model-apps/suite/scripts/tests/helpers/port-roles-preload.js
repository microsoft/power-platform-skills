'use strict';
// Loaded into every Node process of a suite run (scripts/run-tests.js puts it in NODE_OPTIONS as `--require`), this watches what an
// operation hands the port methods that ASK its host to do work, in every engine made through the public entry: each FUNCTION among
// the arguments — at the top, or anywhere inside what is handed with it, however deep — is a role the inventory must list
// (engine/tests/fixtures/port-roles.json; helpers/port-roles.js says what a role is), and a call carries no more arguments than
// the inventory says its method was seen with. A function handed at a role the inventory does not list, and a call with a new
// argument position (`#3`: a call of three arguments), are written to the run's log, and the runner fails the run on either: a
// new way for something to be handed to a host cannot appear unnoticed.
//
// It changes nothing an operation or a host can see: each watched method is called with the receiver and the arguments it was
// called with, and answers what it answered. Only engines made through the public entry are watched (the reading of
// plugins/model-apps/engine/redaction.js is where an operation's ports pass); the command line's own engines are not.
//   MODEL_APPS_PORT_ROLES_LOG   the file observations are appended to (set by the runner; without it this file does nothing)
//   MODEL_APPS_PORT_ROLES_ALL   '1': every role seen is written, not only the unlisted ones (helpers/port-roles.js --write)
const LOG = process.env.MODEL_APPS_PORT_ROLES_LOG;
if (LOG) {
  const Module = require('node:module');
  const fs = require('node:fs');
  const path = require('node:path');
  const ALL = process.env.MODEL_APPS_PORT_ROLES_ALL === '1';
  const INVENTORY = path.join(__dirname, '..', '..', '..', 'engine', 'tests', 'fixtures', 'port-roles.json');
  // The most values looked at in one call. A call that holds more is not passed over: it is written as `!unread`, which no
  // inventory lists, so the run fails and says which method — there is no part of a call the watch silently leaves out.
  const MOST = 500000;
  let listed = null;
  let positions = null;
  const inventory = () => {
    if (listed !== null) return;
    listed = new Set();
    positions = new Map();
    try {
      const read = JSON.parse(fs.readFileSync(INVENTORY, 'utf8'));
      for (const [name, entry] of Object.entries(read.asked || {})) {
        for (const role of Object.keys(entry.lent || {})) listed.add(`${name}\t${role}`);
        if (Number.isInteger(entry.args)) positions.set(name, entry.args);
      }
    } catch {
      // No inventory that can be read: every role and every position is unlisted, and the run says so.
    }
  };
  const isListed = (method, role) => {
    inventory();
    // `#3`: a call of three arguments, listed when the inventory saw the method called with as many or more. A method the
    // inventory never saw called (`args: null`) lists no call at all.
    if (role.startsWith('#')) return positions.has(method) && Number(role.slice(1)) <= positions.get(method);
    return listed.has(`${method}\t${role}`);
  };
  const written = new Set();
  const write = (method, role) => {
    const line = `${method}\t${role}`;
    // A test whose host hands callable stand-ins for every value (helpers/catalogue-world.js) takes the log's name out of its
    // environment: what it hands is no function an operation lent.
    if (process.env.MODEL_APPS_PORT_ROLES_LOG !== LOG || written.has(line) || (!ALL && isListed(method, role))) return;
    written.add(line);
    try {
      fs.appendFileSync(LOG, `${line}\n`);
    } catch (error) {
      // An observation that cannot be recorded is one the runner never sees, so the process fails instead — in inventory
      // generation too (MODEL_APPS_PORT_ROLES_ALL), where a missing line would leave a role out of the inventory.
      process.exitCode = 1;
      try {
        process.stderr.write(`port-roles watch: could not record "${line.slice(0, 200)}": ${error && error.code}\n`);
      } catch {
        // stderr gone too: the exit code still says so.
      }
    }
  };
  // The functions handed with one call, each by where it sits: `arg1`, `arg1.tokens.get`, `arg0.steps[].run` (an item of an
  // array, whichever), `arg0.list.extra` (an array's own named member), `arg0.byName<>` (a value of a Map, a member of a Set),
  // `arg0<key>` (a key of a Map). Everything handed is looked through, to any depth — the walk keeps its own stack, so no chain
  // is too deep for it: EVERY own key of whatever is handed (symbol-named ones too), each under its own name, and what a Map or a
  // Set holds — passing over only the elements of an actual typed array, numbers by construction. A function is named where it
  // sits and looked into like any object: what hangs on it (`arg0.close`) is a role of its own — a function hung on itself too: a
  // function is named wherever it is reached, BEFORE the path guard below, which only keeps it from being walked into again.
  // Nothing is called and no getter of the host's is run. An object of a class is named as one (`arg0{}`) when its class gives it methods: it is lent whole, and its
  // own keys are looked at all the same. An object that holds itself, at whatever distance, is not entered again on the way down from itself — the one guard,
  // kept per path, so a function is named at EVERY place it is reached (`deps.throttle.announce` and
  // `deps.buildDeps.throttle.announce` are two places, though the throttle is one object).
  //
  // What the walk does not look into is written as `!unread`, which no inventory lists, so the run fails and says which method:
  // an accessor (looking would run the host's getter), a Proxy whose trap throws, a revoked one, a call that holds more than MOST
  // values. There is no part of a call the watch silently leaves out — but one, STACK below, said as `!stack`.
  //
  // STACK, THE WATCH'S STATED LIMIT. A stack is never materialized to inventory it: V8 makes an error's stack when it is first read
  // (by a lookup of its descriptor on Node 20, by a getter on newer V8, on any object `Error.captureStackTrace` was handed — a holder
  // that is no error too), with `Error.prepareStackTrace` when one is there: code of the host's. Whether looking up an own `stack`
  // is safe cannot be established before that lookup, so an own key `stack` of anything is `!stack`, written before its
  // descriptor is looked up — a prototype's own `stack` too, where an object is asked whether it is lent whole — and not looked
  // into: a function put there (`err.stack = fn`) is not inventoried. The runner and the inventory writer (port-roles-watch.js,
  // port-roles.js) know the exact `!stack` — the whole role, after a record's first tab — as this limit, no role and no failure.
  const { isMap, isSet, isProxy, isTypedArray } = require('node:util').types;
  const INDEX = /^(?:0|[1-9]\d*)$/;
  // The language's own: the last array index is 2^32 - 2 (https://tc39.es/ecma262/#array-index); a typed array's length, read
  // through its prototype's getter so that no member of the value's own is run.
  const MAX_INDEX = 2 ** 32 - 1;
  const TYPED_LENGTH = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), 'length').get;
  // Bytes, an error, a promise, a date, a pattern: values of the language, whose methods are no function of the operation's.
  const ofTheLanguage = (value) => ArrayBuffer.isView(value) || value instanceof Error || value instanceof Promise || value instanceof Date
    || value instanceof RegExp || value instanceof ArrayBuffer;
  const lentWhole = (value, mark) => {
    if (isProxy(value) || Array.isArray(value) || isMap(value) || isSet(value)) return false;
    const proto = Object.getPrototypeOf(value);
    if (proto === null || proto === Object.prototype || Object.getPrototypeOf(proto) === null || ofTheLanguage(value)) return false;
    const names = Object.getOwnPropertyNames(proto);
    // A prototype's own `stack` is excluded before its descriptor is looked up, as an own key is below (STACK).
    if (names.includes('stack')) mark('!stack');
    return names.some((name) => {
      if (name === 'constructor' || name === 'stack') return false;
      const descriptor = Object.getOwnPropertyDescriptor(proto, name);
      return 'value' in descriptor && typeof descriptor.value === 'function';
    });
  };
  const rolesOf = (args) => {
    const out = [];
    const above = new Set();
    let looked = 0;
    // Frames: [value, role] to look at, or [EXIT, value] to leave it — so the guard holds exactly the objects on the current path.
    const EXIT = Symbol('exit');
    const stack = [];
    for (let index = args.length - 1; index >= 0; index -= 1) stack.push([args[index], `arg${index}`]);
    const mark = (marker) => { if (!out.includes(marker)) out.push(marker); };
    const unread = () => mark('!unread');
    while (stack.length > 0) {
      const [value, at] = stack.pop();
      if (value === EXIT) { above.delete(at); continue; }
      if (value === null || (typeof value !== 'object' && typeof value !== 'function')) continue;
      const callable = typeof value === 'function';
      if (callable) out.push(at);
      if (above.has(value)) continue;
      looked += 1;
      if (looked > MOST) { unread(); break; }
      const inside = [];
      try {
        if (!callable && lentWhole(value, mark)) out.push(`${at}{}`);
        if (callable) {
          // A function: its own keys only, below.
        } else if (isMap(value)) {
          for (const [key, member] of Reflect.apply(Map.prototype.entries, value, [])) inside.push([key, `${at}<key>`], [member, `${at}<>`]);
        } else if (isSet(value)) {
          for (const member of Reflect.apply(Set.prototype.values, value, [])) inside.push([member, `${at}<>`]);
        }
        const array = Array.isArray(value);
        // An actual typed array: its integer-indexed elements are numbers by construction. A DataView is a view of bytes too
        // (ArrayBuffer.isView), but has no elements: a key of it is a member like any other.
        const elements = isTypedArray(value) ? Reflect.apply(TYPED_LENGTH, value, []) : 0;
        for (const key of Reflect.ownKeys(value)) {
          const index = typeof key === 'string' && INDEX.test(key);
          if (index && Number(key) < elements) continue;
          if (key === 'stack') { mark('!stack'); continue; }
          const descriptor = Reflect.getOwnPropertyDescriptor(value, key);
          if (descriptor === undefined) continue;
          if (!('value' in descriptor)) { unread(); continue; }
          // An array's element is named `[]`, whichever: a key the language makes an index of it (below 2^32 - 1). Every other key
          // — of an array too (its length; '4294967295', which is no index) — is a member under its own name.
          inside.push([descriptor.value, array && index && Number(key) < MAX_INDEX ? `${at}[]` : `${at}.${String(key)}`]);
        }
      } catch {
        // A revoked Proxy, a trap that throws: not looked into, and said so.
        unread();
        continue;
      }
      above.add(value);
      stack.push([EXIT, value]);
      for (let n = inside.length - 1; n >= 0; n -= 1) stack.push(inside[n]);
    }
    return out;
  };
  const watch = (pinned, sinks) => {
    if (pinned === null || typeof pinned !== 'object') return pinned;
    const out = {};
    for (const capability of Object.keys(pinned)) {
      const port = pinned[capability];
      if (port === null || typeof port !== 'object' || !Object.isFrozen(port)) { out[capability] = port; continue; }
      const copy = {};
      for (const method of Object.keys(port)) {
        const member = port[method];
        if (typeof member !== 'function' || (sinks[capability] || []).includes(method)) { copy[method] = member; continue; }
        // Named as the method is, called with the receiver it was called on (the port, for a call through this copy).
        copy[method] = { [method](...args) {
          for (const role of rolesOf(args)) write(`${capability}.${method}`, role);
          write(`${capability}.${method}`, `#${args.length}`);
          return Reflect.apply(member, this === copy ? port : this, args);
        } }[method];
      }
      out[capability] = Object.freeze(copy);
    }
    return Object.isFrozen(pinned) ? Object.freeze(out) : out;
  };
  const load = Module._load;
  const seen = new WeakSet();
  Module._load = function loadWatched(request, ...rest) {
    const loaded = Reflect.apply(load, this, [request, ...rest]);
    // engine/redaction.js, wherever this checkout or a test's copy of the engine has it: the module whose openReading hands an
    // operation its ports.
    if (typeof request === 'string' && /(?:^|[\\/])redaction\.js$/.test(request) && loaded !== null && typeof loaded === 'object' && !seen.has(loaded)
      && typeof loaded.openReading === 'function' && typeof loaded.createRedactionScope === 'function' && loaded.SINKS) {
      seen.add(loaded);
      const openReading = loaded.openReading;
      loaded.openReading = (run) => {
        const reading = openReading(run);
        return Object.freeze({ ...reading, ports: (pinned) => watch(reading.ports(pinned), loaded.SINKS) });
      };
    }
    return loaded;
  };
  // Not a module of the code under test: a test that lists what a process loaded does not find it.
  delete require.cache[__filename];
}
