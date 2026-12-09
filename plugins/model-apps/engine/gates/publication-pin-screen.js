'use strict';

// The screen a create pin (scripts/host/publication-barrier.js `pinCreate`) holds every write to while it is held: reading a write
// the way the service does, and saying why one that may touch the pinned row is refused. The host's URL parser is the `url` port
// (engine/ports/url.js) and its byte bodies are read as text by the `hostBytes` port (engine/ports/host-bytes.js); the record of
// what a per-attempt pin let through belongs to one screen (makePublicationPinScreen), so two screens never share it. On Node,
// scripts/host/publication-pin-screen.js makes ONE screen over Node's parser and Buffer, which every caller of that module shares,
// as they shared the module's own record before it was split.

const { readBatchRequest } = require('../codec/batch.js');
const { dashboardKey } = require('./publication-answers.js');
const { takePorts } = require('../support/required-ports.js');

/** A row id as a pinned create names it: lowercased, without braces, or '' (dashboardKey's rule). */
const guidKey = dashboardKey;

const READ_METHODS = new Set(['GET', 'HEAD']);
const BATCH_ENDPOINT = /(?:^|\/)\$batch\/*$/i;
const PLAIN_GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// The transport sends the path `new URL(address)` makes (scripts/host/dataverse-auth.js), which resolves dot segments, so an address
// is read the same way; a relative one (a batch part writes `savedqueries` or `/api/data/v9.2/savedqueries`) is resolved
// against a root that serves only to resolve it. Escapes are decoded once, as the service decodes them (`savedquer%69es` is
// the collection), and the path is lowercased (logical names and ids are case-insensitive). A path that still holds an
// escape after that cannot be read with confidence: undefined, and refused while a pin is held.
const PIN_RESOLVE_AGAINST = 'https://service-root.invalid/api/data/v9.2/';
// The gate's refusal of a request it cannot read (engine/context/scope-lineage.js SCOPE_REFUSED, which dispatch-facets.js also
// throws for a body that is neither text nor bytes). Spelled here rather than required: that module would pull the gate's lineage
// into every loader of this screen.
const SCOPE_REFUSED = 'gate-scope-refused';

// The halt of a request whose address the host's parser could not classify: thrown, so the request is not sent and no screen reads
// it as "not a publication". `failure` is the parser's own error, kept as the cause, when it threw one.
const ADDRESS_UNREAD = 'a request was not sent: its address could not be read';
function unclassified(...failure) {
  const err = failure.length ? new Error(ADDRESS_UNREAD, { cause: failure[0] }) : new Error(ADDRESS_UNREAD);
  return Object.assign(err, { code: SCOPE_REFUSED });
}

// The pathname of the parser's answer (`answer()` asks it): the url-facts' text pathname (engine/ports/url.js), or a typed halt
// (unclassified) for an answer that is not facts with a text pathname - a parser that throws, or reads as a pathname something that
// is not text, has not classified the address. The parser's null, its own "not a URL", is answered as `null` for the caller to read.
function pathOfAnswer(answer) {
  let path;
  try {
    const facts = answer();
    if (facts === null) return null;
    path = typeof facts === 'object' || typeof facts === 'function' ? facts.pathname : undefined;
  } catch (err) {
    throw unclassified(err);
  }
  if (typeof path !== 'string') throw unclassified();
  return path;
}

/**
 * The reader of an address as a pin screens it (see PIN_RESOLVE_AGAINST), over a `url` port whose `parse` is checked and read
 * once, here, as the factories read theirs. An address whose conversion to text throws, or that the parser answers null for - where
 * `new URL` threw - is unreadable (undefined), as before the parser was taken from the caller. A parser that throws, or answers
 * anything but url-facts with a text pathname, has not classified the address: a typed halt (gate-scope-refused, its error the
 * cause), never an address read as some other. Node's does neither.
 * @param {{ parse(text: string, base?: string): object | null }} url
 * @returns {(address: *) => string | undefined}
 * @throws {TypeError & { code: 'PORT_MISSING' }} when `url.parse` is absent or not callable
 */
function pinPathReader(url) {
  const { parse } = takePorts('pinPathReader', { url }, { url: ['parse'] }).url;
  return function pinPathOf(address) {
    let text;
    try {
      text = String(address);
    } catch {
      return undefined;
    }
    const path = pathOfAnswer(() => parse(text, PIN_RESOLVE_AGAINST));
    if (path === null) return undefined;
    const decoded = path.replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
      try { return decodeURIComponent(run); } catch { return run; }
    });
    return decoded.includes('%') ? undefined : decoded.toLowerCase();
  };
}

function headerValue(headers, name) {
  if (!headers || typeof headers !== 'object') return undefined;
  for (const [k, v] of Object.entries(headers)) if (String(k).toLowerCase() === name) return v == null ? undefined : String(v);
  return undefined;
}

function readJsonText(text) {
  try {
    return { value: JSON.parse(text) };
  } catch {
    return undefined;
  }
}

// Whether a text names the pinned row's id: hyphenated (as OData writes a Guid) or as its 32 digits alone, in any case.
function namesPinnedId(pin, text) {
  const lower = String(text).toLowerCase();
  return lower.includes(pin.id) || lower.replace(/-/g, '').includes(pin.compact);
}

// Whether a parsed JSON value names the pinned id in any key or string at any depth. Parsed first, so a JSON escape
// (`"\u0061..."`) is read as the character it stands for, never matched as written.
function jsonNamesPinnedId(pin, value) {
  const stack = [value];
  while (stack.length) {
    const v = stack.pop();
    if (typeof v === 'string') {
      if (namesPinnedId(pin, v)) return true;
    } else if (v && typeof v === 'object') {
      for (const [k, item] of Object.entries(v)) {
        if (namesPinnedId(pin, k)) return true;
        stack.push(item);
      }
    }
  }
  return false;
}

// Asked as predicates: the Set and the pattern stay this module's, so no user can add a method to them or move their `lastIndex`.
// Neither holds data a screen writes: the pattern has no `g` or `y` flag, so `test` leaves its `lastIndex` alone.
const isReadMethod = (method) => READ_METHODS.has(method);
const isBatchPath = (path) => BATCH_ENDPOINT.test(path);

/**
 * One screen, with its own record of what each per-attempt pin let through. The ports are read once, here, before anything else.
 * @param {{ url: { parse(text: string, base?: string): object | null }, hostBytes: { text(body: *): string | undefined } }} ports
 *   `url`: the host's URL parser (engine/ports/url.js); `hostBytes`: the text of a byte body of the host's (engine/ports/host-bytes.js)
 * @throws {TypeError & { code: 'PORT_MISSING' }} when a port is absent, before anything is read
 */
function makePublicationPinScreen(ports) {
  const { url, hostBytes } = takePorts('makePublicationPinScreen', ports, { url: ['parse'], hostBytes: ['text'] });
  const pinPathOf = pinPathReader(url);

  // The attempt a per-attempt pin first passed (pin -> { attempt, path, text }), keyed by the pin itself: a token is an opaque
  // object the gate made, never text a request could carry.
  const attemptOf = new WeakMap();
  // The pin each such first pass let through, by its attempt's token (token -> pin), until the answer of that attempt's one
  // physical send is taken for it (answerTo).
  const passedUnder = new WeakMap();

  // The teller of the pin `attempt`'s screens let through: `(answer) =>` its owner's `onAnswer`, told the port's own answer of
  // that attempt's one physical send (the gate hands it over where the send leaves, engine/gates/effect-handle.js attemptReply).
  // Taken once: a second ask for the same token, or one for a token no pin passed under, answers null - a retry, a local
  // refusal or a sibling's reply is never told to it. Its owner's callback cannot change the reply it is told: a throw is dropped.
  function answerTo(attempt) {
    const pin = attempt !== null && typeof attempt === 'object' ? passedUnder.get(attempt) : undefined;
    if (pin === undefined) return null;
    passedUnder.delete(attempt);
    return (answer) => {
      try { pin.onAnswer(answer); } catch { /* the reply is the port's; see above */ }
    };
  }

  // Why one write is refused under `pin`, or null when it does not touch the pinned row. `inBatch`: a part of a $batch, where
  // even the matching create is refused (the pinned create is the SDK's plain POST; a change set carrying the row is not the
  // request the build made).
  //   POST <collection>                 a create: passes when it names another row by a readable id and the pinned one nowhere,
  //                                     or when it is the matching create; refused otherwise (no id, unreadable, other content);
  //   any write of <collection>(<key>)  the row, or anything addressed below it (`savedqueries(<id>)/...`): refused when the key
  //                                     is the pinned id or is not a plain id (an alternate key may name the same row);
  //   any other write                   refused when its address or its body names the pinned id (a JSON body parsed first).
  function screenPinnedWrite(pin, method, path, text, inBatch, attempt) {
    if (path === undefined) return `a ${method} whose address could not be read`;
    if (text === null) return `a ${method} whose body could not be read`;
    if (path.endsWith(`/${pin.collection}`) || path.endsWith(`/${pin.collection}/`) || path === pin.collection) {
      if (method !== 'POST') return `a ${method} of the ${pin.collection} collection`;
      const parsed = readJsonText(text);
      const body = parsed && parsed.value && typeof parsed.value === 'object' && !Array.isArray(parsed.value) ? parsed.value : null;
      if (!body) return 'a create whose body could not be read';
      const named = guidKey(body[pin.idField]);
      if (!named) return 'a create that names no id';
      if (named !== pin.id) return jsonNamesPinnedId(pin, body) ? 'a create of another row that names this one' : null;
      if (inBatch) return 'a create of the row inside a change set';
      // A pin asked for it (`perAttempt`) is told the token of the physical attempt the explicit gate screens (`attempt`), and
      // may pass that one attempt again: the gate screens one send at its dispatch check and at its handoff, and again for each
      // change of the barrier. Only the token the first pass was given, at the same address with the same body, is asked again;
      // any other create of the row - a second call, a retry under a new credential, identical bytes included - is refused
      // here, unasked. No token: the pin is asked exactly as before, once.
      const own = pin.perAttempt === true && attempt !== null && typeof attempt === 'object' ? attempt : undefined;
      const first = attemptOf.get(pin);
      if (first && (own === undefined || first.attempt !== own || first.path !== path || first.text !== text)) return 'a create whose content is not the draft this build made';
      let same = false;
      try { same = (own === undefined ? pin.matches(body) : pin.matches(body, own)) === true; } catch { same = false; }
      if (!same) return 'a create whose content is not the draft this build made';
      if (own !== undefined && !first) {
        attemptOf.set(pin, Object.freeze({ attempt: own, path, text }));
        if (typeof pin.onAnswer === 'function') passedUnder.set(own, pin);
      }
      pin.checked = true;
      return null;
    }
    const at = path.indexOf(`/${pin.collection}(`);
    if (at >= 0) {
      const open = at + pin.collection.length + 2;
      const close = path.indexOf(')', open);
      const raw = close < 0 ? '' : path.slice(open, close);
      const key = guidKey(raw.startsWith(`${pin.idField.toLowerCase()}=`) ? raw.slice(pin.idField.length + 1) : raw);
      if (!PLAIN_GUID.test(key)) return `a ${method} of a ${pin.collection} row named by a key that is not a plain id`;
      if (key === pin.id) return `a ${method} of the row`;
    }
    if (namesPinnedId(pin, path)) return `a ${method} addressed to the row`;
    if (text === '') return null;
    const parsed = readJsonText(text);
    if (parsed ? jsonNamesPinnedId(pin, parsed.value) : namesPinnedId(pin, text)) return `a ${method} whose body names the row`;
    return null;
  }

  // Why a $batch is refused under `pin`, or null when it is shown not to touch the pinned row: every part is read the way the
  // service reads it (engine/codec/batch.js: the boundary the Content-Type's boundary parameter declares, read quote-aware at the batch and at each change set, change sets opened, each part one request
  // with its body text) and screened as a write of its own. A body that cannot be read as a batch is refused: what it would
  // write cannot be shown. A part addressed to an earlier part's row by its Content-ID (`$1/...`) touches the row that part
  // creates, and every create part is screened itself (one that names the pinned row, or no id, is refused), so such a
  // reference needs no rule of its own.
  function screenPinnedBatch(pin, text, contentType) {
    if (text === null) return 'a change set whose body could not be read';
    const batch = readBatchRequest(text, contentType);
    if (batch.problem) return `a change set that could not be read (${batch.problem}), which may carry it`;
    for (const op of batch.operations) {
      const method = String(op.method || '').toUpperCase();
      if (READ_METHODS.has(method)) continue;
      const path = pinPathOf(op.target);
      if (path !== undefined && BATCH_ENDPOINT.test(path)) return 'a change set that holds another batch';
      const why = screenPinnedWrite(pin, method, path, op.body == null ? '' : op.body, true);
      if (why) return `${why}, in a change set`;
    }
    return null;
  }

  // A request's path and its body as text, as the barrier reads them (scripts/host/publication-barrier.js screenPublish, isPublish).
  // The address is handed to the parser with no base, as the text `new URL(String(url))` read: no address at all as '' (Node's URL
  // rejected every such value's text). A value whose conversion to text throws is converted once more, outside, and that throw is
  // the caller's, as it was. What the parser answers must be url-facts with a text pathname; anything else - its null included, a
  // throw, a pathname that is not text - has not classified the address, so the request is halted unsent and typed (unclassified),
  // never read as an address that names no publication. The base read the raw text where Node's URL threw; that reading is the Node
  // binding's own parser now (scripts/host/publication-pin-screen.js), so the local route reads every address as it did.
  function pathnameOf(address) {
    let text = '';
    if (address) {
      try {
        text = String(address);
      } catch {
        text = String(address || '');
      }
    }
    const path = pathOfAnswer(() => url.parse(text));
    if (path === null) throw unclassified();
    return path;
  }

  // A string as it is, the host's bytes as UTF-8 (a malformed sequence replaced, a byte order mark kept: hostBytes.text), no body
  // as '', and anything else - a value the host does not hold as its byte body (on Node a plain Uint8Array) - as null, a body that
  // cannot be read. A reader that throws on a body halts the request unsent with the gate's refusal code, the reader's error its
  // cause: a broken port is a fault, never a body that could not be read (a $batch of which the barrier's publish screen refuses
  // 409 publication-withheld). Node's reader never throws here.
  function bodyText(body) {
    if (typeof body === 'string') return body;
    let text;
    try {
      text = body == null ? undefined : hostBytes.text(body);
    } catch (err) {
      throw Object.assign(new Error('a request was not sent: its body could not be read', { cause: err }), { code: SCOPE_REFUSED });
    }
    if (typeof text === 'string') return text;
    return body == null ? '' : null;
  }

  return Object.freeze({ isReadMethod, isBatchPath, pinPathOf, headerValue, screenPinnedWrite, screenPinnedBatch, answerTo, pathnameOf, bodyText });
}

module.exports = { makePublicationPinScreen, pinPathReader, headerValue, isBatchPath };
