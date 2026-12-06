'use strict';
// A lexical scan of JavaScript source, for the read-target inventory (read-targets.js): enough of the grammar to tell code from
// text, and nothing more. The repository carries no JavaScript parser, and the vendored SDK is one minified line of 1.3 MB, so
// this is a small hand scanner rather than a dependency:
//   code      the source with every comment, string, template text and regular expression blanked to spaces (same length, same
//             offsets), so brackets and identifiers can be matched on it without a quote or a '/' in text misleading them. The
//             code inside a template's `${…}` stays, so a call made in a hole is still seen;
//   literals  every string and every template, in source order: a string as `{ start, end, kind: 'string', value }` (its escapes
//             read: `"\u0024select"` is `$select`), a template as `{ start, end, kind: 'template', parts }` where `parts`
//             alternates text and holes — `['/', { start, end }, '(', { start, end }, ')']` for `` `/${set}(${id})` `` — the hole's
//             offsets into `code`, a text part as its cooked value.
// Regular expressions are told from division by the token before the '/': after a value (an identifier that is not a keyword,
// a number, ')' or ']') it divides; anywhere else it starts a regular expression. That is the rule a minifier's output keeps to.

const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'case', 'in', 'of', 'void', 'delete', 'throw', 'new', 'else', 'do', 'instanceof', 'yield', 'await']);

const SIMPLE_ESCAPES = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', 0: '\0' };

// A string's or template text's value, its escapes read (`\u0024`, `\x24`, `\u{24}`, `\n`, a line continuation).
function cook(raw) {
  return raw.replace(/\\(u\{[0-9A-Fa-f]+\}|u[0-9A-Fa-f]{4}|x[0-9A-Fa-f]{2}|\r\n|[\s\S])/g, (_, e) => {
    if (e[0] === 'u' && e[1] === '{') return String.fromCodePoint(parseInt(e.slice(2, -1), 16));
    if ((e[0] === 'u' || e[0] === 'x') && e.length > 1) return String.fromCharCode(parseInt(e.slice(1), 16));
    if (e === '\n' || e === '\r\n' || e === '\r') return '';
    return Object.prototype.hasOwnProperty.call(SIMPLE_ESCAPES, e) ? SIMPLE_ESCAPES[e] : e;
  });
}

/**
 * @param {string} source
 * @returns {{ code: string, literals: Array<object> }}
 */
function scanJs(source) {
  const out = source.split('');
  const literals = [];
  const blank = (from, to) => { for (let k = from; k < to; k += 1) if (out[k] !== '\n') out[k] = ' '; };
  // The open templates: each `${` depth that closes a hole, so a '}' at that depth resumes the template's text.
  const holes = [];
  let depth = 0;
  let last = 'start'; // 'value' (a '/' after it divides) or 'other'
  let i = 0;
  const n = source.length;

  // Reads a template's text from `i` (just after '`' or the '}' closing a hole) to its end or next hole.
  function templateText(template) {
    const from = i;
    while (i < n) {
      const c = source[i];
      if (c === '\\') { i += 2; continue; }
      if (c === '`') {
        template.parts.push(cook(source.slice(from, i)));
        blank(from, i + 1);
        i += 1;
        template.end = i;
        return 'closed';
      }
      if (c === '$' && source[i + 1] === '{') {
        template.parts.push(cook(source.slice(from, i)));
        blank(from, i + 2);
        i += 2;
        return 'hole';
      }
      i += 1;
    }
    throw new Error('scanJs: an unterminated template');
  }

  while (i < n) {
    const c = source[i];
    const next = source[i + 1];
    if (c === '/' && next === '/') {
      const end = source.indexOf('\n', i);
      const stop = end < 0 ? n : end;
      blank(i, stop);
      i = stop;
      continue;
    }
    if (c === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      if (end < 0) throw new Error('scanJs: an unterminated comment');
      blank(i, end + 2);
      i = end + 2;
      continue;
    }
    if (c === '"' || c === "'") {
      const from = i;
      i += 1;
      while (i < n && source[i] !== c) {
        if (source[i] === '\\') i += 1;
        i += 1;
      }
      if (i >= n) throw new Error('scanJs: an unterminated string');
      i += 1;
      literals.push({ start: from, end: i, kind: 'string', value: cook(source.slice(from + 1, i - 1)) });
      blank(from, i);
      last = 'value';
      continue;
    }
    if (c === '`') {
      const template = { start: i, end: -1, kind: 'template', parts: [] };
      literals.push(template);
      blank(i, i + 1);
      i += 1;
      if (templateText(template) === 'hole') {
        holes.push({ depth, template, hole: { start: i, end: -1 } });
        depth += 1;
        last = 'start';
      } else {
        last = 'value';
      }
      continue;
    }
    if (c === '/') {
      if (last === 'value') {
        i += 1;
        last = 'other';
        continue;
      }
      const from = i;
      i += 1;
      let inClass = false;
      while (i < n) {
        const r = source[i];
        if (r === '\\') { i += 2; continue; }
        if (r === '\n') throw new Error(`scanJs: a regular expression runs past its line at ${from}`);
        if (inClass) { if (r === ']') inClass = false; } else if (r === '[') inClass = true;
        else if (r === '/') break;
        i += 1;
      }
      i += 1;
      while (i < n && /[a-z]/.test(source[i])) i += 1;
      blank(from, i);
      last = 'value';
      continue;
    }
    if (c === '{' || c === '(' || c === '[') {
      depth += 1;
      last = 'other';
      i += 1;
      continue;
    }
    if (c === '}' || c === ')' || c === ']') {
      depth -= 1;
      const open = holes[holes.length - 1];
      if (c === '}' && open && open.depth === depth) {
        holes.pop();
        open.hole.end = i;
        open.template.parts.push(open.hole);
        blank(i, i + 1);
        i += 1;
        if (templateText(open.template) === 'hole') {
          holes.push({ depth, template: open.template, hole: { start: i, end: -1 } });
          depth += 1;
          last = 'start';
        } else {
          last = 'value';
        }
        continue;
      }
      last = c === '}' ? 'other' : 'value';
      i += 1;
      continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      const from = i;
      while (i < n && /[\w$]/.test(source[i])) i += 1;
      last = REGEX_AFTER_WORD.has(source.slice(from, i)) ? 'other' : 'value';
      continue;
    }
    if (/[0-9]/.test(c)) {
      while (i < n && /[\w.]/.test(source[i])) i += 1;
      last = 'value';
      continue;
    }
    if (!/\s/.test(c)) last = 'other';
    i += 1;
  }
  if (holes.length || depth !== 0) throw new Error(`scanJs: brackets do not balance (depth ${depth})`);
  return { code: out.join(''), literals };
}

/** The offset of the bracket closing the one at `open` in scanned `code`. */
function closing(code, open) {
  const pairs = { '(': ')', '[': ']', '{': '}' };
  let depth = 0;
  for (let k = open; k < code.length; k += 1) {
    const c = code[k];
    if (c in pairs) depth += 1;
    else if (c === ')' || c === ']' || c === '}') {
      depth -= 1;
      if (depth === 0) return k;
    }
  }
  throw new Error('closing: unbalanced');
}

module.exports = { scanJs, closing };
