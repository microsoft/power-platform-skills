'use strict';
// What ONE run hands the host that embeds the engine through its DIAGNOSTIC exits, read by the engine's own rule. A reading lives
// for one engine.run call: a token one caller's run obtained is not looked for in another's answer, nor remembered for the next.
//
// TWO KINDS OF EXIT (docs/architecture/hosted-operations.md, "What an answer is read for"; engine/tests/fixtures/port-roles.json
// lists every port method and argument role as one or the other):
//   - DIAGNOSTIC exits, read here: what run() resolves with - result, retained warnings, error, cause; a refusal made before
//     the operation ran too - and what it rejects with; the live warning hook; each call of a port method that TELLS the host
//     something (SINKS: an event, a line, a report), and what a producer handed to one answers whenever the host calls it;
//   - WORK interfaces, trusted and NOT read: the port methods that ASK the host to do work, their arguments, the functions lent to
//     them (a signer hands the host the run's token: the host's transport builds the header) and what those return; a native
//     run's invocation ports; the file writers; and the host's redactor itself, which is handed the token list. The engine does
//     not mask what the host needs in order to work.
//
// ONE HAND-OVER is one answer, one live warning, or one telling call with all its arguments (handOver below):
//   1. the engine's rule on each piece as the run gave it;
//   2. the HOST'S OWN redactor, `redact(text, tokens)`, when the host handed one as the engine was made - once for each text and
//      member name of what step 1 left, never twice on a piece;
//   3. the SAME rule once more over the whole hand-over, with the tokens the run knows at that moment: a token obtained while
//      the redactor was asked about a later piece is taken out of an earlier one.
// THE RULE (contract/output-redaction.js, token-shapes.js) - one function, the first reading and the last:
//   - every token the run obtained: whole, each of its parts of 24 characters or more, and each of its spellings of 24 characters
//     or more (token-spellings.js). A token is one of MIN_SECRET_LENGTH characters or more: a shorter value is no token to the
//     engine, and the base64 of a token shorter than 18 characters is under 24;
//   - every credential known only by its shape, whether or not the run obtained a token, as the contract's grammar reads it:
//     recognised shapes and guaranteed spellings are masked, not every clear text (a shape's value that begins with `<` - a
//     placeholder, a stand-in - is left, so the rule's own `<token>` is; a token the run obtained is taken out after a `<` too);
//   - in the tool's own words (a warning, an error, an event) a member NAMED as a credential is taken out whatever its value, an
//     Error there like any other. Data a caller asked for (the result) is read whole for tokens and shapes; only this masking by
//     a member's name is left off there.
// WHAT IS HANDED BACK is the copy that was read: an Error becomes a plain object without its stack, a member that is not enumerable
// is left out. A thrown cause is read once the run has obtained a token; before that the engine does not look into it (it reads of
// what a host threw only what it always read), and hands over in its place the failure's CODE when one look at its own data
// member finds one of the engine's listed codes (support/refusal.js listedCode) - the list's own string, read like any text.
// A FAILURE of the reading - the redactor throws, answers anything but a string, or answers a text the rule cannot read within
// its bound; a text of the run's own is past that bound; or an exception WHILE the engine observes a value it prepares to hand
// over (a getter, a Proxy's trap, a toString) - is the reading's PRIVATE STATE, MARKED BY WHERE it happens (`look`; the transfer
// boundary and the final hand-over around a preparation that failed), not by what was thrown: no error object operation code could
// catch and alter carries it. A value TOLD that is not plain data is not told; its refusal is LATCHED as the failure is. THE
// TRANSFER BOUNDARY (`transfer`) is the one place a live diagnostic (a warning, a telling call, the fixed note: `tell`) or a
// producer's outcome leaves the engine: it reads, asks ONE GATE (`latched`), and calls the recipient last. The run's ONE final
// hand-over (`finish`) decides the answer by the latch, and after it a hand-over that fails fails ALONE. What a latched failure
// answers is THE EDGE below: its exact code is promised for an admissible, stable plain-data payload only.
// THE EDGE OF THE PROMISE (as stated in docs/architecture/hosted-operations.md): At the named embedding diagnostic exits, the engine
// transfers only the diagnostic payload it read, or its prescribed fixed diagnostic. Engine-owned wrappers and control fields are
// not foreign payloads. Work ports, signers, the redactor and composition errors are outside this promise. For an otherwise
// admissible, stable plain-data payload, a reading failure gives `REDACTOR_CONTRACT` under full diagnostics and the fixed
// `OPERATION_FAILED` envelope under safe diagnostics. For a changing or code-running observation the exact failure code is
// unspecified, but a live delivery withheld before the terminal decision cannot leave the run successful. A later failure affects
// only that delivery.
// LIVE: a warning or an event is read with what the run knows when it is delivered; one delivered before the run obtained a token
// is not called back. The warnings an answer keeps are read again, from what the operation gave, when the run settles.
// NOT ASKED OF THE REDACTOR - constants of the engine's, with nothing of a run in them: the safe note of withheld warnings as
// the hook is told it, and the fixed envelope a failed safe run answers (safe-envelope.js) - both read by the engine's rule
// alone, known tokens and shapes - and a rejection's words.
//
// The command line's own engines are read as they always were, by a reading its host hands the internal factory
// (scripts/host/command-line-redaction.js); nothing in this folder knows it, and the public entry has no way to it.

const { CODES } = require('./errors.js');
const { listedCode } = require('./support/refusal.js');

// The floor below which output-redaction.js sees no access token; the reading keeps it, so it never takes a short, common string.
const MIN_SECRET_LENGTH = 16;

// The rule, loaded when a reading first reads a text: an engine that only describes itself loads none of it. The require stays a
// literal, so the hosted bundle and the import graph follow it.
const rule = () => require('./contract/output-redaction.js');

// The port methods through which an operation TELLS its host something as it goes (see TWO KINDS OF EXIT).
const SINKS = Object.freeze({ environment: Object.freeze(['emit', 'log', 'line', 'warn']), files: Object.freeze(['report']) });

const STAND_IN = '<token>';
// The fixed words of the engine's own diagnostics: nothing of a run, of a redactor or of a thrown value in them.
const WORDS = Object.freeze({
  REDACTOR_CONTRACT: 'what the run hands back could not be read: the host\'s redactor failed, a value could not be read, or a text holds too many ways to read a token; the answer is withheld',
  NOT_PLAIN_DATA: 'what the operation told its host is not plain data; it is not handed over',
  RUN_FAILED: 'the run failed outside its operation; what was thrown is not handed back',
});
// An error this module makes, known by a private mark (the idiom of support/refusal.js): its KIND, and for a refused value the
// words that say where it sat, are read from the mark, never from its public members - which whoever caught it may have changed.
class Made { constructor(error) { return error; } }
class Own extends Made {
  #kind;
  #words;
  constructor(error, kind, words) { super(error); this.#kind = kind; this.#words = words; }
  static kindOf(value) { return value !== null && typeof value === 'object' && #kind in value ? value.#kind : undefined; }
  static wordsOf(value) { return value.#words; }
}
// A fresh error of the engine's, each time: no two answers share one, so nothing done to one changes another.
const fixed = (kind, words = WORDS[kind]) => new Own(Object.assign(new Error(words), { code: kind }), kind, words);

// A member named as a credential, beyond the names the shape rule reads in a text of JSON (shapeReplacer): the Authorization header
// and the secret fields of a connection string (token-shapes.js), compared without case, as a header's and a connection string's
// names are (https://www.rfc-editor.org/rfc/rfc9110#section-5.1).
const NAMED = new Set(['authorization', 'proxy-authorization', 'password', 'pwd', 'clientsecret', 'accountkey', 'sharedaccesskey', 'sharedaccesssignature']);

// Plain data in any realm: a host may hand the engine values made in another one (a `vm` context, a worker's structured clone), and
// there `Object.prototype` is a different object. So the test is the shape, not the identity: an object whose prototype is null or is
// a root prototype (one with no prototype of its own), and whose built-in tag is `Object` - which a Map, a Date or a boxed String is not.
function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Object.prototype.toString.call(value) !== '[object Object]') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === null || Object.getPrototypeOf(proto) === null;
}

// The built-in tag holds in every realm (an Error made in a `vm` context fails `instanceof Error` here), and covers each subclass.
const isError = (value) => Object.prototype.toString.call(value) === '[object Error]';

// A producer's failure as a text. A text message is used as it is; otherwise the name and message are each read ONCE into a snapshot
// the engine owns and formatted by the language's own Error formatting (captured here) - the exception is never converted, formatted
// or told by its tag; a field that IS the exception is a failure of this reading. A primitive runs no code, and is its own text.
const formatError = Error.prototype.toString;
function messageOf(error) {
  if (error === null || (typeof error !== 'object' && typeof error !== 'function')) return String(error);
  const message = error.message;
  if (typeof message === 'string') return message;
  const name = error.name;
  if (name === error || message === error) throw new Error('a field of the failure is the failure itself');
  return formatError.call({ __proto__: null, name, message });
}

// What a refused value is, for the message: its type or built-in tag, never its contents or a name its code chose.
function kindOf(value) {
  if (typeof value !== 'object') return `a ${typeof value}`;
  const tag = Object.prototype.toString.call(value).slice(8, -1);
  return tag === 'Object' ? 'an instance of a class' : `a ${tag}`;
}

// An Error's fields that are kept apart from its own enumerable ones: `stack` is dropped (it names the host's files and repeats the
// message - a diagnostic of the host, not data of the answer), and the others are written in this order.
const ERROR_FIELDS = new Set(['name', 'message', 'stack', 'cause', 'errors']);
// A value a member named as a credential can carry one in: what shapeReplacer takes for one (a non-empty text, a number, a list
// or an object with something in it), and an Error - whose message is not among its enumerable members, but is what it says.
const carries = (value) => (typeof value === 'string' && value !== '') || typeof value === 'number' || (value !== null && typeof value === 'object' && (isError(value) || Object.keys(value).length > 0));
// A piece of a hand-over that was left out (an optional piece that is not plain data): it takes no further step.
const LEFT_OUT = Symbol('left out');

/**
 * The reading of one run.
 * @param {(text: string, secrets: string[]) => string} [redact] the host's redactor, when it handed one (anything but a function is none)
 */
function createRedactionScope(redact) {
  const host = typeof redact === 'function' ? redact : null;
  const secrets = [];
  // The noted tokens as the rule reads them (its needles and their tables: two 64 KiB maps among them), made when a text is first
  // read and again only once another token was noted - never for each string of a result that may hold thousands.
  let prepared = null;
  let preparedFor = 0;
  // What the run has LATCHED (see A FAILURE): the reading's failure, and the words of a value told that was not plain data - state
  // of this closure, which nothing outside it can set, clear or alter. Once the answer is decided (`settle`, by `finish` alone)
  // neither governs anything: a hand-over that fails then fails alone, and the next is read on its own - after a failed run too.
  let failed = false;
  let refused = null;
  let settled = false;
  // THE one question, asked by the gate and the finalizer: has this run latched anything, and which (the failure wins).
  const latched = () => (settled ? null : failed ? 'REDACTOR_CONTRACT' : refused !== null ? 'NOT_PLAIN_DATA' : null);
  // The values step 1 has read, by identity, so that an answer read as it was settled is not read from the start again.
  const read = new WeakSet();
  const fail = () => { if (!settled) failed = true; return fixed('REDACTOR_CONTRACT'); };
  // ONE LOOK of the engine's at a value it prepares to hand over (see A FAILURE): whatever is thrown while it is observed is the
  // reading's failure, whatever was thrown, marked here before any catch sees it.
  const look = (observe) => { try { return observe(); } catch { throw fail(); } };

  const note = (secret) => { if (typeof secret === 'string' && secret.length >= MIN_SECRET_LENGTH && !secrets.includes(secret)) secrets.push(secret); };

  // The rule, for one reading of a value: `pass(form)(value, where)` answers the copy, with the tokens the run knows when it is made.
  // `form` is how texts are read (token-shapes.js): 'data' - what a caller asked for, but for a member that says what failed (formWithin) - or 'text', the tool's own words: `words`.
  function pass(form) {
    const { prepare, redactWith, redactShapes, shapeReplacer, namesCredential, formWithin, textForm } = rule();
    if (preparedFor !== secrets.length) {
      prepared = prepare([...secrets]);
      preparedFor = secrets.length;
    }
    const tokens = secrets.length > 0 ? prepared : null;
    const text = (given, as) => {
      if (tokens === null || given === '') return redactShapes(given, textForm(as));
      let out;
      try {
        out = redactWith(tokens, given);
      } catch (thrown) {
        // A text that holds too many ways to read a token to be read (output-redaction.js MAX_READINGS, a RangeError).
        if (thrown instanceof RangeError) throw fail();
        throw thrown;
      }
      return redactShapes(out, textForm(as));
    };
    // A member named as a credential: in the tool's own words its value is one whatever it looks like, in what a caller asked for only an opaque run.
    const named = (key, item) => namesCredential(key, item) || form === 'text' && look(() => carries(item)) && (shapeReplacer(key, 1) !== 1 || NAMED.has(key.toLowerCase()));
    return (value, where) => walk(value, where, text, named, form === 'text' ? 'words' : form, formWithin);
  }

  // `value` copied, each text and member name through `text`:
  //   - numbers, booleans, null and undefined are kept; arrays and plain objects are copied;
  //   - an Error becomes a plain object: { name, message, ...its own enumerable fields, cause?, errors? }, each read in turn (an HTTP
  //     failure often carries the request it failed on, headers and all, in such a field or in its cause);
  //   - anything else - a Map, a Set, a typed array, a Date, a class instance, a function, a symbol, a bigint, a cycle - is
  //     refused, saying where the value sat (`where` names the root), never what it held.
  // Each observation of the value is one `look`; the refusal, the texts and the walk into a member are outside it.
  function walk(value, where, text, named, form = undefined, within = () => undefined) {
    const refuse = (at, kind) => { throw fixed('NOT_PLAIN_DATA', `${at} is ${kind}, not plain data: an operation answers JSON-serializable data only, so it is not handed back`); };
    // `ancestors` is the path from the root: a value met again on it is a cycle. The same object twice side by side is not one.
    const visit = (v, at, ancestors, as) => {
      if (typeof v === 'string') return text(v, as);
      if (v === null || v === undefined || typeof v === 'number' || typeof v === 'boolean') return v;
      if (typeof v !== 'object') return refuse(at, kindOf(v));
      if (ancestors.includes(v)) return refuse(at, 'a cycle');
      const inner = [...ancestors, v];
      if (look(() => Array.isArray(v))) {
        const copy = [];
        // Its length is looked at once: a second look could answer otherwise, or run code outside the look.
        const length = look(() => Number(v.length));
        for (let i = 0; i < length; i += 1) copy.push(visit(look(() => v[i]), `${at}[${i}]`, inner, as));
        return copy;
      }
      const fields = (entries, how = as) => {
        const copy = {};
        for (const [k, item] of entries) {
          const key = text(k, form);
          // Defined, not assigned: an own '__proto__' key assigned would set the copy's prototype instead.
          Object.defineProperty(copy, key, { value: named(key, item) ? STAND_IN : visit(item, `${at}.${key}`, inner, within(how, key)), enumerable: true, writable: true, configurable: true });
        }
        return copy;
      };
      if (look(() => isPlainObject(v))) return fields(look(() => Object.entries(v)));
      if (!look(() => isError(v))) return refuse(at, look(() => kindOf(v)));
      const own = (key) => Object.prototype.hasOwnProperty.call(v, key);
      return fields(look(() => [
        ['name', String(v.name)],
        ['message', String(v.message)],
        ...Object.entries(v).filter(([key]) => !ERROR_FIELDS.has(key)),
        ...(own('cause') ? [['cause', v.cause]] : []),
        ...(own('errors') ? [['errors', v.errors]] : []),
      ]), within(as, 'error'));
    };
    return visit(value, where, [], form);
  }

  // The host's redactor, for one text, handed a list of its own each time (what it does to that list changes nothing the engine
  // reads with). Anything it does but answer a string fails the reading, and the text is not handed.
  const asked = (text) => {
    let answered;
    try { answered = host(text, [...secrets]); } catch { throw fail(); }
    if (typeof answered !== 'string') throw fail();
    return answered;
  };
  const never = () => false;

  // Step 1 alone, for a piece read as the run settles (the dispatch needs a value that is not plain data refused then): the copy,
  // remembered so that the hand-over does not read it from the start again. Throws that refusal, or the failure.
  function first(value, where, form) {
    if (latched() === 'REDACTOR_CONTRACT') throw fixed('REDACTOR_CONTRACT');
    const copy = pass(form)(value, where);
    if (copy !== null && typeof copy === 'object') read.add(copy);
    return copy;
  }

  // ONE HAND-OVER (see the head of this file): `pieces` are { value, where, form, optional? } - `optional` leaves a piece that is
  // not plain data out (undefined) instead of refusing. Throws the refusal (isRefusal) or the failure, and then nothing is handed.
  // What the run latched withholds it, asked before and after it is read; `answers` is the kind the finalizer's own hand-over
  // answers (the refusal it delivers), which that latch does not withhold.
  const withheld = (answers) => { const kind = latched(); if (kind !== null && kind !== answers) throw fixed(kind); };
  function handOver(pieces, answers = null) {
    withheld(answers);
    let values = pieces.map(({ value, where, form, optional }) => {
      if (value !== null && typeof value === 'object' && read.has(value)) return value;
      try {
        return pass(form)(value, where);
      } catch (thrown) {
        if (!optional || Own.kindOf(thrown) !== 'NOT_PLAIN_DATA') throw thrown;
        return LEFT_OUT;
      }
    });
    if (host !== null) values = values.map((value, at) => (value === LEFT_OUT ? value : walk(value, pieces[at].where, asked, never)));
    values = values.map((value, at) => (value === LEFT_OUT ? undefined : pass(pieces[at].form)(value, pieces[at].where)));
    // Asked again immediately before the hand-over: a failure or a refusal met - and caught - while it was read withholds it too.
    withheld(answers);
    return values;
  }

  // The rule alone, for a constant of the engine's (see NOT ASKED OF THE REDACTOR): whatever the reading's state.
  const own = (value, form) => pass(form)(value, 'a note');

  return Object.freeze({
    note,
    handOver,
    first,
    own,
    // The reading of one value (tests of the rule use it): a hand-over of one piece.
    scrub: (value, where = 'the value', { form = 'data' } = {}) => handOver([{ value, where, form }])[0],
    secrets: () => [...secrets],
    wasRead: (value) => value !== null && typeof value === 'object' && read.has(value),
    isRefusal: (thrown) => Own.kindOf(thrown) === 'NOT_PLAIN_DATA',
    refusalWords: (thrown) => Own.wordsOf(thrown),
    // A value that could not be READ (something threw while it was observed): the reading's failure, latched until the run's answer
    // is decided, and the fresh error that says so; `look(observe)` marks it at the observation itself.
    unread: fail,
    look,
    // A value told that is not plain data: its refusal's words, latched (the first, until the run's answer is decided).
    refuse: (thrown) => { if (!settled && refused === null) refused = Own.wordsOf(thrown); },
    refusedWords: () => refused,
    latched,
    settle: () => { settled = true; },
  });
}

/**
 * One run's reading, as the engine's dispatch uses it (create-with-profile.js): the tokens the run notes, its warnings, what it
 * tells its host through a port, and what it settles. `redactor()` answers the host's redactor, taken when the engine was made.
 * @param {{ redactor: () => unknown, full: boolean, onWarning: Function | null, scope?: object }} run `scope`, the run's own when
 *   the dispatch opened it before the request was admitted (one scope per run: its admission, its reading and its final hand-over)
 */
function openReading({ redactor, full, onWarning, scope: given }) {
  const scope = given || createRedactionScope(redactor());
  // The warnings as the operation gave them: the answer's are read from these when the run settles, with every token the run has
  // obtained by then, so the host's redactor is asked once for the text delivered now and once for the text the answer keeps.
  const warnings = [];
  // A value told that is not plain data is not kept or passed on; its words are latched in the scope, and the run's answer says so.
  const latch = scope.refuse;
  // A live delivery ABANDONED because preparing it failed is recorded on the run here, by where it happened, not by what was thrown:
  // a refusal is latched; anything else is the reading's failure. Answers the fixed error that stands in its place.
  const abandon = (thrown) => (scope.isRefusal(thrown) ? (latch(thrown), fixed('NOT_PLAIN_DATA')) : scope.unread());
  // THE TRANSFER BOUNDARY (see A FAILURE): `prepare` reads what is handed, the gate is asked, and the recipient is called last,
  // outside any catch, so what it throws is its own. `to`: { warning } the live hook, { sink, port } a telling method, { hook } a
  // fixed note (called with no receiver), { settle } the promise for a producer's outcome, {} a producer's synchronous answer;
  // `fails` hands what was read as a failure; `quiet` answers a withheld delivery with nothing ('refusal': only a refusal; 'all').
  const transfer = (prepare, to) => {
    let value;
    let withheld = false;
    try { value = prepare(); } catch (thrown) { withheld = true; value = abandon(thrown); }
    const kind = scope.latched();
    if (kind !== null) { withheld = true; value = fixed(kind); }
    if (withheld || to.fails) {
      if (to.settle) return to.settle.reject(value);
      if (withheld && (to.quiet === 'all' || (to.quiet === 'refusal' && scope.isRefusal(value)))) return undefined;
      throw value;
    }
    if (to.settle) return to.settle.resolve(value);
    if ('warning' in to) {
      warnings.push(to.warning);
      // Under 'full' a warning reaches the host as the run goes, read with what the run knows now; under 'safe' only a fixed note does.
      if (full && onWarning) onWarning(value);
      return undefined;
    }
    if (to.port) return Reflect.apply(to.sink, to.port, value);
    const hook = to.hook;
    return hook ? hook(value) : value;
  };
  const warn = (message) => transfer(() => scope.handOver([{ value: message, where: 'a warning', form: 'text' }])[0], { warning: message, quiet: 'refusal' });
  // A failure while a settled value is read is the reading's, recorded where it happens (an explicit refusal is answered as one).
  const settling = (read) => { try { return read(); } catch (thrown) { if (!scope.isRefusal(thrown)) scope.unread(); throw thrown; } };
  // The dispatch's settlement of a full answer ({ ok, op, result, warnings, error? }): step 1 of its hand-over, so that a value
  // that is not plain data is refused where the dispatch can answer it (`refuseNotPlain({ message }, warnings)`). The cause stays
  // on the error as it was thrown, out of sight: deliverAnswer reads it, or leaves it out, when the answer is handed over.
  function settleFull(envelope, refuseNotPlain) {
    let kept;
    try {
      kept = settling(() => scope.first(envelope.warnings, 'warnings', 'text'));
    } catch (thrown) {
      if (!scope.isRefusal(thrown)) throw thrown;
      return refuseNotPlain({ message: scope.refusalWords(thrown) }, []);
    }
    // A value told that was not handed is the run's answer whatever else the run answers - its operation's own failure too.
    if (scope.refusedWords() !== null) return refuseNotPlain({ message: scope.refusedWords() }, kept);
    try {
      return settling(() => {
        const settled = { ...envelope, result: scope.first(envelope.result, 'result', 'data'), warnings: kept };
        if (envelope.error) {
          settled.error = scope.first(scope.look(() => ({ ...envelope.error })), 'error', 'text');
          const cause = scope.look(() => ('cause' in envelope.error ? [envelope.error.cause] : null));
          if (cause !== null) Object.defineProperty(settled.error, 'cause', { value: cause[0], enumerable: false });
        }
        return settled;
      });
    } catch (thrown) {
      if (!scope.isRefusal(thrown)) throw thrown;
      return refuseNotPlain({ message: scope.refusalWords(thrown) }, kept);
    }
  }
  // A producer handed to a telling method: the host calls it, while the run goes or after, and is handed its answer as one
  // hand-over, through the transfer boundary. PRODUCTION is the producer's: calling `produce`, and the assimilation of what it made
  // as the language does it (a thenable's `then` in the promise-resolution job); only a same-constructor Promise's OVERRIDE of `then`
  // is called synchronously with one argument, and what it returns or later throws is production, even after it called that
  // argument. What production throws or rejects with is handed as its message, read once. READING - one classification read of a
  // promise's `then`, that message, the answer - is the reading's. The promise handed back is the engine's: only `transfer` settles it.
  const answer = (value, where) => () => scope.handOver([{ value, where, form: 'text' }])[0];
  const failure = (error, where) => () => new Error(scope.handOver([{ value: scope.look(() => messageOf(error)), where, form: 'text' }])[0]);
  const producer = (produce, where) => (...args) => {
    let made;
    try {
      made = produce(...args);
    } catch (error) {
      return transfer(failure(error, where), { fails: true });
    }
    if (made === null || (typeof made !== 'object' && typeof made !== 'function')) return transfer(answer(made, where), {});
    let then;
    try {
      then = scope.look(() => made.then);
    } catch (thrown) {
      return transfer(() => { throw thrown; }, {});
    }
    if (typeof then !== 'function') return transfer(answer(made, where), {});
    let produced;
    let settle;
    const out = new Promise((resolve, reject) => { settle = { resolve, reject }; });
    try {
      // Promise.resolve keeps a same-constructor promise as it is (reading its `constructor`, as the language does). Only an actual
      // OVERRIDE of `then` is called here, its answer assimilated by a job of the language's own; any other is observed directly. The
      // reaction's attachment is production too: its species lookup may throw at once, and that is handed over as a failure.
      produced = Promise.resolve(made);
      if (produced === made && then !== Promise.prototype.then) {
        const returned = Reflect.apply(then, made, [(value) => value]);
        produced = Promise.resolve().then(() => returned);
      }
      Promise.prototype.then.call(produced, (value) => transfer(answer(value, where), { settle }), (error) => transfer(failure(error, where), { settle, fails: true }));
    } catch (error) {
      return transfer(failure(error, where), { fails: true });
    }
    return out;
  };
  // The pinned ports an operation is handed (bindings.js pinPorts), with each SINK it declared handing over what it is told: one
  // call with all its arguments is one hand-over; a function among them is handed as a producer. A value that is not plain data
  // is not told, and the run's answer then says so, as for a warning.
  function ports(pinned) {
    if (pinned === null || typeof pinned !== 'object') return pinned;
    let out = pinned;
    for (const [capability, methods] of Object.entries(SINKS)) {
      const port = pinned[capability];
      if (port === null || typeof port !== 'object' || !Object.isFrozen(port)) continue;
      const sinks = methods.filter((method) => Object.prototype.hasOwnProperty.call(port, method) && typeof port[method] === 'function');
      if (sinks.length === 0) continue;
      const reads = { ...port };
      for (const method of sinks) {
        const to = { port, quiet: 'refusal' };
        reads[method] = (...args) => transfer(() => {
          const pieces = [];
          const slots = args.map((arg, at) => {
            const where = `what ${capability}.${method} is told[${at}]`;
            return typeof arg === 'function' ? producer(arg, where) : pieces.push({ value: arg, where, form: 'text' }) - 1;
          });
          const values = scope.handOver(pieces);
          const told = slots.map((slot) => (typeof slot === 'number' ? values[slot] : slot));
          to.sink = port[method];
          return told;
        }, to);
      }
      if (out === pinned) out = { ...pinned };
      out[capability] = Object.freeze(reads);
    }
    return out === pinned ? pinned : Object.freeze(out);
  }
  return Object.freeze({
    note: scope.note,
    secrets: scope.secrets,
    warn,
    warnings,
    // What the dispatch asks: was a value told that is not plain data (a fresh object of its words each time, or null).
    refusedWarning: () => (scope.refusedWords() === null ? null : { code: CODES.NOT_PLAIN_DATA, message: scope.refusedWords() }),
    // The words of that refusal, as `finish` asks once the outcome was read (null when nothing told was refused).
    refusedWords: scope.refusedWords,
    // The run's answer, decided ONCE, by `finish` and nothing else, after the last reading that could call back into the engine:
    // what the run latched (the scope's one question). Settles the reading: from here nothing latched governs a later hand-over
    // (see A FAILURE).
    decide: () => { const decided = scope.latched(); scope.settle(); return decided; },
    settleFull,
    safeResult: (value) => settling(() => scope.first(value, 'result', 'data')),
    isRefusal: scope.isRefusal,
    // What the dispatch throws as it settles a run whose reading failed (a fresh error, or null): run() answers it in its own words.
    failure: () => (scope.latched() === 'REDACTOR_CONTRACT' ? fixed('REDACTOR_CONTRACT') : null),
    // A constant of the engine's told to a hook (the safe note of withheld warnings): read by the rule alone - the tokens the run
    // knows, and the shapes - not handed to the host's redactor (see NOT ASKED OF THE REDACTOR), and through the transfer boundary:
    // a note withheld (its preparation failed, or the run latched anything) is not delivered, and nothing is thrown at the caller,
    // so what the caller catches is the hook's own.
    tell: (hook, note) => transfer(() => scope.own(note, 'text'), { hook, quiet: 'all' }),
    ports,
    scope,
  });
}

/**
 * The envelope run() returns, handed over: ONE hand-over of all its pieces (see the head of this file), read by `scope` - the
 * run's, or one opened for a refusal made before the request was admitted, read with no token by the same three steps. `ownOp`
 * says the envelope's `op` is a registered operation's id; in a refusal made before the request was admitted it is the caller's
 * text, said back, and is read. The cause is a piece once the run has obtained a token (left out when it cannot be made plain);
 * before that the engine does not look into it, and hands over in its place the failure's code when it is one of the engine's
 * listed codes (support/refusal.js listedCode: one look at an own data member) - read like any text, as a piece.
 */
function deliverAnswer(envelope, scope, ownOp, answers = null) {
  const pieces = [];
  const slot = (name, value, where, form, optional = false) => pieces.push({ name, value, where, form, optional });
  if (!ownOp && typeof envelope.op === 'string') slot('op', envelope.op, 'op', 'text');
  if (Array.isArray(envelope.warnings)) slot('warnings', envelope.warnings, 'warnings', 'text');
  if ('result' in envelope) slot('result', envelope.result, 'result', 'data');
  const error = envelope.error;
  if (error) {
    slot('error', scope.wasRead(error) ? error : scope.look(() => ({ ...error })), 'error', 'text');
    const cause = scope.look(() => Object.getOwnPropertyDescriptor(error, 'cause'));
    if (cause && 'value' in cause) {
      if (scope.secrets().length > 0) {
        slot('cause', cause.value, 'error.cause', 'text', true);
      } else {
        const code = listedCode(cause.value);
        if (code !== undefined) slot('cause', { code }, 'error.cause', 'text');
      }
    }
  }
  if (envelope.policyNotices !== undefined) slot('policyNotices', envelope.policyNotices, 'policyNotices', 'text');
  const values = scope.handOver(pieces, answers);
  const out = { ...envelope };
  pieces.forEach(({ name }, at) => {
    if (name === 'cause') return;
    out[name] = values[at];
  });
  const at = pieces.findIndex(({ name }) => name === 'cause');
  if (at !== -1 && values[at] !== undefined) Object.defineProperty(out.error, 'cause', { value: values[at], enumerable: false });
  return out;
}

/**
 * What run() rejects with, under full diagnostics: an error made here, now - never the one that was thrown: neutral words with
 * `label` (the thrown failure's listed code, when `finish` read it unchanged). What was thrown is not looked into, nor recognised by
 * what it is (an error the engine made, from this run or another, too): the engine cannot tell a host's function that threw from a
 * defect of its own without reading it, and what the run latched is known by where it happened (see A FAILURE).
 */
const rejection = (label) => (label === undefined ? fixed('RUN_FAILED') : fixed(label, `the run failed outside its operation (${label}); what was thrown is not handed back`));

/**
 * The fixed envelope a failed safe run answers (safe-envelope.js fallbackEnvelope, with what its publication is known to have
 * done): constants and the engine's own facts, read by the rule alone - the redactor is not asked, and may be what failed.
 */
const fixedAnswer = (envelope, scope) => ({ ...envelope, error: scope.own({ ...envelope.error }, 'text') });

/**
 * THE ONE FINAL HAND-OVER of an embedding run (create-with-profile.js run): every answer passes it - an operation's, a refusal
 * made before admission, a full rejection and a safe fallback. It reads everything that could call back into the engine first -
 * the outcome, a thrown failure's label, the answer a refused value makes - then decides ONCE (`decide`): the reading's failure,
 * else that refusal, else what was read or thrown. Nothing after that decision calls the host or awaits (see A FAILURE).
 * @param {object | null} outcome the envelope the run settled, or null when it threw
 * @param {unknown} thrown what was thrown when it threw
 * @param {{ reading: object | null, scope?: object, redactor: unknown, ownOp: boolean, full: boolean,
 *   notPlain: ((words: string, kept: unknown[]) => object) | null, fallback: () => object }} run `scope`, the run's when no reading
 *   was opened; `notPlain` makes the answer of a run that told a value that is not plain data; `fallback` the fixed safe envelope.
 */
function finish(outcome, thrown, { reading, scope: given, redactor, ownOp, full, notPlain, fallback }) {
  const scope = reading ? reading.scope : given || createRedactionScope(redactor);
  let failure = outcome === null ? { thrown } : null;
  let delivered = null;
  if (failure === null && !(reading && reading.refusedWords() !== null)) {
    try {
      delivered = deliverAnswer(outcome, scope, ownOp);
    } catch (error) {
      // This hand-over is the engine's own reading, so what it throws is its refusal of a value that is not plain data, or the
      // reading's failure, recorded here by where it was thrown (a value deeper than the reader's stack, which no `look` sees, too).
      failure = { thrown: error, refused: scope.isRefusal(error) };
      if (!failure.refused) scope.unread();
    }
  }
  // The listed code of a throw outside the operation, under full diagnostics: read like any text, and named only when the reading
  // leaves it as it is (a listed code that is the run's token is no label).
  let label;
  if (failure !== null && full && !failure.refused) {
    const code = listedCode(failure.thrown);
    try {
      if (code !== undefined && scope.handOver([{ value: code, where: 'error.code', form: 'text' }])[0] === code) label = code;
    } catch (error) {
      // A reading that failed here is the reading's failure, which `decide` answers; a label that cannot be read is none.
      if (!scope.isRefusal(error)) scope.unread();
    }
  }
  let refusal = null;
  const words = reading ? reading.refusedWords() : null;
  if (words !== null && typeof notPlain === 'function') {
    try {
      refusal = deliverAnswer(notPlain(words, outcome && Array.isArray(outcome.warnings) ? outcome.warnings : []), scope, ownOp, 'NOT_PLAIN_DATA');
    } catch (error) {
      refusal = { thrown: error };
      if (!scope.isRefusal(error)) scope.unread();
    }
  }
  const decided = reading ? reading.decide() : scope.latched();
  scope.settle();
  // From here: no host call, no await.
  const kind = decided || (failure !== null && failure.refused ? 'NOT_PLAIN_DATA' : null);
  if (kind === 'REDACTOR_CONTRACT') {
    if (full) throw fixed('REDACTOR_CONTRACT');
    return fixedAnswer(fallback(), scope);
  }
  if (kind === 'NOT_PLAIN_DATA') {
    if (refusal !== null && !('thrown' in refusal)) return refusal;
    if (full) throw fixed('NOT_PLAIN_DATA', 'the run\'s answer could not be made plain data, so it is not handed back');
    return fixedAnswer(fallback(), scope);
  }
  if (failure !== null) {
    if (full) throw rejection(label);
    return fixedAnswer(fallback(), scope);
  }
  return delivered;
}

module.exports = { createRedactionScope, openReading, finish, MIN_SECRET_LENGTH, SINKS };
