'use strict';

// The publication barrier's pure keys and local answers (scripts/host/publication-barrier.js), in a module of their own so
// the barrier stays within its size budget, and in the engine because they need no Node. Nothing here holds state: the
// ambient barrier and the explicit route's port (publishScreen) answer with these, so both routes name a scope and refuse
// a publish with one text — and read a cut publish's emptiness alike (withoutEmptyElements, with the gate's trim).

/** Lowercased table logical name, or '' for anything that is not a non-empty string. */
function tableKey(table) {
  return typeof table === 'string' ? table.trim().toLowerCase() : '';
}

/** Lowercased dashboard (systemform) id without braces, or '' for anything that is not a non-empty string. */
function dashboardKey(id) {
  return typeof id === 'string' ? id.trim().replace(/^\{|\}$/g, '').toLowerCase() : '';
}

// What a request the gate does not dispatch is answered with, in the transport's own shape (makeRequest,
// host/dataverse-auth.js: { statusCode, headers, body }). `nothingLeft`: every table it named is withheld,
// so it would publish nothing — answered as an accepted publish of nothing (204). Otherwise the request
// cannot be cut down (a publish of everything, a change set) and is refused with a status the build's
// retry policy reads as final (409, host/retry-policy.js), so it is never sent again in this run.
function withheldAnswer(nothingLeft, message) {
  if (nothingLeft) return { statusCode: 204, headers: {}, body: '' };
  return {
    statusCode: 409,
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ error: { code: 'publication-withheld', message } }),
  };
}

// What a send permit answers a publish request it refuses because the request does not publish exactly the permit's
// scope: a final status (409, host/retry-policy.js), so the client does not send it again.
function refusedAnswer(message) {
  return {
    statusCode: 409,
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ error: { code: 'publication-refused', message } }),
  };
}

// A send permit's own scope as its hold names it (`account`, `dashboard <id>`), or a falsy value when `scope` names none;
// and the three answers of a permit's publish that is not sent. Shared by withSendPermit/permitted and publishScreen (the
// explicit route's port), so both routes refuse with one text.
function permitOwn(scope) {
  return scope.type === 'dashboard' ? (dashboardKey(scope.id) && `dashboard ${dashboardKey(scope.id)}`) : tableKey(scope.table);
}
function permitSentOnceAnswer(own) {
  return withheldAnswer(false, `a second publish request of the managed publication of ${own} was not sent: it is sent once`);
}
function permitRefusedAnswer(own, targets) {
  return refusedAnswer(`a publish request under the managed publication of ${own} was not sent: it ${targets ? `names ${targets.length ? targets.join(', ') : 'nothing'}` : 'cannot be shown to publish only that scope'}`);
}
function permitWithheldAnswer(own) {
  return withheldAnswer(false, `the managed publish of ${own} was not sent: it is withheld in this run`);
}

// Code units ECMAScript reads as white space or a line terminator — the set /\s/ and String.prototype.trim read
// (https://tc39.es/ecma262/#sec-white-space, https://tc39.es/ecma262/#sec-line-terminators; USP is Unicode's Zs).
const isSpace = (c) => c === 0x20 || (c >= 0x09 && c <= 0x0d) || c === 0xa0 || c === 0x1680 || (c >= 0x2000 && c <= 0x200a)
  || c === 0x2028 || c === 0x2029 || c === 0x202f || c === 0x205f || c === 0x3000 || c === 0xfeff;
const isNameStart = (c) => (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || c === 0x5f;
const isName = (c) => isNameStart(c) || (c >= 0x30 && c <= 0x39) || c === 0x2e || c === 0x2d;
const [TAG, NAME, REST, SLASH, SPACE, CLOSE] = [0, 1, 2, 3, 4, 5];

/**
 * `xml` with every empty element removed until none is left (`<entities></entities>`, `<nodes/>`, then what held only
 * those): what the barrier and the trim answered by replacing
 *   /<([A-Za-z_][\w.-]*)(\s[^<>]*)?>\s*<\/\1>|<[A-Za-z_][\w.-]*(\s[^<>]*)?\/>/g
 * with '' until the text stopped changing — one pass a level of nesting, so quadratic in a deep ParameterXml. The same
 * answer for every text, malformed too, read in work linear in it: a match starts only at a `<`, holds no other `<` that
 * can start one, and depends only on the text up to where it is decided, so a pass's matches are every `<` that matches
 * on its own, and a `<` that did not can match in a later pass only when the `<` that stopped it was removed (the text
 * joined across the removal can complete a tag: `<a<b/>>` is `<a>` next pass; a `<<` waits on its second `<`). Each `<`
 * is read once, resumed where it stopped; `work.steps` counts the code units read.
 */
function withoutEmptyElements(xml, work = { steps: 0 }) {
  const n = xml.length;
  const [HEAD, END] = [n, n + 1];
  const next = new Int32Array(n + 2);
  const prev = new Int32Array(n + 2);
  for (let i = 0; i < n; i += 1) { next[i] = i + 1 < n ? i + 1 : END; prev[i] = i > 0 ? i - 1 : HEAD; }
  next[HEAD] = n ? 0 : END;
  prev[END] = n ? n - 1 : HEAD;
  let steps = 0;
  // The regular expression from `p` (its first alternative, then its second), resumed from `s` when given: a match's
  // last code unit; else { at: the `<` that stopped it, s: where to resume once that `<` is gone }; else null.
  const evaluate = (p, s) => {
    let { phase, at, name, last, k, tagEnd, selfClosing } = s || { phase: TAG, at: p, name: '', last: 0, k: 0, tagEnd: -1, selfClosing: false };
    const wait = (b) => ({ at: b, s: { phase, at, name, last, k, tagEnd, selfClosing } });
    const stop = (i, c) => (c === 0x3c ? wait(i) : null);
    // The first alternative failed here: a tag ending `/>` is the second's match; otherwise as stop.
    const notOpen = (i, c) => (selfClosing ? tagEnd : stop(i, c));
    for (;;) {
      const i = next[at];
      const c = i === END ? -1 : xml.charCodeAt(i);
      steps += 1;
      if (phase === TAG) {
        if (!isNameStart(c)) return stop(i, c);
        [phase, name] = [NAME, xml[i]];
      } else if (phase === NAME) {
        if (isName(c)) name += xml[i];
        else if (c === 0x3e) [phase, tagEnd] = [SPACE, i];
        else if (isSpace(c)) [phase, last] = [REST, c];
        else if (c === 0x2f) phase = SLASH;
        else return stop(i, c);
      } else if (phase === REST) {
        if (c === 0x3e) [phase, tagEnd, selfClosing] = [SPACE, i, last === 0x2f];
        else if (c === 0x3c || c < 0) return stop(i, c);
        else last = c;
      } else if (phase === SLASH) {
        return c === 0x3e ? i : stop(i, c);
      } else if (phase === SPACE) {
        const d = c === 0x3c && next[i] !== END ? xml.charCodeAt(next[i]) : -1;
        if (d === 0x2f) {
          [phase, k, at] = [CLOSE, 0, next[i]];
          continue;
        }
        // `<<`: what follows this `<` changes only when the second goes (`<a><<b/>/a>` is `<a></a>` next pass).
        if (d === 0x3c) return selfClosing ? tagEnd : wait(next[i]);
        if (!isSpace(c)) return notOpen(i, c);
      } else if (k < name.length) {
        if (c !== name.charCodeAt(k)) return notOpen(i, c);
        k += 1;
      } else {
        return c === 0x3e ? i : notOpen(i, c);
      }
      at = i;
    }
  };
  const waiting = new Map();
  let pending = [];
  for (let i = 0; i < n; i += 1) if (xml.charCodeAt(i) === 0x3c) pending.push([i, null]);
  while (pending.length) {
    const removed = [];
    for (const [p, s] of pending) {
      const r = evaluate(p, s);
      if (typeof r === 'number') removed.push([p, r]);
      else if (r) waiting.set(r.at, [...(waiting.get(r.at) || []), [p, r.s]]);
    }
    pending = [];
    for (const [p, e] of removed) {
      next[prev[p]] = next[e];
      prev[next[e]] = prev[p];
      pending.push(...(waiting.get(p) || []));
      waiting.delete(p);
    }
  }
  // What is left is copied out a run at a time and joined once, so assembling the answer costs its length however many runs it has.
  const parts = [];
  for (let i = next[HEAD], from = i; i !== END; i = next[i]) {
    steps += 1;
    if (next[i] !== i + 1 || next[i] === END) { parts.push(xml.slice(from, i + 1)); from = next[i]; }
  }
  work.steps += steps;
  return parts.join('');
}

module.exports = { tableKey, dashboardKey, withheldAnswer, refusedAnswer, permitOwn, permitSentOnceAnswer, permitRefusedAnswer, permitWithheldAnswer, withoutEmptyElements };
