'use strict';

// The screen a create pin (scripts/lib/publication-barrier.js `pinCreate`) holds every write to while it is held: reading a write
// the way the service does, and saying why one that may touch the pinned row is refused. The host's URL parser is the `url` port
// (engine/ports/url.js), and the record of what a per-attempt pin let through belongs to one screen (makePublicationPinScreen), so
// two barriers never share it. On Node, scripts/lib/publication-pin-screen.js binds one screen to Node's parser, as the module was
// before it was split, and keeps reading a request body as text there: telling a Buffer from other bytes is the host's.

const { readBatchRequest } = require('../codec/batch.js');
const { dashboardKey } = require('./publication-answers.js');
const { requirePorts } = require('../support/required-ports.js');

/** A row id as a pinned create names it: lowercased, without braces, or '' (dashboardKey's rule). */
const guidKey = dashboardKey;

const READ_METHODS = new Set(['GET', 'HEAD']);
const BATCH_ENDPOINT = /(?:^|\/)\$batch\/*$/i;
const PLAIN_GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PIN_RESOLVE_AGAINST = 'https://service-root.invalid/api/data/v9.2/';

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
// (`"\u0061…"`) is read as the character it stands for, never matched as written.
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
const isReadMethod = (method) => READ_METHODS.has(method);
const isBatchPath = (path) => BATCH_ENDPOINT.test(path);

/**
 * One screen: its own record of what each per-attempt pin let through. `url`: the host's URL parser (engine/ports/url.js); a parse
 * that fails answers null, where `new URL` threw, and is read the same way.
 * @param {{ url: { parse(text: string, base?: string): object | null } }} ports
 */
function makePublicationPinScreen(ports) {
  requirePorts('makePublicationPinScreen', ports, { url: ['parse'] });
  const { url } = ports;
  // The transport sends the path `new URL(address)` makes (scripts/lib/dataverse-auth.js), which resolves dot segments, so an address
  // is read the same way; a relative one (a batch part writes `savedqueries` or `/api/data/v9.2/savedqueries`) is resolved
  // against a root that serves only to resolve it. Escapes are decoded once, as the service decodes them (`savedquer%69es` is
  // the collection), and the path is lowercased (logical names and ids are case-insensitive). A path that still holds an
  // escape after that cannot be read with confidence: undefined, and refused while a pin is held.
  function pinPathOf(address) {
    let path;
    try {
      path = url.parse(String(address), PIN_RESOLVE_AGAINST).pathname;
    } catch {
      return undefined;
    }
    const decoded = path.replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
      try { return decodeURIComponent(run); } catch { return run; }
    });
    return decoded.includes('%') ? undefined : decoded.toLowerCase();
  }

  // The attempt a per-attempt pin first passed (pin -> { attempt, path, text }), keyed by the pin itself: a token is an opaque
  // object the gate made, never text a request could carry.
  const attemptOf = new WeakMap();
  // The pin each such first pass let through, by its attempt's token (token -> pin), until the answer of that attempt's one
  // physical send is taken for it (answerTo).
  const passedUnder = new WeakMap();

  // The teller of the pin `attempt`'s screens let through: `(answer) =>` its owner's `onAnswer`, told the port's own answer of
  // that attempt's one physical send (the gate hands it over where the send leaves, engine/gates/effect-handle.js attemptReply).
  // Taken once: a second ask for the same token, or one for a token no pin passed under, answers null — a retry, a local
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
  //   any write of <collection>(<key>)  the row, or anything addressed below it (`savedqueries(<id>)/…`): refused when the key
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
      // any other create of the row — a second call, a retry under a new credential, identical bytes included — is refused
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
  // write cannot be shown. A part addressed to an earlier part's row by its Content-ID (`$1/…`) touches the row that part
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

  // A request's path, as the barrier reads it (scripts/lib/publication-barrier.js screenPublish, isPublish).
  function pathnameOf(address) {
    try {
      return url.parse(String(address)).pathname;
    } catch {
      return String(address || '');
    }
  }

  return Object.freeze({ isReadMethod, isBatchPath, pinPathOf, headerValue, screenPinnedWrite, screenPinnedBatch, answerTo, pathnameOf });
}

module.exports = { makePublicationPinScreen };
