'use strict';
// Text from outside the code - a caller's name, a field of a service's answer - as a message shows it. A message is printed to a
// terminal and read into logs, so what it quotes must not be able to act there: a control character (U+0000-U+001F, DEL, U+0080-U+009F - whose CSI and
// NEL a terminal or a log reader acts on), a line or paragraph separator, or an unpaired surrogate is shown as its `\uXXXX` escape,
// and a backslash as `\\`, so an escape in the text cannot pass for one of these. What is shown is bounded: the first SHOWN_MAX code
// points, then `...`. A name never needs more to be recognised, and a reply can carry anything, of any length.
//   shownText('contoso_ref')        -> contoso_ref
//   shownText('a\u001b[2Jb\nc')     -> a\u001b[2Jb\u000ac
//   shownValue('new_other')         -> "new_other"
//   shownValue(42)                  -> a number            (a value that is not text is described by its type, never written out)
const SHOWN_MAX = 128;

// Each alternative is one UTF-16 code unit: a control (U+0000-U+001F, DEL, U+0080-U+009F), U+2028/U+2029, a backslash, a high surrogate with no low one
// after it, or a low surrogate with no high one before it.
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\\]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
const escaped = (unit) => (unit === '\\' ? '\\\\' : `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`);

function shownText(text, max = SHOWN_MAX) {
  // Array.from splits by code point and keeps an unpaired surrogate as an element of its own, so the cut never splits a pair.
  const points = Array.from(String(text));
  return points.slice(0, max).join('').replace(UNSAFE, escaped) + (points.length > max ? '\u2026' : '');
}

function shownValue(value, max = SHOWN_MAX) {
  if (typeof value === 'string') return `"${shownText(value, max).replace(/"/g, '\\"')}"`;
  if (value === null) return 'null';
  if (value === undefined) return 'no value';
  if (Array.isArray(value)) return 'an array';
  return typeof value === 'object' ? 'an object' : `a ${typeof value}`;
}

module.exports = { shownText, shownValue, SHOWN_MAX };
